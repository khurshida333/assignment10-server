// server/src/modules/checkout/checkout.service.js
import { createHash, randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { runInTransaction } from "../../config/transactions.js";
import { Category } from "../../models/category.model.js";
import { Cart } from "../../models/cart.model.js";
import { Checkout } from "../../models/checkout.model.js";
import { InventoryReservation } from "../../models/inventory-reservation.model.js";
import { Order } from "../../models/order.model.js";
import { Product } from "../../models/product.model.js";
import {
  StoreProduct,
  STORE_PRODUCT_STATUSES,
} from "../../models/store-product.model.js";
import { Store, STORE_STATUSES } from "../../models/store.model.js";
import { createJobService } from "../../services/job.service.js";
import { createOutboxService } from "../../services/outbox.service.js";
import { buildPaginationMeta } from "../../shared/pagination.js";
import {
  ApiError,
  BusinessRuleError,
  ConflictError,
  ResourceNotFoundError,
} from "../../shared/api-errors.js";
import { createCouponsService } from "../coupons/coupons.service.js";
import { createNotificationsService } from "../notifications/notifications.service.js";
import { calculateEffectivePrice } from "../products/pricing.js";

export const RESERVATION_DURATION_MS = 15 * 60 * 1000;
export const RESERVATION_EXPIRY_JOB = "inventory.reservation.expire";

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

function isDuplicateKeyError(error) {
  return error?.code === 11000 || error?.cause?.code === 11000;
}

function isUnknownCommitError(error) {
  return (
    error?.name === "TransactionCommitError" && error?.outcome === "unknown"
  );
}

function isTransientTransactionConflict(error) {
  const cause = error?.cause ?? error;
  return (
    cause?.code === 112 ||
    cause?.code === 251 ||
    cause?.errorLabels?.includes("TransientTransactionError") === true
  );
}

function toPlainAddress(input) {
  return {
    recipientName: input.recipientName,
    phone: input.phone,
    street: input.addressLine,
    area: input.area ?? "",
    city: input.city,
    postalCode: input.postalCode ?? "",
    country: "Bangladesh",
  };
}

function normalizeAddress(input) {
  const address = toPlainAddress(input);
  return Object.fromEntries(
    Object.entries(address).map(([key, value]) => [key, String(value).trim()]),
  );
}

function formatNumber(prefix, now) {
  const date = now()
    .toISOString()
    .replace(/[-:TZ.]/g, "")
    .slice(0, 14);
  return `${prefix}-${date}-${randomBytes(5).toString("hex").toUpperCase()}`;
}

function isValidPrice(offer) {
  return (
    Number.isSafeInteger(offer.regularPrice) &&
    offer.regularPrice > 0 &&
    (offer.discountedPrice === null ||
      offer.discountedPrice === undefined ||
      (Number.isSafeInteger(offer.discountedPrice) &&
        offer.discountedPrice > 0))
  );
}

function safeMoneyAdd(total, amount) {
  const next = total + amount;
  if (!Number.isSafeInteger(next) || next < 0) {
    throw new BusinessRuleError(
      "Checkout amount exceeds the supported integer range.",
    );
  }
  return next;
}

function allocateCouponDiscount(stores, totalCouponDiscount) {
  if (!totalCouponDiscount || totalCouponDiscount <= 0 || stores.length === 0) {
    return stores.map(() => 0);
  }

  const totalEligible = stores.reduce(
    (sum, group) => sum + (group.subtotal - group.productDiscount),
    0,
  );
  if (totalEligible <= 0) {
    return stores.map(() => 0);
  }

  let remaining = totalCouponDiscount;
  return stores.map((group, index) => {
    if (index === stores.length - 1) {
      return Math.max(0, remaining);
    }
    const storeEligible = group.subtotal - group.productDiscount;
    const share = Math.min(
      storeEligible,
      Math.floor((totalCouponDiscount * storeEligible) / totalEligible),
    );
    remaining -= share;
    return share;
  });
}

function cloneSubdocument(value) {
  return value && typeof value.toObject === "function"
    ? value.toObject()
    : { ...value };
}

function presentItem(item) {
  return {
    storeProductId: String(item.storeProductId),
    productId: String(item.productId),
    productName: item.productName,
    brand: item.brand,
    storeName: item.storeName,
    unit: item.unit,
    baseQuantity: item.baseQuantity,
    variant: item.variant,
    quantity: item.quantity,
    regularUnitPrice: item.regularUnitPrice,
    unitPrice: item.unitPrice,
    discountPerUnit: item.discountPerUnit,
    regularLineTotal: item.regularUnitPrice * item.quantity,
    lineTotal: item.lineTotal,
  };
}

function presentOrder(order) {
  return {
    id: String(order._id),
    orderNumber: order.orderNumber,
    checkoutId: String(order.checkoutId),
    storeId: String(order.storeId),
    items: order.items.map(presentItem),
    subtotal: order.subtotal,
    productDiscount: order.productDiscount,
    couponDiscount: order.couponDiscount,
    deliveryFee: order.deliveryFee,
    totalAmount: order.totalAmount,
    paymentStatus: order.paymentStatus,
    orderStatus: order.orderStatus,
    deliveryAddress: cloneSubdocument(order.deliveryAddress),
    statusHistory: (order.statusHistory ?? []).map((entry) => ({
      previousStatus: entry.previousStatus ?? null,
      newStatus: entry.newStatus,
      changedBy: entry.changedBy ? String(entry.changedBy) : null,
      note: entry.note,
      changedAt: entry.changedAt,
    })),
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}

function presentCheckout(checkout, orders = []) {
  return {
    id: String(checkout._id),
    checkoutNumber: checkout.checkoutNumber,
    childOrderIds: (checkout.childOrderIds ?? []).map(String),
    childOrders: orders.map(presentOrder),
    subtotal: checkout.subtotal,
    productDiscount: checkout.productDiscount,
    couponDiscount: checkout.couponDiscount,
    deliveryFee: checkout.deliveryFee,
    totalAmount: checkout.totalAmount,
    couponId: checkout.couponId ? String(checkout.couponId) : null,
    paymentMethod: checkout.paymentMethod,
    paymentStatus: checkout.paymentStatus,
    checkoutStatus: checkout.checkoutStatus,
    deliveryAddress: cloneSubdocument(checkout.deliveryAddress),
    reservationExpiresAt: checkout.reservationExpiresAt,
    createdAt: checkout.createdAt,
    updatedAt: checkout.updatedAt,
  };
}

function aggregateCheckoutStatus(orders) {
  if (
    orders.length === 0 ||
    orders.every((order) => order.orderStatus === "cancelled")
  ) {
    return "cancelled";
  }
  const cancelledCount = orders.filter(
    (order) => order.orderStatus === "cancelled",
  ).length;
  if (cancelledCount > 0) return "partially_completed";
  if (orders.every((order) => order.orderStatus === "delivered"))
    return "completed";
  if (orders.some((order) => order.orderStatus === "delivered"))
    return "partially_completed";
  return "pending";
}

function stockError(
  message = "Inventory changed. Review the cart and try again.",
) {
  return new ApiError(409, "INSUFFICIENT_STOCK", message);
}

export function createCheckoutService({
  checkoutModel = Checkout,
  orderModel = Order,
  cartModel = Cart,
  reservationModel = InventoryReservation,
  storeProductModel = StoreProduct,
  productModel = Product,
  storeModel = Store,
  categoryModel = Category,
  runTransaction = runInTransaction,
  outboxService = createOutboxService(),
  jobService = createJobService(),
  notificationsService = createNotificationsService(),
  now = () => new Date(),
  couponsService = createCouponsService({ now }),
  reservationDurationMs = RESERVATION_DURATION_MS,
} = {}) {
  if (
    !Number.isSafeInteger(reservationDurationMs) ||
    reservationDurationMs < 1000
  ) {
    throw new TypeError(
      "reservationDurationMs must be a positive safe integer.",
    );
  }

  async function loadAuthoritativeLines(
    userId,
    { session, requireStock = false } = {},
  ) {
    const cart = await cartModel.findOne({ userId }).session(session).lean();
    if (!cart?.items?.length) {
      throw new BusinessRuleError("Your cart is empty.");
    }

    const storeProductIds = cart.items.map((item) => item.storeProductId);
    const offers = await storeProductModel
      .find({ _id: { $in: storeProductIds } })
      .session(session)
      .lean();
    const offersById = new Map(
      offers.map((offer) => [String(offer._id), offer]),
    );
    const productIds = [
      ...new Set(offers.map((offer) => String(offer.productId))),
    ];
    const storeIds = [...new Set(offers.map((offer) => String(offer.storeId)))];
    const [products, stores] = await Promise.all([
      productModel
        .find({ _id: { $in: productIds } })
        .session(session)
        .lean(),
      storeModel
        .find({ _id: { $in: storeIds } })
        .session(session)
        .lean(),
    ]);
    const productsById = new Map(
      products.map((product) => [String(product._id), product]),
    );
    const storesById = new Map(
      stores.map((store) => [String(store._id), store]),
    );
    const categoryIds = [
      ...new Set(products.map((product) => String(product.categoryId))),
    ];
    const categories = await categoryModel
      .find({ _id: { $in: categoryIds } })
      .select("_id isActive")
      .session(session)
      .lean();
    const activeCategories = new Set(
      categories
        .filter((category) => category.isActive)
        .map((category) => String(category._id)),
    );
    const lines = [];

    for (const cartItem of cart.items) {
      const offer = offersById.get(String(cartItem.storeProductId));
      if (!offer || offer.status !== STORE_PRODUCT_STATUSES.ACTIVE) {
        throw new ApiError(
          409,
          "CONFLICT",
          "A store offer in your cart is no longer active.",
        );
      }
      const product = productsById.get(String(offer.productId));
      const store = storesById.get(String(offer.storeId));
      if (
        !product?.isActive ||
        !activeCategories.has(String(product.categoryId)) ||
        store?.status !== STORE_STATUSES.ACTIVE
      ) {
        throw new ApiError(
          409,
          "CONFLICT",
          "A product or store in your cart is no longer available.",
        );
      }
      if (
        !isValidPrice(offer) ||
        !Number.isSafeInteger(offer.stockOnHand) ||
        !Number.isSafeInteger(offer.reservedStock) ||
        offer.stockOnHand < 0 ||
        offer.reservedStock < 0 ||
        offer.reservedStock > offer.stockOnHand
      ) {
        throw new ApiError(
          409,
          "CONFLICT",
          "A store offer has invalid price or inventory data.",
        );
      }
      const quantity = cartItem.quantity;
      if (!Number.isSafeInteger(quantity) || quantity < 1) {
        throw new ApiError(409, "CONFLICT", "A cart quantity is invalid.");
      }
      const availableQuantity = offer.stockOnHand - offer.reservedStock;
      if (requireStock && availableQuantity < quantity) {
        throw stockError(
          `Only ${availableQuantity} unit(s) are currently available for ${product.name}.`,
        );
      }
      const unitPrice = calculateEffectivePrice(
        offer.regularPrice,
        offer.discountedPrice,
      );
      const discountPerUnit = offer.regularPrice - unitPrice;
      const lineTotal = unitPrice * quantity;
      const regularLineTotal = offer.regularPrice * quantity;
      if (
        !Number.isSafeInteger(lineTotal) ||
        !Number.isSafeInteger(regularLineTotal)
      ) {
        throw new BusinessRuleError(
          "A cart line exceeds the supported integer price range.",
        );
      }
      lines.push({
        storeProductId: offer._id,
        productId: product._id,
        storeId: store._id,
        storeName: store.name,
        managerId: store.managerId ?? null,
        productName: product.name,
        brand: product.brand ?? "",
        unit: product.unit,
        baseQuantity: product.baseQuantity,
        variant: product.attributes?.variant ?? "",
        quantity,
        unitPrice,
        regularUnitPrice: offer.regularPrice,
        discountPerUnit,
        lineTotal,
        regularLineTotal,
        availableQuantity,
        available: availableQuantity >= quantity,
      });
    }

    return { cart, lines };
  }

  function groupLines(lines) {
    const groups = new Map();
    for (const line of lines) {
      const key = String(line.storeId);
      const group = groups.get(key) ?? {
        storeId: key,
        storeName: line.storeName,
        subtotal: 0,
        productDiscount: 0,
        couponDiscount: 0,
        deliveryFee: 0,
        totalAmount: 0,
        items: [],
      };
      group.subtotal = safeMoneyAdd(group.subtotal, line.regularLineTotal);
      group.productDiscount = safeMoneyAdd(
        group.productDiscount,
        line.discountPerUnit * line.quantity,
      );
      group.items.push(line);
      groups.set(key, group);
    }
    return [...groups.values()]
      .sort((left, right) => left.storeId.localeCompare(right.storeId))
      .map((group) => {
        group.totalAmount = group.subtotal - group.productDiscount;
        return group;
      });
  }

  async function quote(userId, input) {
    const { lines } = await loadAuthoritativeLines(userId);
    const stores = groupLines(lines);
    const subtotal = stores.reduce(
      (sum, group) => safeMoneyAdd(sum, group.subtotal),
      0,
    );
    const productDiscount = stores.reduce(
      (sum, group) => safeMoneyAdd(sum, group.productDiscount),
      0,
    );
    const eligibleAmount = subtotal - productDiscount;
    const deliveryFee = 0;

    let couponDiscount = 0;
    let appliedCouponCode = null;
    if (input.couponCode?.trim()) {
      const evaluated = await couponsService.evaluateCouponForUser(
        input.couponCode,
        userId,
        eligibleAmount,
      );
      if (evaluated) {
        couponDiscount = evaluated.discountAmount;
        appliedCouponCode = evaluated.coupon.code;
      }
    }

    const totalAmount = eligibleAmount + deliveryFee - couponDiscount;
    const allocations = allocateCouponDiscount(stores, couponDiscount);

    return {
      items: lines.map((line) => ({
        ...presentItem(line),
        available: line.available,
        availableQuantity: line.availableQuantity,
      })),
      stores: stores.map((group, index) => {
        const storeCouponDiscount = allocations[index] ?? 0;
        return {
          ...group,
          couponDiscount: storeCouponDiscount,
          totalAmount:
            group.subtotal -
            group.productDiscount +
            group.deliveryFee -
            storeCouponDiscount,
          items: group.items.map((line) => ({
            ...presentItem(line),
            available: line.available,
            availableQuantity: line.availableQuantity,
          })),
        };
      }),
      subtotal,
      productDiscount,
      couponDiscount,
      couponCode: appliedCouponCode,
      deliveryFee,
      totalAmount,
      currency: "BDT",
      canCheckout: lines.every((line) => line.available),
    };
  }

  async function findByIdempotency(userId, idempotencyKeyHash, requestHash) {
    const existing = await checkoutModel
      .findOne({ userId, idempotencyKeyHash })
      .lean();
    if (!existing) return null;
    if (existing.requestHash !== requestHash) {
      throw new ApiError(
        409,
        "IDEMPOTENCY_KEY_REUSED",
        "Idempotency-Key was already used with a different checkout request.",
      );
    }
    const orders = await orderModel
      .find({ _id: { $in: existing.childOrderIds }, userId })
      .sort({ storeId: 1, _id: 1 })
      .lean();
    return { checkout: presentCheckout(existing, orders), replayed: true };
  }

  async function createCheckout(userId, input, idempotencyKey) {
    if (
      typeof idempotencyKey !== "string" ||
      idempotencyKey.trim().length < 8 ||
      idempotencyKey.trim().length > 200
    ) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        "Idempotency-Key must be between 8 and 200 characters.",
      );
    }
    const normalizedKey = idempotencyKey.trim();
    const idempotencyKeyHash = hash(`${String(userId)}:${normalizedKey}`);
    const deliveryAddress = normalizeAddress(input.deliveryAddress);
    const normalizedCouponCode = input.couponCode?.trim().toUpperCase() || null;
    const requestHash = hash(
      JSON.stringify({
        deliveryAddress,
        paymentMethod: input.paymentMethod,
        couponCode: normalizedCouponCode,
      }),
    );
    const replay = await findByIdempotency(
      userId,
      idempotencyKeyHash,
      requestHash,
    );
    if (replay) return replay;

    try {
      const checkoutId = new mongoose.Types.ObjectId();
      const created = await runTransaction(async (session) => {
        const { cart, lines } = await loadAuthoritativeLines(userId, {
          session,
          requireStock: true,
        });
        const stores = groupLines(lines);
        const subtotal = stores.reduce(
          (sum, group) => safeMoneyAdd(sum, group.subtotal),
          0,
        );
        const productDiscount = stores.reduce(
          (sum, group) => safeMoneyAdd(sum, group.productDiscount),
          0,
        );
        const eligibleAmount = subtotal - productDiscount;
        const deliveryFee = 0;

        let couponId = null;
        let couponDiscount = 0;
        if (normalizedCouponCode) {
          const reservedCoupon = await couponsService.reserveCouponForCheckout({
            codeInput: input.couponCode,
            userId,
            checkoutId,
            eligibleAmount,
            session,
          });
          couponId = reservedCoupon.couponId;
          couponDiscount = reservedCoupon.discountAmount;
        }

        const totalAmount = eligibleAmount + deliveryFee - couponDiscount;
        if (!Number.isSafeInteger(totalAmount) || totalAmount < 0) {
          throw new BusinessRuleError("Checkout total is invalid.");
        }

        const couponAllocations = allocateCouponDiscount(
          stores,
          couponDiscount,
        );
        const createdAt = now();
        const reservationExpiresAt = new Date(
          createdAt.getTime() + reservationDurationMs,
        );
        const checkoutNumber = formatNumber("GB", now);
        const orders = [];

        for (let index = 0; index < stores.length; index += 1) {
          const storeGroup = stores[index];
          const orderId = new mongoose.Types.ObjectId();
          const orderSubtotal = storeGroup.subtotal;
          const orderProductDiscount = storeGroup.productDiscount;
          const orderCouponDiscount = couponAllocations[index] ?? 0;
          const orderTotal =
            orderSubtotal - orderProductDiscount - orderCouponDiscount;
          orders.push({
            _id: orderId,
            orderNumber: formatNumber("GB-O", now),
            checkoutId,
            userId,
            storeId: storeGroup.storeId,
            managerId: storeGroup.items[0].managerId,
            items: storeGroup.items.map((line) => ({
              storeProductId: line.storeProductId,
              productId: line.productId,
              productName: line.productName,
              brand: line.brand,
              storeName: line.storeName,
              unit: line.unit,
              baseQuantity: line.baseQuantity,
              variant: line.variant,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              regularUnitPrice: line.regularUnitPrice,
              discountPerUnit: line.discountPerUnit,
              lineTotal: line.lineTotal,
            })),
            subtotal: orderSubtotal,
            productDiscount: orderProductDiscount,
            couponDiscount: orderCouponDiscount,
            deliveryFee: 0,
            totalAmount: orderTotal,
            paymentStatus: "pending",
            orderStatus: "pending",
            deliveryAddress,
            statusHistory: [
              {
                previousStatus: null,
                newStatus: "pending",
                changedBy: userId,
                note: "Order created from customer checkout.",
                changedAt: createdAt,
              },
            ],
            createdAt,
            updatedAt: createdAt,
          });
        }

        const checkoutDocument = {
          _id: checkoutId,
          checkoutNumber,
          userId,
          childOrderIds: orders.map((order) => order._id),
          subtotal,
          productDiscount,
          couponDiscount,
          deliveryFee,
          totalAmount,
          couponId,
          paymentMethod: input.paymentMethod,
          paymentStatus: "pending",
          checkoutStatus: "pending",
          deliveryAddress,
          reservationExpiresAt,
          idempotencyKeyHash,
          requestHash,
          createdAt,
          updatedAt: createdAt,
        };

        for (const line of lines) {
          const reserved = await storeProductModel.updateOne(
            {
              _id: line.storeProductId,
              status: STORE_PRODUCT_STATUSES.ACTIVE,
              $expr: {
                $gte: [
                  { $subtract: ["$stockOnHand", "$reservedStock"] },
                  line.quantity,
                ],
              },
            },
            { $inc: { reservedStock: line.quantity } },
            { session },
          );
          if (reserved.modifiedCount !== 1) {
            throw stockError(
              `Inventory changed for ${line.productName}. Review your cart and try again.`,
            );
          }
        }

        await checkoutModel.create([checkoutDocument], { session });
        await orderModel.create(orders, { session, ordered: true });
        await reservationModel.create(
          lines.map((line) => ({
            checkoutId,
            storeProductId: line.storeProductId,
            storeId: line.storeId,
            quantity: line.quantity,
            status: "active",
            expiresAt: reservationExpiresAt,
          })),
          { session, ordered: true },
        );

        const clearedCart = await cartModel.updateOne(
          { _id: cart._id, updatedAt: cart.updatedAt, __v: cart.__v },
          { $set: { items: [], updatedAt: createdAt }, $inc: { __v: 1 } },
          { session },
        );
        if (clearedCart.matchedCount !== 1) {
          throw new ConflictError(
            "Cart changed while checkout was being created. Review and retry.",
          );
        }

        await jobService.scheduleJob(
          {
            jobType: RESERVATION_EXPIRY_JOB,
            referenceId: checkoutId,
            payload: { checkoutId: String(checkoutId) },
            scheduledAt: reservationExpiresAt,
            deduplicationKey: `reservation.expire:${checkoutId}`,
          },
          { session },
        );

        await outboxService.enqueueOutboxEvent(
          {
            eventType: "checkout.created",
            aggregateType: "checkout",
            aggregateId: checkoutId,
            payload: {
              checkoutId: String(checkoutId),
              orderIds: orders.map((order) => String(order._id)),
            },
            deduplicationKey: `checkout.created:${checkoutId}`,
          },
          { session },
        );
        for (const order of orders) {
          await outboxService.enqueueOutboxEvent(
            {
              eventType: "order.created",
              aggregateType: "order",
              aggregateId: order._id,
              payload: {
                checkoutId: String(checkoutId),
                orderId: String(order._id),
                storeId: String(order.storeId),
              },
              deduplicationKey: `order.created:${order._id}`,
            },
            { session },
          );
        }

        return { checkout: checkoutDocument, orders };
      });

      for (const order of created.orders) {
        if (order.managerId) {
          await notificationsService.createNotification({
            recipientUserId: order.managerId,
            type: "order.created",
            title: "New store order received",
            message: `Order ${order.orderNumber} (${order.items.length} item(s)) was placed for your store.`,
            actionUrl: "/manager",
            metadata: {
              orderId: String(order._id),
              orderNumber: order.orderNumber,
              storeId: String(order.storeId),
            },
          });
        }
      }

      return {
        checkout: presentCheckout(created.checkout, created.orders),
        replayed: false,
      };
    } catch (error) {
      if (isDuplicateKeyError(error) || isUnknownCommitError(error)) {
        const existing = await findByIdempotency(
          userId,
          idempotencyKeyHash,
          requestHash,
        );
        if (existing) return existing;
        if (isUnknownCommitError(error)) {
          throw new ApiError(
            503,
            "SERVICE_UNAVAILABLE",
            "Checkout result could not be confirmed. Retry with the same Idempotency-Key.",
          );
        }
      }
      if (isTransientTransactionConflict(error)) {
        throw stockError(
          "Inventory or cart state changed during checkout. Refresh your cart and try again.",
        );
      }
      throw error;
    }
  }

  async function getCheckout(userId, checkoutId) {
    const checkout = await checkoutModel
      .findOne({ _id: checkoutId, userId })
      .lean();
    if (!checkout) throw new ResourceNotFoundError("Checkout not found.");
    const orders = await orderModel
      .find({ _id: { $in: checkout.childOrderIds }, userId })
      .sort({ storeId: 1, _id: 1 })
      .lean();
    return presentCheckout(checkout, orders);
  }

  async function listCheckouts(userId, { page, limit }) {
    const [items, totalItems] = await Promise.all([
      checkoutModel
        .find({ userId })
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      checkoutModel.countDocuments({ userId }),
    ]);
    return {
      items: items.map((checkout) => presentCheckout(checkout)),
      pagination: buildPaginationMeta({ page, limit, totalItems }),
    };
  }

  async function getOrder(userId, orderId) {
    const order = await orderModel.findOne({ _id: orderId, userId }).lean();
    if (!order) throw new ResourceNotFoundError("Order not found.");
    return presentOrder(order);
  }

  async function listOrders(userId, { page, limit }) {
    const [items, totalItems] = await Promise.all([
      orderModel
        .find({ userId })
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      orderModel.countDocuments({ userId }),
    ]);
    return {
      items: items.map(presentOrder),
      pagination: buildPaginationMeta({ page, limit, totalItems }),
    };
  }

  async function cancelOrder(userId, orderId) {
    return runTransaction(async (session) => {
      const order = await orderModel
        .findOne({ _id: orderId, userId })
        .session(session);
      if (!order) throw new ResourceNotFoundError("Order not found.");
      if (order.orderStatus !== "pending") {
        throw new ApiError(
          400,
          "INVALID_STATE_TRANSITION",
          "Only a pending child order can be cancelled by its customer.",
        );
      }
      const checkout = await checkoutModel
        .findOne({ _id: order.checkoutId, userId })
        .session(session);
      if (!checkout) throw new ResourceNotFoundError("Checkout not found.");
      if (checkout.paymentStatus === "paid") {
        throw new ApiError(
          422,
          "BUSINESS_RULE_VIOLATION",
          "A paid checkout cannot be cancelled in this phase.",
        );
      }

      const itemIds = order.items.map((item) => item.storeProductId);
      const reservations = await reservationModel
        .find({
          checkoutId: checkout._id,
          storeProductId: { $in: itemIds },
          status: "active",
        })
        .session(session);
      for (const reservation of reservations) {
        const restored = await storeProductModel.updateOne(
          {
            _id: reservation.storeProductId,
            reservedStock: { $gte: reservation.quantity },
          },
          { $inc: { reservedStock: -reservation.quantity } },
          { session },
        );
        if (restored.modifiedCount !== 1) {
          throw new BusinessRuleError(
            "Reservation state is inconsistent; cancellation was not applied.",
          );
        }
        reservation.status = "released";
        reservation.releasedAt = now();
        await reservation.save({ session });
      }

      order.orderStatus = "cancelled";
      order.statusHistory.push({
        previousStatus: "pending",
        newStatus: "cancelled",
        changedBy: userId,
        note: "Cancelled by customer.",
        changedAt: now(),
      });
      await order.save({ session });
      const childOrders = await orderModel
        .find({ _id: { $in: checkout.childOrderIds } })
        .session(session);
      checkout.checkoutStatus = aggregateCheckoutStatus(childOrders);
      await checkout.save({ session });
      await outboxService.enqueueOutboxEvent(
        {
          eventType: "order.cancelled",
          aggregateType: "order",
          aggregateId: order._id,
          payload: {
            orderId: String(order._id),
            checkoutId: String(checkout._id),
          },
          deduplicationKey: `order.cancelled:${order._id}`,
        },
        { session },
      );
      return {
        order: presentOrder(order),
        checkout: presentCheckout(checkout, childOrders),
      };
    });
  }

  async function expireCheckoutReservations(checkoutId) {
    return runTransaction(async (session) => {
      const checkout = await checkoutModel
        .findById(checkoutId)
        .session(session);
      if (!checkout) return { released: 0, missing: true };
      if (checkout.paymentStatus === "paid")
        return { released: 0, skippedPaid: true };
      const currentTime = now();
      if (checkout.reservationExpiresAt > currentTime)
        return { released: 0, notDue: true };
      const reservations = await reservationModel
        .find({
          checkoutId,
          status: "active",
          expiresAt: { $lte: currentTime },
        })
        .session(session);
      let released = 0;
      for (const reservation of reservations) {
        const restored = await storeProductModel.updateOne(
          {
            _id: reservation.storeProductId,
            reservedStock: { $gte: reservation.quantity },
          },
          { $inc: { reservedStock: -reservation.quantity } },
          { session },
        );
        if (restored.modifiedCount !== 1) {
          throw new BusinessRuleError(
            "Reservation state is inconsistent; expiry reconciliation was not applied.",
          );
        }
        reservation.status = "expired";
        reservation.releasedAt = currentTime;
        await reservation.save({ session });
        released += reservation.quantity;
      }
      if (released > 0) {
        const pendingOrders = await orderModel
          .find({
            _id: { $in: checkout.childOrderIds },
            orderStatus: "pending",
          })
          .session(session);
        for (const order of pendingOrders) {
          order.orderStatus = "cancelled";
          order.statusHistory.push({
            previousStatus: "pending",
            newStatus: "cancelled",
            changedBy: null,
            note: "System cancellation: inventory reservation expired.",
            changedAt: currentTime,
          });
          await order.save({ session });
        }
        const allOrders = await orderModel
          .find({ _id: { $in: checkout.childOrderIds } })
          .session(session);
        checkout.checkoutStatus = aggregateCheckoutStatus(allOrders);
        await checkout.save({ session });
        await outboxService.enqueueOutboxEvent(
          {
            eventType: "checkout.reservation_expired",
            aggregateType: "checkout",
            aggregateId: checkout._id,
            payload: {
              checkoutId: String(checkout._id),
              releasedQuantity: released,
            },
            deduplicationKey: `checkout.reservation_expired:${checkout._id}`,
          },
          { session },
        );
      }
      return { released, skippedPaid: false };
    });
  }

  return Object.freeze({
    quote,
    createCheckout,
    getCheckout,
    listCheckouts,
    getOrder,
    listOrders,
    cancelOrder,
    expireCheckoutReservations,
  });
}