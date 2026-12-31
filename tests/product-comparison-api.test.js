// server/tests/product-comparison-api.test.js
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import request from "supertest";
import { createApp } from "../src/app.js";
import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import { loadEnv } from "../src/config/env.js";
import { createRouteRateLimiter } from "../src/middleware/rate-limit.js";
import { Category } from "../src/models/category.model.js";
import { Product } from "../src/models/product.model.js";
import { Store } from "../src/models/store.model.js";
import { StoreProduct } from "../src/models/store-product.model.js";
import { User } from "../src/models/user.model.js";
import {
  calculateDiscountPercent,
  calculateEffectivePrice,
} from "../src/modules/products/pricing.js";

const ALLOWED_OFFER_KEYS = new Set([
  "id",
  "productId",
  "store",
  "regularPrice",
  "discountedPrice",
  "effectivePrice",
  "discountPercent",
  "inStock",
  "isFeatured",
  "isLowestPrice",
  "isUniqueLowestPrice",
  "nextCheapestPrice",
  "priceDifferenceAmount",
  "priceAdvantagePercent",
]);
const ALLOWED_STORE_KEYS = new Set(["id", "name", "slug", "logoUrl"]);
const ALLOWED_SUMMARY_KEYS = new Set([
  "offerCount",
  "inStockOfferCount",
  "lowestEffectivePrice",
  "hasDiscount",
]);
const ALLOWED_PRODUCT_KEYS = new Set([
  "id",
  "name",
  "slug",
  "brand",
  "description",
  "categoryId",
  "unit",
  "baseQuantity",
  "images",
  "comparisonGroupId",
  "attributes",
  "isActive",
  "createdAt",
  "updatedAt",
  "offerSummary",
  "offers",
]);

function buildConfig(uri) {
  return loadEnv({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    MONGODB_URI: uri,
    MONGODB_DB_NAME: "greenbasket_product_comparison_api_test",
  });
}

function expectSafeComparedProduct(product) {
  expect(Object.keys(product).sort()).toEqual([...ALLOWED_PRODUCT_KEYS].sort());
  expect(Object.keys(product.offerSummary).sort()).toEqual(
    [...ALLOWED_SUMMARY_KEYS].sort(),
  );
  for (const offer of product.offers) {
    expect(Object.keys(offer).sort()).toEqual([...ALLOWED_OFFER_KEYS].sort());
    expect(Object.keys(offer.store).sort()).toEqual(
      [...ALLOWED_STORE_KEYS].sort(),
    );
  }
}

function expectNoPrivateFields(payload) {
  const forbiddenKeys = new Set([
    "sku",
    "stockOnHand",
    "reservedStock",
    "availableStock",
    "managerId",
    "sellerApplicationId",
    "phone",
    "email",
    "address",
    "bannerUrl",
    "status",
    "__v",
    "_activeCategory",
    "_activeStore",
    "_eligibleOffers",
    "_inStockOffers",
    "_matchingOffers",
    "_sortPrice",
    "_hasSortPrice",
    "_textScore",
    "_priceValid",
    "_stockValid",
    "_effectivePrice",
    "_inStock",
  ]);

  function walk(node) {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        expect(forbiddenKeys.has(key)).toBe(false);
        walk(value);
      }
    }
  }

  walk(payload);
}

describe("Stage 5 Product API — P3 (Public Product Comparison)", () => {
  let replSet;
  let config;
  let app;
  let manager;
  let activeCategory;
  let otherActiveCategory;
  let inactiveCategory;
  let activeStoreA;
  let activeStoreB;
  let inactiveStore;
  let pendingStore;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      binary: { version: "7.0.14" },
    });
    config = buildConfig(replSet.getUri());
    await connectDatabase(config);
    await Promise.all([
      User.init(),
      Category.init(),
      Product.init(),
      Store.init(),
      StoreProduct.init(),
    ]);

    manager = await User.create({
      name: "Comparison Manager",
      email: "manager-comparison@example.com",
      roles: ["customer", "store_manager"],
      status: "active",
    });

    app = createApp({ config });
  });

  afterEach(async () => {
    await Promise.all([
      Product.collection.deleteMany({}),
      StoreProduct.collection.deleteMany({}),
      Category.collection.deleteMany({}),
      Store.collection.deleteMany({}),
    ]);
  });

  afterAll(async () => {
    await disconnectDatabase();
    await replSet.stop();
  });

  async function seedCategories() {
    [activeCategory, otherActiveCategory, inactiveCategory] = await Promise.all(
      [
        Category.create({
          name: "Cooking Oil",
          slug: "cooking-oil",
          isActive: true,
        }),
        Category.create({
          name: "Rice",
          slug: "rice",
          isActive: true,
        }),
        Category.create({
          name: "Archived",
          slug: "archived",
          isActive: false,
        }),
      ],
    );
  }

  async function seedStores() {
    [activeStoreA, activeStoreB, inactiveStore, pendingStore] =
      await Promise.all([
        Store.create({
          name: "Aqua Mart",
          slug: "aqua-mart",
          status: "active",
          managerId: manager._id,
          logoUrl: "https://cdn.example.com/aqua.png",
          address: { street: "1 Main St", city: "Dhaka" },
        }),
        Store.create({
          name: "Bazar Express",
          slug: "bazar-express",
          status: "active",
          managerId: manager._id,
          address: { street: "2 Main St", city: "Dhaka" },
        }),
        Store.create({
          name: "Closed Shop",
          slug: "closed-shop",
          status: "inactive",
          managerId: manager._id,
          address: { street: "3 Main St", city: "Dhaka" },
        }),
        Store.create({
          name: "Pending Shop",
          slug: "pending-shop",
          status: "pending",
          managerId: manager._id,
          address: { street: "4 Main St", city: "Dhaka" },
        }),
      ]);
  }

  async function createProductDoc(overrides = {}) {
    return Product.create({
      name: "Generic Product",
      slug: `generic-${randomUUID()}`,
      brand: "GenericBrand",
      description: "Generic description",
      categoryId: activeCategory._id,
      unit: "litre",
      baseQuantity: 1,
      attributes: {},
      isActive: true,
      ...overrides,
    });
  }

  async function createOffer({
    productId,
    storeId,
    regularPrice,
    discountedPrice = null,
    stockOnHand = 10,
    reservedStock = 0,
    sku = null,
    isFeatured = false,
    status = "active",
  }) {
    return StoreProduct.create({
      productId,
      storeId,
      regularPrice,
      discountedPrice,
      stockOnHand,
      reservedStock,
      sku,
      isFeatured,
      status,
    });
  }

  it("returns the anchor and compatible products in a valid comparison group", async () => {
    await seedCategories();
    await seedStores();

    const anchor = await createProductDoc({
      name: "Anchor Oil",
      attributes: { variant: "refined" },
    });
    anchor.comparisonGroupId = anchor._id;
    await anchor.save();
    const siblingA = await createProductDoc({
      name: "Sibling A",
      comparisonGroupId: anchor._id,
      attributes: { variant: "refined" },
    });
    const siblingB = await createProductDoc({
      name: "Sibling B",
      comparisonGroupId: anchor._id,
      attributes: { variant: "refined" },
    });

    await createOffer({
      productId: anchor._id,
      storeId: activeStoreA._id,
      regularPrice: 20000,
    });
    await createOffer({
      productId: siblingA._id,
      storeId: activeStoreA._id,
      regularPrice: 15000,
    });
    await createOffer({
      productId: siblingB._id,
      storeId: activeStoreA._id,
      regularPrice: 18000,
    });

    const res = await request(app).get(
      `/api/v1/products/${anchor._id}/compare`,
    );
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Object.keys(res.body.data).sort()).toEqual(["anchor", "products"]);
    expect(res.headers["cache-control"]).not.toBe("no-store");

    expect(res.body.data.anchor.id).toBe(anchor._id.toString());
    expect(res.body.data.anchor.comparisonGroupId).toBe(anchor._id.toString());
    expect(res.body.data.anchor.offerSummary).toEqual({
      offerCount: 1,
      inStockOfferCount: 1,
      lowestEffectivePrice: 20000,
      hasDiscount: false,
    });

    expect(res.body.data.products.map((product) => product.id)).toEqual([
      siblingA._id.toString(),
      siblingB._id.toString(),
    ]);
    expect(
      res.body.data.products.some(
        (product) => product.id === anchor._id.toString(),
      ),
    ).toBe(false);

    expectSafeComparedProduct(res.body.data.anchor);
    res.body.data.products.forEach(expectSafeComparedProduct);
    expectNoPrivateFields(res.body);
  });

  it("uses the anchor's comparisonGroupId without inventing group membership", async () => {
    await seedCategories();
    await seedStores();

    const root = await createProductDoc({ name: "Group Root" });
    const otherRoot = await createProductDoc({ name: "Other Root" });
    const anchor = await createProductDoc({
      name: "Anchor",
      comparisonGroupId: root._id,
    });
    const sibling = await createProductDoc({
      name: "Sibling",
      comparisonGroupId: root._id,
    });
    await createProductDoc({
      name: "Other Group Sibling",
      comparisonGroupId: otherRoot._id,
      attributes: { variant: "refined" },
    });
    await createProductDoc({ name: "No Group Product" });

    const res = await request(app).get(
      `/api/v1/products/${anchor._id}/compare`,
    );
    expect(res.status).toBe(200);
    expect(res.body.data.anchor.id).toBe(anchor._id.toString());
    expect(res.body.data.anchor.comparisonGroupId).toBe(root._id.toString());
    expect(res.body.data.products.map((product) => product.id)).toEqual([
      sibling._id.toString(),
    ]);
  });

  it("applies isComparableProducts compatibility across category, unit, baseQuantity, and variant", async () => {
    await seedCategories();
    await seedStores();

    const anchor = await createProductDoc({
      name: "Anchor",
      categoryId: activeCategory._id,
      unit: "litre",
      baseQuantity: 1,
      attributes: { variant: "Refined" },
    });
    anchor.comparisonGroupId = anchor._id;
    await anchor.save();

    const compatible = await createProductDoc({
      name: "Compatible Variant Case",
      comparisonGroupId: anchor._id,
      categoryId: activeCategory._id,
      unit: "litre",
      baseQuantity: 1,
      attributes: { variant: " refined " },
    });

    const mismatches = [
      {
        name: "Different Active Category",
        categoryId: otherActiveCategory._id,
      },
      { name: "Inactive Category", categoryId: inactiveCategory._id },
      { name: "Different Unit", unit: "ml" },
      { name: "Different Base Quantity", baseQuantity: 2 },
      { name: "Different Variant", attributes: { variant: "unrefined" } },
      { name: "Non String Variant", attributes: { variant: 123 } },
      { name: "Inactive Product", isActive: false },
    ];

    for (const mismatch of mismatches) {
      await createProductDoc({
        ...mismatch,
        comparisonGroupId: anchor._id,
      });
    }

    const res = await request(app).get(
      `/api/v1/products/${anchor._id}/compare`,
    );
    expect(res.status).toBe(200);
    expect(res.body.data.products.map((product) => product.id)).toEqual([
      compatible._id.toString(),
    ]);
  });

  it("returns 404 for missing, inactive, groupless, and non-comparable anchors", async () => {
    await seedCategories();
    await seedStores();

    const inactiveAnchor = await createProductDoc({
      name: "Inactive Anchor",
      isActive: false,
    });
    inactiveAnchor.comparisonGroupId = inactiveAnchor._id;
    await inactiveAnchor.save();

    const archivedCatAnchor = await createProductDoc({
      name: "Archived Category Anchor",
      categoryId: inactiveCategory._id,
    });
    archivedCatAnchor.comparisonGroupId = archivedCatAnchor._id;
    await archivedCatAnchor.save();

    const grouplessAnchor = await createProductDoc({ name: "Groupless" });

    const aloneAnchor = await createProductDoc({ name: "Alone" });
    aloneAnchor.comparisonGroupId = aloneAnchor._id;
    await aloneAnchor.save();

    // Incompatible sibling: different unit in the same group.
    await createProductDoc({
      name: "Incompatible Sibling",
      comparisonGroupId: aloneAnchor._id,
      unit: "ml",
    });

    for (const target of [
      new mongoose.Types.ObjectId(),
      inactiveAnchor._id,
      archivedCatAnchor._id,
      grouplessAnchor._id,
      aloneAnchor._id,
    ]) {
      const res = await request(app).get(`/api/v1/products/${target}/compare`);
      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe("RESOURCE_NOT_FOUND");
      expect(res.body.error.requestId).toBeDefined();
    }
  });

  it("rejects invalid product IDs with 400 VALIDATION_ERROR", async () => {
    const res = await request(app).get(
      "/api/v1/products/not-an-object-id/compare",
    );
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(res.body.error.requestId).toBeDefined();
  });

  it("includes only eligible offers and never exposes private fields", async () => {
    await seedCategories();
    await seedStores();

    const anchor = await createProductDoc({ name: "Anchor" });
    anchor.comparisonGroupId = anchor._id;
    await anchor.save();

    const sibling = await createProductDoc({
      name: "Sibling",
      comparisonGroupId: anchor._id,
    });

    await createOffer({
      productId: anchor._id,
      storeId: activeStoreA._id,
      regularPrice: 20000,
      sku: "SECRET-ANCHOR",
      stockOnHand: 10,
      reservedStock: 2,
      isFeatured: true,
    });
    await createOffer({
      productId: anchor._id,
      storeId: activeStoreB._id,
      regularPrice: 15000,
      status: "inactive",
    });
    await createOffer({
      productId: anchor._id,
      storeId: inactiveStore._id,
      regularPrice: 9000,
    });
    await createOffer({
      productId: anchor._id,
      storeId: pendingStore._id,
      regularPrice: 8000,
    });

    await createOffer({
      productId: sibling._id,
      storeId: activeStoreB._id,
      regularPrice: 18000,
      discountedPrice: 15000,
      sku: "SECRET-SIBLING",
    });
    await createOffer({
      productId: sibling._id,
      storeId: activeStoreA._id,
      regularPrice: 12000,
      stockOnHand: 5,
      reservedStock: 5,
    });

    const res = await request(app).get(
      `/api/v1/products/${anchor._id}/compare`,
    );
    expect(res.status).toBe(200);

    expect(res.body.data.anchor.offerSummary).toEqual({
      offerCount: 1,
      inStockOfferCount: 1,
      lowestEffectivePrice: 20000,
      hasDiscount: false,
    });
    expect(res.body.data.anchor.offers).toHaveLength(1);
    expect(res.body.data.anchor.offers[0].store).toEqual({
      id: activeStoreA._id.toString(),
      name: "Aqua Mart",
      slug: "aqua-mart",
      logoUrl: "https://cdn.example.com/aqua.png",
    });

    const compared = res.body.data.products[0];
    expect(compared.offerSummary).toEqual({
      offerCount: 2,
      inStockOfferCount: 1,
      lowestEffectivePrice: 15000,
      hasDiscount: true,
    });
    expect(compared.offers).toHaveLength(2);
    expect(compared.offers[0]).toMatchObject({
      effectivePrice: 15000,
      discountPercent: calculateDiscountPercent(18000, 15000),
      inStock: true,
    });
    expect(compared.offers[1]).toMatchObject({
      effectivePrice: 12000,
      inStock: false,
      isLowestPrice: false,
      isUniqueLowestPrice: false,
      nextCheapestPrice: null,
      priceDifferenceAmount: null,
      priceAdvantagePercent: null,
    });

    expectSafeComparedProduct(res.body.data.anchor);
    res.body.data.products.forEach(expectSafeComparedProduct);
    expectNoPrivateFields(res.body);
  });

  it("uses effective prices and lowest-price comparison fields with deterministic ordering", async () => {
    await seedCategories();
    await seedStores();

    const anchor = await createProductDoc({ name: "Anchor" });
    anchor.comparisonGroupId = anchor._id;
    await anchor.save();

    const cheap = await createProductDoc({
      name: "Cheapest",
      comparisonGroupId: anchor._id,
    });
    const tiedA = await createProductDoc({
      name: "Tied A",
      comparisonGroupId: anchor._id,
    });
    const tiedB = await createProductDoc({
      name: "Tied B",
      comparisonGroupId: anchor._id,
    });
    const expensive = await createProductDoc({
      name: "Expensive",
      comparisonGroupId: anchor._id,
    });

    await createOffer({
      productId: anchor._id,
      storeId: activeStoreA._id,
      regularPrice: 20000,
      discountedPrice: 16400,
    });
    await createOffer({
      productId: anchor._id,
      storeId: activeStoreB._id,
      regularPrice: 18000,
    });
    await createOffer({
      productId: cheap._id,
      storeId: activeStoreA._id,
      regularPrice: 15000,
    });
    await createOffer({
      productId: tiedA._id,
      storeId: activeStoreA._id,
      regularPrice: 16000,
      discountedPrice: 15000,
    });
    await createOffer({
      productId: tiedB._id,
      storeId: activeStoreB._id,
      regularPrice: 15000,
    });
    await createOffer({
      productId: expensive._id,
      storeId: activeStoreA._id,
      regularPrice: 25000,
    });

    const res = await request(app).get(
      `/api/v1/products/${anchor._id}/compare`,
    );
    expect(res.status).toBe(200);

    const expectedOrder = [cheap, tiedA, tiedB]
      .map((product) => product._id.toString())
      .sort((a, b) => a.localeCompare(b))
      .concat(expensive._id.toString());
    expect(res.body.data.products.map((product) => product.id)).toEqual(
      expectedOrder,
    );

    const anchorOfferA = res.body.data.anchor.offers.find(
      (offer) => offer.store.id === activeStoreA._id.toString(),
    );
    expect(anchorOfferA).toMatchObject({
      regularPrice: 20000,
      discountedPrice: 16400,
      effectivePrice: calculateEffectivePrice(20000, 16400),
      discountPercent: calculateDiscountPercent(20000, 16400),
      isLowestPrice: true,
      isUniqueLowestPrice: true,
      nextCheapestPrice: 18000,
      priceDifferenceAmount: 1600,
      priceAdvantagePercent: 8.9,
    });

    const cheapOffer = res.body.data.products.find(
      (product) => product.id === cheap._id.toString(),
    ).offers[0];
    expect(cheapOffer).toMatchObject({
      effectivePrice: 15000,
      isLowestPrice: true,
      isUniqueLowestPrice: true,
      nextCheapestPrice: null,
      priceDifferenceAmount: null,
      priceAdvantagePercent: null,
    });
  });

  it("includes compatible products with zero eligible offers and sorts them last", async () => {
    await seedCategories();
    await seedStores();

    const anchor = await createProductDoc({ name: "Anchor" });
    anchor.comparisonGroupId = anchor._id;
    await anchor.save();

    const priced = await createProductDoc({
      name: "Priced",
      comparisonGroupId: anchor._id,
    });
    const offerless = await createProductDoc({
      name: "Offerless",
      comparisonGroupId: anchor._id,
    });
    const onlyIneligible = await createProductDoc({
      name: "Only Ineligible",
      comparisonGroupId: anchor._id,
    });
    const outOfStockOnly = await createProductDoc({
      name: "Out Of Stock Only",
      comparisonGroupId: anchor._id,
    });

    await createOffer({
      productId: anchor._id,
      storeId: activeStoreA._id,
      regularPrice: 10000,
    });
    await createOffer({
      productId: priced._id,
      storeId: activeStoreA._id,
      regularPrice: 12000,
    });
    await createOffer({
      productId: onlyIneligible._id,
      storeId: inactiveStore._id,
      regularPrice: 8000,
    });
    await createOffer({
      productId: onlyIneligible._id,
      storeId: activeStoreA._id,
      regularPrice: 9000,
      status: "inactive",
    });
    await createOffer({
      productId: outOfStockOnly._id,
      storeId: activeStoreB._id,
      regularPrice: 7000,
      stockOnHand: 0,
    });

    const res = await request(app).get(
      `/api/v1/products/${anchor._id}/compare`,
    );
    expect(res.status).toBe(200);

    const sortedLastIds = [offerless, onlyIneligible, outOfStockOnly]
      .map((product) => product._id.toString())
      .sort((a, b) => a.localeCompare(b));
    expect(res.body.data.products.map((product) => product.id)).toEqual([
      priced._id.toString(),
      ...sortedLastIds,
    ]);

    for (const doc of [offerless, onlyIneligible]) {
      const product = res.body.data.products.find(
        (item) => item.id === doc._id.toString(),
      );
      expect(product.offerSummary).toEqual({
        offerCount: 0,
        inStockOfferCount: 0,
        lowestEffectivePrice: null,
        hasDiscount: false,
      });
      expect(product.offers).toEqual([]);
    }

    const outOfStockProduct = res.body.data.products.find(
      (item) => item.id === outOfStockOnly._id.toString(),
    );
    expect(outOfStockProduct.offerSummary).toEqual({
      offerCount: 1,
      inStockOfferCount: 0,
      lowestEffectivePrice: null,
      hasDiscount: false,
    });
    expect(outOfStockProduct.offers[0]).toMatchObject({
      effectivePrice: 7000,
      inStock: false,
    });
  });

  it("reuses the public read rate limiter without requiring authentication or CSRF", async () => {
    const limitedApp = createApp({
      config,
      productOptions: {
        rateLimiters: {
          read: createRouteRateLimiter({
            name: "testPublicComparisonRead",
            policy: { windowSeconds: 60, max: 1 },
          }),
        },
      },
    });

    const first = await request(limitedApp).get(
      `/api/v1/products/${new mongoose.Types.ObjectId()}/compare`,
    );
    expect(first.status).toBe(404);
    expect(first.headers["cache-control"]).not.toBe("no-store");

    const second = await request(limitedApp).get(
      `/api/v1/products/${new mongoose.Types.ObjectId()}/compare`,
    );
    expect(second.status).toBe(429);
    expect(second.body.success).toBe(false);
    expect(second.body.error.code).toBe("RATE_LIMITED");
    expect(second.headers["retry-after"]).toBeDefined();

    const sharedBucket = await request(limitedApp).get("/api/v1/products");
    expect(sharedBucket.status).toBe(429);
    expect(sharedBucket.body.error.code).toBe("RATE_LIMITED");
  });
});
