// server/tests/checkout.integration.test.js
import express from "express";
import request from "supertest";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { Coupon, COUPON_DISCOUNT_TYPES } from "../src/models/coupon.model.js";
import { CouponRedemption } from "../src/models/coupon-redemption.model.js";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { createErrorHandler } from "../src/middleware/error-handler.js";
import { createCheckoutRouter } from "../src/modules/checkout/checkout.routes.js";
import { createCheckoutService } from "../src/modules/checkout/checkout.service.js";
import { createCartRouter } from "../src/modules/cart/cart.routes.js";
import { createCartService } from "../src/modules/cart/cart.service.js";
import { Category } from "../src/models/category.model.js";
import { Cart } from "../src/models/cart.model.js";
import { Checkout } from "../src/models/checkout.model.js";
import { InventoryReservation } from "../src/models/inventory-reservation.model.js";
import { JobRecord } from "../src/models/job-record.model.js";
import { Order } from "../src/models/order.model.js";
import { OutboxEvent } from "../src/models/outbox-event.model.js";
import { Product } from "../src/models/product.model.js";
import { StoreProduct } from "../src/models/store-product.model.js";
import { Store } from "../src/models/store.model.js";
import { User } from "../src/models/user.model.js";
import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import { loadEnv } from "../src/config/env.js";
import { createCheckoutService as makeCheckoutService } from "../src/modules/checkout/checkout.service.js";
import { createJobService } from "../src/services/job.service.js";
import { createHandlerRegistry } from "../src/background/handler-registry.js";
import { createWorkerRunner } from "../src/background/worker-runner.js";
import { registerReservationExpiryHandler } from "../src/background/handlers/reservation-expiry.handler.js";

const MODELS = [
  Category,
  Cart,
  Checkout,
  Coupon,
  CouponRedemption,
  InventoryReservation,
  JobRecord,
  Order,
  OutboxEvent,
  Product,
  StoreProduct,
  Store,
  User,
];
const DELIVERY_ADDRESS = {
  recipientName: "Ayesha Rahman",
  phone: "01700000000",
  addressLine: "12 Garden Road",
  area: "Dhanmondi",
  city: "Dhaka",
  postalCode: "1209",
};

function makeConfig(uri) {
  return loadEnv({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    MONGODB_URI: uri,
    MONGODB_DB_NAME: "greenbasket_checkout_test",
  });
}

describe("Stage 6 checkout and reservation integration", () => {
  let replSet;
  let config;
  let customerId;
  let otherCustomerId;
  let categoryId;
  let stores;
  let products;
  let offers;
  let checkoutService;
  let cartService;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      binary: { version: "7.0.14" },
    });
    config = makeConfig(replSet.getUri());
    await connectDatabase(config);
    await Promise.all(MODELS.map((model) => model.init()));
  }, 180_000);

  afterAll(async () => {
    await disconnectDatabase();
    await replSet.stop();
  });

  beforeEach(async () => {
    await Promise.all(MODELS.map((model) => model.deleteMany({})));
    const userA = new User({
      name: "Customer One",
      email: "customer-one@example.test",
      roles: ["customer"],
      status: "active",
    });
    const userB = new User({
      name: "Customer Two",
      email: "customer-two@example.test",
      roles: ["customer"],
      status: "active",
    });
    const managerA = new User({
      name: "Manager One",
      email: "manager-one@example.test",
      roles: ["customer", "store_manager"],
      status: "active",
    });
    const managerB = new User({
      name: "Manager Two",
      email: "manager-two@example.test",
      roles: ["customer", "store_manager"],
      status: "active",
    });
    await User.create([userA, userB, managerA, managerB]);
    customerId = userA._id;
    otherCustomerId = userB._id;
    const category = await Category.create({
      name: "Pantry",
      slug: "pantry",
      description: "Pantry staples",
      isActive: true,
      sortOrder: 1,
    });
    categoryId = category._id;
    stores = await Store.create([
      {
        name: "North Market",
        slug: "north-market",
        description: "North",
        address: { street: "North Road", city: "Dhaka" },
        managerId: managerA._id,
        status: "active",
      },
      {
        name: "South Market",
        slug: "south-market",
        description: "South",
        address: { street: "South Road", city: "Dhaka" },
        managerId: managerB._id,
        status: "active",
      },
    ]);
    products = await Product.create([
      {
        name: "Rice 1kg",
        slug: "rice-1kg",
        brand: "Fields",
        description: "Rice",
        categoryId,
        unit: "kg",
        baseQuantity: 1,
        images: [],
        comparisonGroupId: null,
        attributes: { variant: "aged" },
        isActive: true,
      },
      {
        name: "Lentils 1kg",
        slug: "lentils-1kg",
        brand: "Harvest",
        description: "Lentils",
        categoryId,
        unit: "kg",
        baseQuantity: 1,
        images: [],
        comparisonGroupId: null,
        attributes: { variant: "red" },
        isActive: true,
      },
    ]);
    offers = await StoreProduct.create([
      {
        productId: products[0]._id,
        storeId: stores[0]._id,
        sku: "N-RICE",
        regularPrice: 1200,
        discountedPrice: 1000,
        stockOnHand: 10,
        reservedStock: 0,
        status: "active",
      },
      {
        productId: products[1]._id,
        storeId: stores[1]._id,
        sku: "S-LENTIL",
        regularPrice: 900,
        discountedPrice: null,
        stockOnHand: 10,
        reservedStock: 0,
        status: "active",
      },
    ]);
    checkoutService = createCheckoutService();
    cartService = createCartService();
  });

  async function setCart(
    userId,
    items = offers.map((offer) => ({
      storeProductId: offer._id,
      productId: offer.productId,
      storeId: offer.storeId,
      quantity: 1,
    })),
  ) {
    await Cart.findOneAndUpdate(
      { userId },
      { $set: { items } },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
    );
  }

  async function makeCheckout(
    userId = customerId,
    key = `request-${Math.random()}`,
    overrides = {},
  ) {
    return checkoutService.createCheckout(
      userId,
      {
        deliveryAddress: DELIVERY_ADDRESS,
        paymentMethod: "sslcommerz",
        ...overrides,
      },
      key,
    );
  }

  it("quotes current prices by store and creates exactly one parent with one child per store", async () => {
    await setCart(customerId, [
      {
        storeProductId: offers[0]._id,
        productId: products[0]._id,
        storeId: stores[0]._id,
        quantity: 2,
      },
      {
        storeProductId: offers[1]._id,
        productId: products[1]._id,
        storeId: stores[1]._id,
        quantity: 1,
      },
    ]);
    const quote = await checkoutService.quote(customerId, {
      deliveryAddress: DELIVERY_ADDRESS,
    });
    expect(quote).toMatchObject({
      subtotal: 3300,
      productDiscount: 400,
      couponDiscount: 0,
      deliveryFee: 0,
      totalAmount: 2900,
      canCheckout: true,
    });
    expect(quote.stores).toHaveLength(2);
    expect(quote.stores.map((store) => store.totalAmount)).toEqual([2000, 900]);

    const result = await makeCheckout(
      customerId,
      "multi-store-idempotency-key",
    );
    const checkout = await Checkout.findById(result.checkout.id).lean();
    const orders = await Order.find({ checkoutId: checkout._id }).lean();
    expect(checkout.childOrderIds).toHaveLength(2);
    expect(orders).toHaveLength(2);
    expect(orders.map((order) => String(order.storeId)).sort()).toEqual(
      stores.map((store) => String(store._id)).sort(),
    );
    expect(orders.reduce((sum, order) => sum + order.totalAmount, 0)).toBe(
      checkout.totalAmount,
    );
    expect(checkout).toMatchObject({
      checkoutStatus: "pending",
      paymentStatus: "pending",
      deliveryFee: 0,
      totalAmount: 2900,
    });
    expect(
      await InventoryReservation.countDocuments({
        checkoutId: checkout._id,
        status: "active",
      }),
    ).toBe(2);
    expect((await Cart.findOne({ userId: customerId })).items).toHaveLength(0);
    expect(
      await JobRecord.countDocuments({
        jobType: "inventory.reservation.expire",
        referenceId: checkout._id,
      }),
    ).toBe(1);
    expect(
      await OutboxEvent.countDocuments({
        aggregateId: checkout._id,
        eventType: "checkout.created",
      }),
    ).toBe(1);
    expect(
      await OutboxEvent.countDocuments({ eventType: "order.created" }),
    ).toBe(2);
  });

  it("maintains an owner-scoped cart with current server prices", async () => {
    const added = await cartService.addItem(customerId, {
      storeProductId: offers[0]._id,
      quantity: 1,
      price: 1,
      totalAmount: 1,
    });
    expect(added.items).toHaveLength(1);
    expect(added.items[0]).toMatchObject({
      name: "Rice 1kg",
      effectivePrice: 1000,
      lineTotal: 1000,
      available: true,
    });
    const incremented = await cartService.addItem(customerId, {
      storeProductId: offers[0]._id,
      quantity: 1,
    });
    expect(incremented.items).toHaveLength(1);
    expect(incremented.items[0].quantity).toBe(2);
    expect((await cartService.getCart(otherCustomerId)).items).toHaveLength(0);
    await cartService.updateItem(customerId, offers[0]._id, 1);
    await cartService.removeItem(customerId, offers[0]._id);
    expect((await cartService.getCart(customerId)).items).toHaveLength(0);
  });

  it("rejects cart offers that have been deactivated before checkout", async () => {
    await setCart(customerId, [
      {
        storeProductId: offers[0]._id,
        productId: products[0]._id,
        storeId: stores[0]._id,
        quantity: 1,
      },
    ]);
    await StoreProduct.updateOne(
      { _id: offers[0]._id },
      { $set: { status: "inactive" } },
    );
    await expect(
      checkoutService.quote(customerId, { deliveryAddress: DELIVERY_ADDRESS }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      statusCode: 409,
    });
    await expect(
      makeCheckout(customerId, "inactive-offer-idempotency-key"),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await Checkout.countDocuments()).toBe(0);
    expect((await StoreProduct.findById(offers[0]._id)).reservedStock).toBe(0);
  });

  it("ignores client totals and re-reads prices at both quote and checkout", async () => {
    await setCart(customerId);
    const firstQuote = await checkoutService.quote(customerId, {
      deliveryAddress: DELIVERY_ADDRESS,
    });
    expect(firstQuote.totalAmount).toBe(1900);
    await StoreProduct.updateOne(
      { _id: offers[0]._id },
      { $set: { regularPrice: 1500, discountedPrice: 1300 } },
    );
    const result = await checkoutService.createCheckout(
      customerId,
      {
        deliveryAddress: DELIVERY_ADDRESS,
        paymentMethod: "sslcommerz",
        totalAmount: 1,
        price: 1,
        discount: 999999,
      },
      "changed-price-idempotency-key",
    );
    expect(result.checkout.totalAmount).toBe(2200);
    expect(result.checkout.childOrders[0].items[0]).toMatchObject({
      regularUnitPrice: 1500,
      unitPrice: 1300,
    });
    await Product.updateOne(
      { _id: products[0]._id },
      { $set: { name: "Renamed rice" } },
    );
    const historical = await Order.findById(
      result.checkout.childOrders.find(
        (order) => order.storeId === String(stores[0]._id),
      ).id,
    ).lean();
    expect(historical.items[0].productName).toBe("Rice 1kg");
  });

  it("rejects unknown coupons and applies valid coupons at quote and checkout", async () => {
    await setCart(customerId);
    await expect(
      checkoutService.quote(customerId, {
        deliveryAddress: DELIVERY_ADDRESS,
        couponCode: "SAVE10",
      }),
    ).rejects.toMatchObject({
      code: "BUSINESS_RULE_VIOLATION",
      statusCode: 422,
    });

    const coupon = await Coupon.create({
      code: "SAVE10",
      description: "10% off eligible items",
      discountType: "percentage",
      discountValue: 10,
      maxDiscountAmount: 500,
      minSubtotal: 1000,
      usageLimit: 5,
      usedCount: 0,
      perUserLimit: 1,
      isActive: true,
    });

    const quoted = await checkoutService.quote(customerId, {
      deliveryAddress: DELIVERY_ADDRESS,
      couponCode: "save10",
    });
    expect(quoted).toMatchObject({
      subtotal: 2100,
      productDiscount: 200,
      couponDiscount: 190,
      totalAmount: 1710,
    });

    const created = await makeCheckout(
      customerId,
      "coupon-checkout-idempotency-key",
      { couponCode: "SAVE10" },
    );
    expect(created.checkout).toMatchObject({
      couponId: String(coupon._id),
      couponDiscount: 190,
      totalAmount: 1710,
    });
    expect((await Coupon.findById(coupon._id)).usedCount).toBe(1);
  });

  it("does not leave partial reservations or records when any cart item is unavailable", async () => {
    await setCart(customerId, [
      {
        storeProductId: offers[0]._id,
        productId: products[0]._id,
        storeId: stores[0]._id,
        quantity: 2,
      },
      {
        storeProductId: offers[1]._id,
        productId: products[1]._id,
        storeId: stores[1]._id,
        quantity: 1,
      },
    ]);
    await StoreProduct.updateOne(
      { _id: offers[1]._id },
      { $set: { stockOnHand: 0 } },
    );
    await expect(
      makeCheckout(customerId, "no-partial-stock-key"),
    ).rejects.toMatchObject({ code: "INSUFFICIENT_STOCK", statusCode: 409 });
    expect((await StoreProduct.findById(offers[0]._id)).reservedStock).toBe(0);
    expect(await Checkout.countDocuments()).toBe(0);
    expect(await Order.countDocuments()).toBe(0);
    expect(await InventoryReservation.countDocuments()).toBe(0);
    expect((await Cart.findOne({ userId: customerId })).items).toHaveLength(2);
  });

  it("prevents overselling under concurrent customer checkouts", async () => {
    await StoreProduct.updateOne(
      { _id: offers[0]._id },
      { $set: { stockOnHand: 1 } },
    );
    await Promise.all(
      [customerId, otherCustomerId].map((userId) =>
        setCart(userId, [
          {
            storeProductId: offers[0]._id,
            productId: products[0]._id,
            storeId: stores[0]._id,
            quantity: 1,
          },
        ]),
      ),
    );
    const results = await Promise.allSettled([
      makeCheckout(customerId, "concurrent-key-customer-a"),
      makeCheckout(otherCustomerId, "concurrent-key-customer-b"),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected.reason).toMatchObject({ statusCode: 409 });
    expect((await StoreProduct.findById(offers[0]._id)).reservedStock).toBe(1);
    expect(await Checkout.countDocuments()).toBe(1);
    expect(await Order.countDocuments()).toBe(1);
  });

  it("replays a matching idempotency key, rejects mismatched payloads, and scopes reads by owner", async () => {
    await setCart(customerId);
    const first = await makeCheckout(customerId, "stable-idempotency-key");
    const replay = await makeCheckout(customerId, "stable-idempotency-key");
    expect(replay.replayed).toBe(true);
    expect(replay.checkout.id).toBe(first.checkout.id);
    expect(await Checkout.countDocuments({ userId: customerId })).toBe(1);
    await expect(
      makeCheckout(customerId, "stable-idempotency-key", {
        deliveryAddress: { ...DELIVERY_ADDRESS, city: "Chattogram" },
      }),
    ).rejects.toMatchObject({
      code: "IDEMPOTENCY_KEY_REUSED",
      statusCode: 409,
    });
    await expect(
      checkoutService.getCheckout(otherCustomerId, first.checkout.id),
    ).rejects.toMatchObject({ code: "RESOURCE_NOT_FOUND", statusCode: 404 });
  });

  it("cancels only the selected pending child order and restores its reservation", async () => {
    await setCart(customerId);
    const result = await makeCheckout(
      customerId,
      "child-cancel-idempotency-key",
    );
    const northOrder = result.checkout.childOrders.find(
      (order) => order.storeId === String(stores[0]._id),
    );
    const cancellation = await checkoutService.cancelOrder(
      customerId,
      northOrder.id,
    );
    expect(cancellation.order.orderStatus).toBe("cancelled");
    expect(cancellation.checkout.checkoutStatus).toBe("partially_completed");
    expect((await StoreProduct.findById(offers[0]._id)).reservedStock).toBe(0);
    expect((await StoreProduct.findById(offers[1]._id)).reservedStock).toBe(1);
    expect(
      (
        await Order.findById(
          result.checkout.childOrders.find(
            (order) => order.storeId === String(stores[1]._id),
          ).id,
        )
      ).orderStatus,
    ).toBe("pending");
  });

  it("expiry worker releases pending reservations idempotently and never releases paid checkouts", async () => {
    await setCart(customerId, [
      {
        storeProductId: offers[0]._id,
        productId: products[0]._id,
        storeId: stores[0]._id,
        quantity: 1,
      },
    ]);
    const result = await makeCheckout(customerId, "expiry-job-idempotency-key");
    const checkoutId = result.checkout.id;
    const expiredAt = new Date(Date.now() - 1000);
    await Checkout.updateOne(
      { _id: checkoutId },
      { $set: { reservationExpiresAt: expiredAt } },
    );
    const checkoutObjectId = (
      await Checkout.findById(checkoutId).select("_id").lean()
    )._id;
    await InventoryReservation.collection.updateMany(
      { checkoutId: checkoutObjectId },
      { $set: { expiresAt: expiredAt } },
    );
    expect(
      (
        await InventoryReservation.findOne({ checkoutId }).lean()
      ).expiresAt.getTime(),
    ).toBe(expiredAt.getTime());
    const job = await JobRecord.findOne({ referenceId: checkoutId });
    job.scheduledAt = new Date(Date.now() - 1000);
    await job.save();

    const runner = createWorkerRunner({
      outboxService: {
        claimNextOutboxEvent: vi.fn().mockResolvedValue(null),
        heartbeatOutboxLease: vi.fn().mockResolvedValue(true),
        completeOutboxEvent: vi.fn(),
        failOrRetryOutboxEvent: vi.fn(),
        recoverExhaustedOutboxEvents: vi.fn(),
      },
      jobService: createJobService(),
      registry: (() => {
        const registry = createHandlerRegistry();
        registerReservationExpiryHandler(registry, { checkoutService });
        return registry;
      })(),
      workerId: "worker_checkout_expiry_test",
      options: {
        concurrency: 1,
        pollIntervalMs: 5,
        heartbeatIntervalMs: 5,
        leaseDurationMs: 100,
        handlerTimeoutMs: 1000,
      },
    });
    const processed = await runner.runOnce();
    expect(processed.claimed).toBe(1);
    expect(await JobRecord.findById(job._id).lean()).toMatchObject({
      status: "completed",
      lastError: null,
    });
    expect(
      processed.results.some(
        (result) => result.outcome === "completed" && result.applied,
      ),
    ).toBe(true);
    expect((await StoreProduct.findById(offers[0]._id)).reservedStock).toBe(0);
    expect((await Checkout.findById(checkoutId)).checkoutStatus).toBe(
      "cancelled",
    );
    expect((await JobRecord.findById(job._id)).status).toBe("completed");
    await checkoutService.expireCheckoutReservations(checkoutId);
    expect((await StoreProduct.findById(offers[0]._id)).reservedStock).toBe(0);

    await setCart(otherCustomerId, [
      {
        storeProductId: offers[1]._id,
        productId: products[1]._id,
        storeId: stores[1]._id,
        quantity: 1,
      },
    ]);
    const paidResult = await makeCheckout(
      otherCustomerId,
      "paid-expiry-idempotency-key",
    );
    await Checkout.updateOne(
      { _id: paidResult.checkout.id },
      {
        $set: {
          paymentStatus: "paid",
          reservationExpiresAt: new Date(Date.now() - 1000),
        },
      },
    );
    const paidExpiry = await checkoutService.expireCheckoutReservations(
      paidResult.checkout.id,
    );
    expect(paidExpiry.skippedPaid).toBe(true);
    expect((await StoreProduct.findById(offers[1]._id)).reservedStock).toBe(1);
  });

  it("rolls back stock, cart, checkout, orders, reservation, job, and outbox when a transaction write fails", async () => {
    await setCart(customerId);
    const failingService = makeCheckoutService({
      outboxService: {
        enqueueOutboxEvent: vi
          .fn()
          .mockRejectedValue(new Error("injected outbox failure")),
      },
      jobService: createJobService(),
    });
    await expect(
      failingService.createCheckout(
        customerId,
        {
          deliveryAddress: DELIVERY_ADDRESS,
          paymentMethod: "sslcommerz",
        },
        "rollback-transaction-idempotency-key",
      ),
    ).rejects.toThrow("injected outbox failure");
    expect((await StoreProduct.findById(offers[0]._id)).reservedStock).toBe(0);
    expect(await Checkout.countDocuments()).toBe(0);
    expect(await Order.countDocuments()).toBe(0);
    expect(await InventoryReservation.countDocuments()).toBe(0);
    expect(await JobRecord.countDocuments()).toBe(0);
    expect(await OutboxEvent.countDocuments()).toBe(0);
    expect((await Cart.findOne({ userId: customerId })).items).toHaveLength(2);
  });
  it("enforces perUserLimit across reserved and redeemed coupons", async () => {
    const coupon = await Coupon.create({
      code: "ONCE",
      description: "One use per customer",
      discountType: COUPON_DISCOUNT_TYPES.FIXED_AMOUNT,
      discountValue: 100,
      minSubtotal: 500,
      usageLimit: 10,
      usedCount: 0,
      perUserLimit: 1,
      isActive: true,
    });
    // ...
    await setCart(customerId);
    await makeCheckout(customerId, "per-user-first-key", {
      couponCode: "ONCE",
    });

    await setCart(customerId);
    await expect(
      checkoutService.quote(customerId, {
        deliveryAddress: DELIVERY_ADDRESS,
        couponCode: "ONCE",
      }),
    ).rejects.toMatchObject({
      code: "BUSINESS_RULE_VIOLATION",
      statusCode: 422,
    });

    await CouponRedemption.updateOne(
      { couponId: coupon._id, userId: customerId },
      { $set: { status: "redeemed" } },
    );

    await setCart(customerId);
    await expect(
      makeCheckout(customerId, "per-user-second-key", {
        couponCode: "ONCE",
      }),
    ).rejects.toMatchObject({
      code: "BUSINESS_RULE_VIOLATION",
      statusCode: 422,
    });
    expect((await Coupon.findById(coupon._id)).usedCount).toBe(1);
  });

  it("rolls back coupon usedCount and redemptions when a checkout transaction fails", async () => {
    const coupon = await Coupon.create({
      code: "ROLLBACK20",
      description: "20 BDT off",
      discountType: COUPON_DISCOUNT_TYPES.FIXED_AMOUNT,
      discountValue: 20,
      minSubtotal: 500,
      usageLimit: 5,
      usedCount: 0,
      perUserLimit: 2,
      isActive: true,
    });
    // ...
    await setCart(customerId);
    const failingService = makeCheckoutService({
      outboxService: {
        enqueueOutboxEvent: vi
          .fn()
          .mockRejectedValue(new Error("injected outbox failure")),
      },
      jobService: createJobService(),
    });

    await expect(
      failingService.createCheckout(
        customerId,
        {
          deliveryAddress: DELIVERY_ADDRESS,
          paymentMethod: "sslcommerz",
          couponCode: "ROLLBACK20",
        },
        "coupon-rollback-key",
      ),
    ).rejects.toThrow("injected outbox failure");

    expect((await Coupon.findById(coupon._id)).usedCount).toBe(0);
    expect(
      await CouponRedemption.countDocuments({ couponId: coupon._id }),
    ).toBe(0);
    expect(await Checkout.countDocuments()).toBe(0);
    expect((await StoreProduct.findById(offers[0]._id)).reservedStock).toBe(0);
  });
  it("enforces strict request contracts and authenticated ownership at the HTTP layer", async () => {
    await setCart(customerId);
    const app = express();
    const authenticate = (req, _res, next) => {
      req.auth = {
        user: { id: String(otherCustomerId), roles: ["customer"] },
      };
      next();
    };
    const noopLimiters = {
      read: (_req, _res, next) => next(),
      quote: (_req, _res, next) => next(),
      mutation: (_req, _res, next) => next(),
    };
    const checkoutRouter = createCheckoutRouter({
      config,
      checkoutService,
      authenticate,
      requireCsrf: (_req, _res, next) => next(),
      rateLimiters: noopLimiters,
    });
    const cartRouter = createCartRouter({
      config,
      cartService,
      authenticate,
      requireCsrf: (_req, _res, next) => next(),
      rateLimiters: noopLimiters,
    });
    app.use(express.json());
    app.use("/api/v1/cart", cartRouter);
    app.use("/api/v1", checkoutRouter);
    app.use(createErrorHandler({ isProduction: false }));

    const strictResponse = await request(app)
      .post("/api/v1/checkouts")
      .set("Idempotency-Key", "strict-contract-key")
      .send({
        deliveryAddress: DELIVERY_ADDRESS,
        paymentMethod: "sslcommerz",
        totalAmount: 1,
      });
    expect(strictResponse.status).toBe(400);
    expect(strictResponse.body.error.code).toBe("VALIDATION_ERROR");

    const strictCartQuery = await request(app).get(
      "/api/v1/cart?unexpected=true",
    );
    expect(strictCartQuery.status).toBe(400);
    expect(strictCartQuery.body.error.code).toBe("VALIDATION_ERROR");
    const strictCartItem = await request(app)
      .post("/api/v1/cart/items")
      .send({ storeProductId: String(offers[0]._id), quantity: 1, price: 1 });
    expect(strictCartItem.status).toBe(400);
    const cartResponse = await request(app)
      .post("/api/v1/cart/items")
      .send({ storeProductId: String(offers[0]._id), quantity: 1 });
    expect(cartResponse.status).toBe(200);
    expect(cartResponse.body.data.cart.items[0]).toMatchObject({
      name: "Rice 1kg",
      effectivePrice: 1000,
      quantity: 1,
    });

    const quoteResponse = await request(app)
      .post("/api/v1/checkouts/quote")
      .send({ deliveryAddress: DELIVERY_ADDRESS });
    expect(quoteResponse.status).toBe(200);
    expect(quoteResponse.body.data.totalAmount).toBe(1000);
    const createResponse = await request(app)
      .post("/api/v1/checkouts")
      .set("Idempotency-Key", "http-checkout-idempotency-key")
      .send({ deliveryAddress: DELIVERY_ADDRESS, paymentMethod: "sslcommerz" });
    expect(createResponse.status).toBe(201);
    expect(createResponse.body.data.checkout.childOrders).toHaveLength(1);
    const retryResponse = await request(app)
      .post("/api/v1/checkouts")
      .set("Idempotency-Key", "http-checkout-idempotency-key")
      .send({ deliveryAddress: DELIVERY_ADDRESS, paymentMethod: "sslcommerz" });
    expect(retryResponse.status).toBe(200);
    expect(retryResponse.body.data.checkout.id).toBe(
      createResponse.body.data.checkout.id,
    );

    const ownerCheckout = await makeCheckout(
      customerId,
      "owner-isolation-idempotency-key",
    );
    const crossCustomerRead = await request(app).get(
      `/api/v1/checkouts/${ownerCheckout.checkout.id}`,
    );
    expect(crossCustomerRead.status).toBe(404);
    expect(crossCustomerRead.body.error.code).toBe("RESOURCE_NOT_FOUND");
  });
});
