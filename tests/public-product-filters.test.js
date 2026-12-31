// server/tests/public-product-filters.test.js
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import request from "supertest";
import { createApp } from "../src/app.js";
import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import { loadEnv } from "../src/config/env.js";
import { Category } from "../src/models/category.model.js";
import { Product } from "../src/models/product.model.js";
import { Store } from "../src/models/store.model.js";
import { StoreProduct } from "../src/models/store-product.model.js";
import { User } from "../src/models/user.model.js";

const ALLOWED_OFFER_KEYS = [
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
];
const ALLOWED_PRODUCT_KEYS = [
  "attributes",
  "baseQuantity",
  "brand",
  "categoryId",
  "comparisonGroupId",
  "createdAt",
  "description",
  "id",
  "images",
  "isActive",
  "name",
  "offerSummary",
  "slug",
  "unit",
  "updatedAt",
];
const FORBIDDEN_KEYS = new Set([
  "address",
  "availableStock",
  "bannerUrl",
  "email",
  "managerId",
  "phone",
  "reservedStock",
  "sellerApplicationId",
  "sku",
  "status",
  "stockOnHand",
  "__v",
  "_activeCategory",
  "_activeStore",
  "_eligibleOffers",
  "_effectivePrice",
  "_hasDiscount",
  "_hasSortPrice",
  "_inStock",
  "_inStockOffers",
  "_matchingOffers",
  "_priceValid",
  "_sortPrice",
  "_stockValid",
  "_textScore",
]);

function buildConfig(uri) {
  return loadEnv({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    MONGODB_URI: uri,
    MONGODB_DB_NAME: "greenbasket_public_product_filters_test",
  });
}

function expectSafePayload(payload) {
  function walk(node) {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        expect(FORBIDDEN_KEYS.has(key)).toBe(false);
        walk(value);
      }
    }
  }

  walk(payload);
}

function expectSafeProducts(items) {
  for (const product of items) {
    expect(Object.keys(product).sort()).toEqual(
      [...ALLOWED_PRODUCT_KEYS].sort(),
    );
    expect(Object.keys(product.offerSummary).sort()).toEqual([
      "hasDiscount",
      "inStockOfferCount",
      "lowestEffectivePrice",
      "offerCount",
    ]);
    for (const offer of product.offers ?? []) {
      expect(Object.keys(offer).sort()).toEqual([...ALLOWED_OFFER_KEYS].sort());
      expect(Object.keys(offer.store).sort()).toEqual([
        "id",
        "logoUrl",
        "name",
        "slug",
      ]);
    }
  }
}

describe("Stage 5 B3 — Discounted and Featured Public Product Filters", () => {
  let replSet;
  let config;
  let app;
  let manager;
  let activeCategory;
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
      name: "Store Manager",
      email: `manager-${randomUUID()}@example.com`,
      roles: ["customer", "store_manager"],
      status: "active",
    });
    app = createApp({ config });
  });

  afterEach(async () => {
    await Promise.all([
      StoreProduct.collection.deleteMany({}),
      Product.collection.deleteMany({}),
      Category.collection.deleteMany({}),
      Store.collection.deleteMany({}),
    ]);
  });

  afterAll(async () => {
    await disconnectDatabase();
    await replSet.stop();
  });

  async function seedCategories() {
    [activeCategory, , inactiveCategory] = await Promise.all([
      Category.create({
        name: "Cooking Oil",
        slug: `cooking-oil-${randomUUID()}`,
        isActive: true,
      }),
      Category.create({
        name: "Rice",
        slug: `rice-${randomUUID()}`,
        isActive: true,
      }),
      Category.create({
        name: "Archived",
        slug: `archived-${randomUUID()}`,
        isActive: false,
      }),
    ]);
  }

  async function seedStores() {
    [activeStoreA, activeStoreB, inactiveStore, pendingStore] =
      await Promise.all([
        Store.create({
          name: "Aqua Mart",
          slug: `aqua-mart-${randomUUID()}`,
          status: "active",
          managerId: manager._id,
          address: { street: "1 Main St", city: "Dhaka" },
        }),
        Store.create({
          name: "Bazar Express",
          slug: `bazar-express-${randomUUID()}`,
          status: "active",
          managerId: manager._id,
          address: { street: "2 Main St", city: "Dhaka" },
        }),
        Store.create({
          name: "Closed Shop",
          slug: `closed-shop-${randomUUID()}`,
          status: "inactive",
          managerId: manager._id,
          address: { street: "3 Main St", city: "Dhaka" },
        }),
        Store.create({
          name: "Pending Shop",
          slug: `pending-shop-${randomUUID()}`,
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
      unit: "kg",
      baseQuantity: 1,
      isActive: true,
      ...overrides,
    });
  }

  async function createOffer({
    productId,
    storeId = activeStoreA._id,
    regularPrice = 20000,
    discountedPrice = null,
    stockOnHand = 10,
    reservedStock = 0,
    isFeatured = false,
    status = "active",
    omitIsFeatured = false,
  }) {
    const doc = await StoreProduct.create({
      productId,
      storeId,
      regularPrice,
      discountedPrice,
      stockOnHand,
      reservedStock,
      isFeatured,
      status,
    });
    if (omitIsFeatured) {
      await StoreProduct.collection.updateOne(
        { _id: doc._id },
        { $unset: { isFeatured: "" } },
      );
    }
    return doc;
  }

  async function idsFor(query) {
    const res = await request(app).get(`/api/v1/products${query}`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expectSafeProducts(res.body.data.items);
    expectSafePayload(res.body);
    return res.body.data.items.map((item) => item.id);
  }

  it("filters discounted=true and discounted=false on eligible offers only", async () => {
    await seedCategories();
    await seedStores();

    const discounted = await createProductDoc({ name: "Discounted Product" });
    await createOffer({
      productId: discounted._id,
      regularPrice: 20000,
      discountedPrice: 16000,
    });

    const regular = await createProductDoc({ name: "Regular Product" });
    await createOffer({ productId: regular._id, regularPrice: 20000 });

    const equalDiscount = await createProductDoc({
      name: "Invalid Equal Discount",
    });
    await StoreProduct.collection.insertOne({
      productId: equalDiscount._id,
      storeId: activeStoreA._id,
      regularPrice: 20000,
      discountedPrice: 20000,
      stockOnHand: 10,
      reservedStock: 0,
      status: "active",
      isFeatured: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const invalidDiscount = await createProductDoc({
      name: "Invalid Fractional Discount",
    });
    await StoreProduct.collection.insertOne({
      productId: invalidDiscount._id,
      storeId: activeStoreA._id,
      regularPrice: 20000,
      discountedPrice: 100.5,
      stockOnHand: 10,
      reservedStock: 0,
      status: "active",
      isFeatured: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const inactiveOffer = await createProductDoc({
      name: "Inactive Offer Product",
    });
    await createOffer({
      productId: inactiveOffer._id,
      regularPrice: 20000,
      discountedPrice: 10000,
      status: "inactive",
    });

    const inactiveStoreProduct = await createProductDoc({
      name: "Inactive Store Product",
    });
    await createOffer({
      productId: inactiveStoreProduct._id,
      storeId: inactiveStore._id,
      regularPrice: 20000,
      discountedPrice: 10000,
    });

    const pendingStoreProduct = await createProductDoc({
      name: "Pending Store Product",
    });
    await createOffer({
      productId: pendingStoreProduct._id,
      storeId: pendingStore._id,
      regularPrice: 20000,
      discountedPrice: 10000,
    });

    await createProductDoc({ name: "Offerless Product" });

    expect(await idsFor("?discounted=true")).toEqual([
      discounted._id.toString(),
    ]);
    expect((await idsFor("?discounted=false")).sort()).toEqual(
      [regular._id.toString(), equalDiscount._id.toString()].sort(),
    );

    const discountedRes = await request(app).get(
      "/api/v1/products?discounted=true",
    );
    expect(discountedRes.body.data.items[0].offerSummary).toEqual({
      offerCount: 1,
      inStockOfferCount: 1,
      lowestEffectivePrice: 16000,
      hasDiscount: true,
    });
  });

  it("filters featured=true and featured=false, treating missing isFeatured as false", async () => {
    await seedCategories();
    await seedStores();

    const featured = await createProductDoc({ name: "Featured Product" });
    await createOffer({ productId: featured._id, isFeatured: true });

    const notFeatured = await createProductDoc({
      name: "Not Featured Product",
    });
    await createOffer({ productId: notFeatured._id, isFeatured: false });

    const missingFlag = await createProductDoc({
      name: "Missing Flag Product",
    });
    await createOffer({ productId: missingFlag._id, omitIsFeatured: true });

    const inactiveFeaturedOffer = await createProductDoc({
      name: "Inactive Featured Offer",
    });
    await createOffer({
      productId: inactiveFeaturedOffer._id,
      isFeatured: true,
      status: "inactive",
    });

    const inactiveStoreFeatured = await createProductDoc({
      name: "Inactive Store Featured",
    });
    await createOffer({
      productId: inactiveStoreFeatured._id,
      storeId: inactiveStore._id,
      isFeatured: true,
    });

    await createProductDoc({ name: "Offerless Featured Candidate" });

    expect(await idsFor("?featured=true")).toEqual([featured._id.toString()]);
    expect((await idsFor("?featured=false")).sort()).toEqual(
      [notFeatured._id.toString(), missingFlag._id.toString()].sort(),
    );

    const detailRes = await request(app).get(
      `/api/v1/products/${missingFlag._id}`,
    );
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.offers[0].isFeatured).toBe(false);
  });

  it("requires all offer predicates to match the SAME eligible offer", async () => {
    await seedCategories();
    await seedStores();

    // Matching product: Store A has all predicates on one offer.
    const matching = await createProductDoc({ name: "Same Offer Match" });
    await createOffer({
      productId: matching._id,
      storeId: activeStoreA._id,
      regularPrice: 20000,
      discountedPrice: 16000,
      stockOnHand: 8,
      isFeatured: true,
    });

    // Cross-offer product: discount+featured at A (out of stock), price+stock at B.
    const crossOffer = await createProductDoc({ name: "Cross Offer Mismatch" });
    await createOffer({
      productId: crossOffer._id,
      storeId: activeStoreA._id,
      regularPrice: 25000,
      discountedPrice: 16000,
      stockOnHand: 0,
      isFeatured: true,
    });
    await createOffer({
      productId: crossOffer._id,
      storeId: activeStoreB._id,
      regularPrice: 17000,
      stockOnHand: 8,
      isFeatured: false,
    });

    const combinedQuery =
      `?discounted=true&featured=true&inStock=true` +
      `&storeId=${activeStoreA._id}&minPrice=15000&maxPrice=18000`;
    expect(await idsFor(combinedQuery)).toEqual([matching._id.toString()]);

    // Cross-product discount+featured: discount on A, featured on B.
    const splitFeatures = await createProductDoc({ name: "Split Features" });
    await createOffer({
      productId: splitFeatures._id,
      storeId: activeStoreA._id,
      regularPrice: 20000,
      discountedPrice: 16000,
      isFeatured: false,
    });
    await createOffer({
      productId: splitFeatures._id,
      storeId: activeStoreB._id,
      regularPrice: 20000,
      isFeatured: true,
    });
    // crossOffer qualifies on its Store A offer when stock/store/price are not constrained;
    // splitFeatures never qualifies because discount and featured live on different offers.
    expect((await idsFor("?discounted=true&featured=true")).sort()).toEqual(
      [matching._id.toString(), crossOffer._id.toString()].sort(),
    );
  });

  it("combines text, category, brand, boolean filters and pagination", async () => {
    await seedCategories();
    await seedStores();

    const makeProduct = async (name, categoryId, brand) => {
      const doc = await createProductDoc({ name, categoryId, brand });
      await createOffer({
        productId: doc._id,
        regularPrice: 20000,
        discountedPrice: 16000,
        isFeatured: true,
      });
      return doc;
    };

    const p1 = await makeProduct(
      "Sunflower Oil",
      activeCategory._id,
      "FreshDrop",
    );
    const p2 = await makeProduct(
      "Mustard Oil",
      activeCategory._id,
      "FreshDrop",
    );
    const p3 = await makeProduct(
      "Soybean Oil",
      activeCategory._id,
      "OtherBrand",
    );
    await makeProduct("Sunflower Oil Old", inactiveCategory._id, "FreshDrop");

    const page1 = await request(app).get(
      `/api/v1/products?q=Oil&categoryId=${activeCategory._id}` +
        "&brand=FreshDrop&discounted=true&featured=true" +
        "&sort=name_asc&page=1&limit=1",
    );
    expect(page1.status).toBe(200);
    expect(page1.body.data.items.map((item) => item.id)).toEqual([
      p2._id.toString(),
    ]);
    expect(page1.body.meta.pagination).toEqual({
      page: 1,
      limit: 1,
      totalItems: 2,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    });

    const page2 = await request(app).get(
      `/api/v1/products?q=Oil&categoryId=${activeCategory._id}` +
        "&brand=FreshDrop&discounted=true&featured=true" +
        "&sort=name_asc&page=2&limit=1",
    );
    expect(page2.status).toBe(200);
    expect(page2.body.data.items.map((item) => item.id)).toEqual([
      p1._id.toString(),
    ]);
    expect(page2.body.meta.pagination).toMatchObject({
      page: 2,
      totalItems: 2,
      hasNextPage: false,
      hasPreviousPage: true,
    });
    expect(p3._id.toString()).not.toEqual(page2.body.data.items[0].id);
  });

  it("sorts by matching offers' effective price when discounted filters are supplied", async () => {
    await seedCategories();
    await seedStores();

    const cheap = await createProductDoc({ name: "Cheap Discounted" });
    await createOffer({
      productId: cheap._id,
      regularPrice: 20000,
      discountedPrice: 12000,
    });

    const expensive = await createProductDoc({ name: "Expensive Discounted" });
    await createOffer({
      productId: expensive._id,
      regularPrice: 30000,
      discountedPrice: 18000,
    });

    const mixed = await createProductDoc({ name: "Mixed Offers" });
    await createOffer({
      productId: mixed._id,
      storeId: activeStoreA._id,
      regularPrice: 25000,
      discountedPrice: 15000,
    });
    await createOffer({
      productId: mixed._id,
      storeId: activeStoreB._id,
      regularPrice: 10000,
      stockOnHand: 5,
    });

    expect(await idsFor("?discounted=true&sort=price_asc")).toEqual([
      cheap._id.toString(),
      mixed._id.toString(),
      expensive._id.toString(),
    ]);
    expect(await idsFor("?discounted=true&sort=price_desc")).toEqual([
      expensive._id.toString(),
      mixed._id.toString(),
      cheap._id.toString(),
    ]);
    expect(
      await idsFor(
        `?discounted=true&storeId=${activeStoreA._id}&minPrice=14000&sort=price_asc`,
      ),
    ).toEqual([mixed._id.toString(), expensive._id.toString()]);
    expect(
      await idsFor(
        `?discounted=true&storeId=${activeStoreA._id}&minPrice=11000&sort=price_asc`,
      ),
    ).toEqual([
      cheap._id.toString(),
      mixed._id.toString(),
      expensive._id.toString(),
    ]);
  });

  it("rejects invalid strict boolean query values", async () => {
    await seedCategories();
    await seedStores();

    const invalidQueries = [
      ["discounted=1", "discounted"],
      ["discounted=TRUE", "discounted"],
      ["discounted=yes", "discounted"],
      ["discounted=", "discounted"],
      ["featured=0", "featured"],
      ["featured=False", "featured"],
      ["featured=null", "featured"],
      ["discounted=true&featured=on", "featured"],
    ];

    for (const [query, field] of invalidQueries) {
      const res = await request(app).get(`/api/v1/products?${query}`);
      expect(res.status, query).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
      expect(res.body.error.message).toBe(
        "The request could not be processed.",
      );
      expect(res.body.error.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ field })]),
      );
      expect(res.body.error.requestId).toBeDefined();
    }
  });

  it("preserves offerSummary.hasDiscount when only an out-of-stock offer is discounted", async () => {
    await seedCategories();
    await seedStores();

    const product = await createProductDoc({ name: "Out of Stock Discount" });
    await createOffer({
      productId: product._id,
      storeId: activeStoreA._id,
      regularPrice: 20000,
      discountedPrice: 14000,
      stockOnHand: 0,
    });
    await createOffer({
      productId: product._id,
      storeId: activeStoreB._id,
      regularPrice: 20000,
      stockOnHand: 5,
    });

    const discountedOnly = await request(app).get(
      "/api/v1/products?discounted=true",
    );
    expect(discountedOnly.status).toBe(200);
    expect(discountedOnly.body.data.items.map((item) => item.id)).toEqual([
      product._id.toString(),
    ]);
    expect(discountedOnly.body.data.items[0].offerSummary).toEqual({
      offerCount: 2,
      inStockOfferCount: 1,
      lowestEffectivePrice: 20000,
      hasDiscount: false,
    });

    expect(await idsFor("?discounted=true&inStock=true")).toEqual([]);

    // Existing behavior unchanged when neither new filter is supplied.
    const unfiltered = await request(app).get("/api/v1/products");
    expect(unfiltered.status).toBe(200);
    expect(unfiltered.body.data.items).toHaveLength(1);
    expect(unfiltered.body.data.items[0].offerSummary).toEqual({
      offerCount: 2,
      inStockOfferCount: 1,
      lowestEffectivePrice: 20000,
      hasDiscount: false,
    });
    expectSafeProducts(unfiltered.body.data.items);
    expectSafePayload(unfiltered.body);
  });

  it("keeps offerless products visible without offer filters and excludes them with either new filter", async () => {
    await seedCategories();
    await seedStores();

    const offerless = await createProductDoc({ name: "Offerless Product" });
    expect(await idsFor("")).toEqual([offerless._id.toString()]);
    expect(await idsFor("?discounted=true")).toEqual([]);
    expect(await idsFor("?discounted=false")).toEqual([]);
    expect(await idsFor("?featured=true")).toEqual([]);
    expect(await idsFor("?featured=false")).toEqual([]);
  });
});
