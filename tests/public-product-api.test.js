// server/tests/public-product-api.test.js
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
]);

function buildConfig(uri) {
  return loadEnv({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    MONGODB_URI: uri,
    MONGODB_DB_NAME: "greenbasket_public_product_api_test",
  });
}

function expectSafeOffers(offers) {
  for (const offer of offers) {
    expect(Object.keys(offer).sort()).toEqual([...ALLOWED_OFFER_KEYS].sort());
    expect(Object.keys(offer.store).sort()).toEqual(
      [...ALLOWED_STORE_KEYS].sort(),
    );
  }
}

function expectSafeProduct(product) {
  expect(Object.keys(product).sort()).toEqual([...ALLOWED_PRODUCT_KEYS].sort());
  expect(Object.keys(product.offerSummary).sort()).toEqual(
    [...ALLOWED_SUMMARY_KEYS].sort(),
  );
  expectSafeOffers(product.offers ?? []);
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

describe("Stage 5 Product API — P2 (Public Product API)", () => {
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
      name: "Store Manager",
      email: "manager-public@example.com",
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
      unit: "kg",
      baseQuantity: 1,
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

  it("lists active public products with deterministic pagination and no internal fields", async () => {
    await seedCategories();
    await seedStores();

    const p1 = await createProductDoc({
      name: "Alpha Rice",
      slug: "alpha-rice",
      brand: "HarvestGold",
    });
    const p2 = await createProductDoc({
      name: "Beta Oil",
      slug: "beta-oil",
      brand: "FreshDrop",
    });
    const p3 = await createProductDoc({
      name: "Gamma Lentils",
      slug: "gamma-lentils",
      brand: "FarmBest",
    });
    await createProductDoc({
      name: "Inactive Product",
      slug: "inactive-product",
      isActive: false,
    });

    const first = await request(app).get(
      "/api/v1/products?sort=name_asc&page=1&limit=2",
    );
    expect(first.status).toBe(200);
    expect(first.body.success).toBe(true);
    expect(first.body.data.items.map((item) => item.id)).toEqual([
      p1._id.toString(),
      p2._id.toString(),
    ]);
    expect(first.body.meta.pagination).toEqual({
      page: 1,
      limit: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    });

    const second = await request(app).get(
      "/api/v1/products?sort=name_asc&page=2&limit=2",
    );
    expect(second.status).toBe(200);
    expect(second.body.data.items.map((item) => item.id)).toEqual([
      p3._id.toString(),
    ]);
    expect(second.body.meta.pagination).toEqual({
      page: 2,
      limit: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: false,
      hasPreviousPage: true,
    });

    for (const item of [...first.body.data.items, ...second.body.data.items]) {
      expectSafeProduct(item);
      expect(item.offerSummary).toEqual({
        offerCount: 0,
        inStockOfferCount: 0,
        lowestEffectivePrice: null,
        hasDiscount: false,
      });
    }
    expectNoPrivateFields(first.body);
    expectNoPrivateFields(second.body);
  });

  it("supports MongoDB $text search over name, brand, and description", async () => {
    await seedCategories();
    await seedStores();

    const rice = await createProductDoc({
      name: "Organic Basmati Rice",
      slug: "organic-basmati-rice",
      brand: "HarvestGold",
      description: "Aged long grain aromatic grains",
    });
    const oil = await createProductDoc({
      name: "Sunflower Cooking Oil",
      slug: "sunflower-cooking-oil",
      brand: "FreshDrop",
      description: "Refined sunflower oil bottle",
    });
    const olive = await createProductDoc({
      name: "Extra Virgin Olive Oil",
      slug: "extra-virgin-olive-oil",
      brand: "HarvestGold",
      description: "Cold pressed Mediterranean oil",
    });

    for (const [query, expectedIds] of [
      ["basmati", [rice._id.toString()]],
      ["aromatic", [rice._id.toString()]],
      ["FreshDrop", [oil._id.toString()]],
      ["HarvestGold", [rice._id.toString(), olive._id.toString()]],
      ["zzzznonexistent", []],
    ]) {
      const res = await request(app).get(
        `/api/v1/products?q=${encodeURIComponent(query)}&sort=name_asc`,
      );
      expect(res.status).toBe(200);
      expect(res.body.data.items.map((item) => item.id).sort()).toEqual(
        expectedIds.sort(),
      );
      expectNoPrivateFields(res.body);
    }
  });

  it("filters by category and excludes products with inactive categories", async () => {
    await seedCategories();
    await seedStores();

    const valid = await createProductDoc({
      name: "Active Cat Oil",
      categoryId: activeCategory._id,
    });
    const otherCat = await createProductDoc({
      name: "Other Cat Rice",
      categoryId: otherActiveCategory._id,
    });
    const archivedCatProduct = await createProductDoc({
      name: "Archived Cat Product",
      categoryId: inactiveCategory._id,
    });
    await createOffer({
      productId: archivedCatProduct._id,
      storeId: activeStoreA._id,
      regularPrice: 10000,
    });

    const res = await request(app).get(
      `/api/v1/products?categoryId=${activeCategory._id}`,
    );
    expect(res.status).toBe(200);
    expect(res.body.data.items.map((item) => item.id)).toEqual([
      valid._id.toString(),
    ]);

    const archived = await request(app).get(
      `/api/v1/products?categoryId=${inactiveCategory._id}`,
    );
    expect(archived.status).toBe(200);
    expect(archived.body.data.items).toEqual([]);
    expect(archived.body.meta.pagination.totalItems).toBe(0);

    const all = await request(app).get("/api/v1/products?limit=100");
    expect(all.body.data.items.map((item) => item.id).sort()).toEqual(
      [valid._id.toString(), otherCat._id.toString()].sort(),
    );
  });

  it("filters by brand, store, and excludes inactive or pending stores", async () => {
    await seedCategories();
    await seedStores();

    const p1 = await createProductDoc({
      name: "Brand One",
      brand: "FreshDrop",
    });
    const p2 = await createProductDoc({
      name: "Brand Two",
      brand: "Rupchanda",
    });
    await createOffer({
      productId: p1._id,
      storeId: activeStoreA._id,
      regularPrice: 12000,
    });
    await createOffer({
      productId: p1._id,
      storeId: activeStoreB._id,
      regularPrice: 13000,
    });
    await createOffer({
      productId: p2._id,
      storeId: inactiveStore._id,
      regularPrice: 9000,
    });
    await createOffer({
      productId: p2._id,
      storeId: pendingStore._id,
      regularPrice: 9500,
    });

    const brand = await request(app).get("/api/v1/products?brand=FreshDrop");
    expect(brand.status).toBe(200);
    expect(brand.body.data.items.map((item) => item.id)).toEqual([
      p1._id.toString(),
    ]);

    const storeA = await request(app).get(
      `/api/v1/products?storeId=${activeStoreA._id}`,
    );
    expect(storeA.status).toBe(200);
    expect(storeA.body.data.items.map((item) => item.id)).toEqual([
      p1._id.toString(),
    ]);
    expect(storeA.body.data.items[0].offerSummary).toEqual({
      offerCount: 2,
      inStockOfferCount: 2,
      lowestEffectivePrice: 12000,
      hasDiscount: false,
    });

    for (const store of [inactiveStore, pendingStore]) {
      const res = await request(app).get(
        `/api/v1/products?storeId=${store._id}`,
      );
      expect(res.status).toBe(200);
      expect(res.body.data.items).toEqual([]);
    }

    const unknownStore = await request(app).get(
      `/api/v1/products?storeId=${new mongoose.Types.ObjectId()}`,
    );
    expect(unknownStore.status).toBe(200);
    expect(unknownStore.body.data.items).toEqual([]);
  });

  it("filters using backend-calculated effective prices, not regular prices", async () => {
    await seedCategories();
    await seedStores();

    // Effective 15000, regular 20000
    const discounted = await createProductDoc({ name: "Discounted" });
    await createOffer({
      productId: discounted._id,
      storeId: activeStoreA._id,
      regularPrice: 20000,
      discountedPrice: 15000,
    });

    // Effective 14000, regular 14000
    const regularLow = await createProductDoc({ name: "Regular Low" });
    await createOffer({
      productId: regularLow._id,
      storeId: activeStoreB._id,
      regularPrice: 14000,
    });

    // Effective 9000, regular 10000
    const cheapest = await createProductDoc({ name: "Cheapest" });
    await createOffer({
      productId: cheapest._id,
      storeId: activeStoreA._id,
      regularPrice: 10000,
      discountedPrice: 9000,
    });

    const specs = [
      ["minPrice=15000&maxPrice=15000", [discounted._id.toString()]],
      ["minPrice=16000", []],
      ["maxPrice=14000", [regularLow._id.toString(), cheapest._id.toString()]],
      ["minPrice=10000&maxPrice=14000", [regularLow._id.toString()]],
    ];

    for (const [query, expectedIds] of specs) {
      const res = await request(app).get(
        `/api/v1/products?${query}&sort=name_asc`,
      );
      expect(res.status).toBe(200);
      expect(res.body.data.items.map((item) => item.id).sort()).toEqual(
        expectedIds.sort(),
      );
    }
  });

  it("sorts by lowest effective price among offers matching supplied filters", async () => {
    await seedCategories();
    await seedStores();

    // Store A: effective 20000; Store B: effective 15000 out of stock
    const expensiveAtA = await createProductDoc({ name: "Product X" });
    await createOffer({
      productId: expensiveAtA._id,
      storeId: activeStoreA._id,
      regularPrice: 20000,
    });
    await createOffer({
      productId: expensiveAtA._id,
      storeId: activeStoreB._id,
      regularPrice: 15000,
      stockOnHand: 0,
    });

    // Store A: effective 18000 (regular 25000); Store B: effective 12000 out of stock
    const cheaperAtA = await createProductDoc({ name: "Product Y" });
    await createOffer({
      productId: cheaperAtA._id,
      storeId: activeStoreA._id,
      regularPrice: 25000,
      discountedPrice: 18000,
    });
    await createOffer({
      productId: cheaperAtA._id,
      storeId: activeStoreB._id,
      regularPrice: 12000,
      stockOnHand: 0,
    });

    // Offerless product (must sort last for price sorts)
    const offerless = await createProductDoc({ name: "Product Z" });

    const asc = await request(app).get(
      `/api/v1/products?storeId=${activeStoreA._id}&inStock=true&sort=price_asc`,
    );
    expect(asc.status).toBe(200);
    expect(asc.body.data.items.map((item) => item.id)).toEqual([
      cheaperAtA._id.toString(),
      expensiveAtA._id.toString(),
    ]);

    const desc = await request(app).get(
      `/api/v1/products?storeId=${activeStoreA._id}&inStock=true&sort=price_desc`,
    );
    expect(desc.status).toBe(200);
    expect(desc.body.data.items.map((item) => item.id)).toEqual([
      expensiveAtA._id.toString(),
      cheaperAtA._id.toString(),
    ]);

    // With inStock=false + price range 10000..16000, only Store B out-of-stock
    // offers qualify: Product Y (12000) then Product X (15000).
    const filteredAsc = await request(app).get(
      "/api/v1/products?minPrice=10000&maxPrice=16000&inStock=false&sort=price_asc",
    );
    expect(filteredAsc.status).toBe(200);
    expect(filteredAsc.body.data.items.map((item) => item.id)).toEqual([
      cheaperAtA._id.toString(),
      expensiveAtA._id.toString(),
    ]);

    const unfilteredAsc = await request(app).get(
      "/api/v1/products?sort=price_asc",
    );
    expect(unfilteredAsc.status).toBe(200);
    expect(unfilteredAsc.body.data.items.map((item) => item.id)).toEqual([
      cheaperAtA._id.toString(),
      expensiveAtA._id.toString(),
      offerless._id.toString(),
    ]);
  });

  it("handles inStock=true, inStock=false, and products with both in-stock and out-of-stock offers", async () => {
    await seedCategories();
    await seedStores();

    const mixed = await createProductDoc({ name: "Mixed" });
    await createOffer({
      productId: mixed._id,
      storeId: activeStoreA._id,
      regularPrice: 20000,
      stockOnHand: 5,
    });
    await createOffer({
      productId: mixed._id,
      storeId: activeStoreB._id,
      regularPrice: 15000,
      stockOnHand: 0,
    });

    const onlyOutOfStock = await createProductDoc({ name: "Only Out" });
    await createOffer({
      productId: onlyOutOfStock._id,
      storeId: activeStoreA._id,
      regularPrice: 11000,
      stockOnHand: 3,
      reservedStock: 3,
    });

    const onlyInStock = await createProductDoc({ name: "Only In" });
    await createOffer({
      productId: onlyInStock._id,
      storeId: activeStoreA._id,
      regularPrice: 25000,
      stockOnHand: 2,
    });

    const inStock = await request(app).get(
      "/api/v1/products?inStock=true&sort=name_asc",
    );
    expect(inStock.status).toBe(200);
    expect(inStock.body.data.items.map((item) => item.id)).toEqual([
      mixed._id.toString(),
      onlyInStock._id.toString(),
    ]);
    expect(
      inStock.body.data.items.find((item) => item.id === mixed._id.toString())
        .offerSummary,
    ).toEqual({
      offerCount: 2,
      inStockOfferCount: 1,
      lowestEffectivePrice: 20000,
      hasDiscount: false,
    });

    const outOfStock = await request(app).get(
      "/api/v1/products?inStock=false&sort=name_asc",
    );
    expect(outOfStock.status).toBe(200);
    expect(outOfStock.body.data.items.map((item) => item.id)).toEqual([
      mixed._id.toString(),
      onlyOutOfStock._id.toString(),
    ]);

    const outOfStockAtA = await request(app).get(
      `/api/v1/products?inStock=false&storeId=${activeStoreA._id}&sort=name_asc`,
    );
    expect(outOfStockAtA.status).toBe(200);
    expect(outOfStockAtA.body.data.items.map((item) => item.id)).toEqual([
      onlyOutOfStock._id.toString(),
    ]);
  });

  it("requires all supplied offer filters to match the SAME eligible offer", async () => {
    await seedCategories();
    await seedStores();

    // Prompt example: Store A in-stock ৳200; Store B out-of-stock ৳150.
    const exampleProduct = await createProductDoc({ name: "Example Product" });
    await createOffer({
      productId: exampleProduct._id,
      storeId: activeStoreA._id,
      regularPrice: 20000,
      stockOnHand: 5,
    });
    await createOffer({
      productId: exampleProduct._id,
      storeId: activeStoreB._id,
      regularPrice: 15000,
      stockOnHand: 0,
    });

    const matching = await request(app).get(
      "/api/v1/products?minPrice=10000&maxPrice=18000&inStock=false",
    );
    expect(matching.status).toBe(200);
    expect(matching.body.data.items.map((item) => item.id)).toEqual([
      exampleProduct._id.toString(),
    ]);

    // Cross-offer combination must NOT match:
    // Store B has an in-stock ৳150 offer; Store A has an out-of-stock ৳200 offer.
    const crossOfferProduct = await createProductDoc({
      name: "Cross Offer Product",
    });
    await createOffer({
      productId: crossOfferProduct._id,
      storeId: activeStoreB._id,
      regularPrice: 15000,
      stockOnHand: 5,
    });
    await createOffer({
      productId: crossOfferProduct._id,
      storeId: activeStoreA._id,
      regularPrice: 20000,
      stockOnHand: 0,
    });

    // Control: a single out-of-stock offer at Store A within the price range.
    const trueMatchProduct = await createProductDoc({
      name: "Same Offer Product",
    });
    await createOffer({
      productId: trueMatchProduct._id,
      storeId: activeStoreA._id,
      regularPrice: 15000,
      stockOnHand: 0,
    });

    const crossStore = await request(app).get(
      `/api/v1/products?storeId=${activeStoreA._id}&minPrice=10000&maxPrice=18000&inStock=false`,
    );
    expect(crossStore.status).toBe(200);
    expect(crossStore.body.data.items.map((item) => item.id)).toEqual([
      trueMatchProduct._id.toString(),
    ]);

    const crossPrice = await request(app).get(
      "/api/v1/products?minPrice=18000&maxPrice=21000&inStock=false",
    );
    expect(crossPrice.status).toBe(200);
    expect(crossPrice.body.data.items.map((item) => item.id)).toEqual([
      crossOfferProduct._id.toString(),
    ]);

    const sameStorePositive = await request(app).get(
      `/api/v1/products?storeId=${activeStoreB._id}&minPrice=10000&maxPrice=18000&inStock=true`,
    );
    expect(sameStorePositive.status).toBe(200);
    expect(sameStorePositive.body.data.items.map((item) => item.id)).toEqual([
      crossOfferProduct._id.toString(),
    ]);
  });

  it("keeps offerless products visible without offer filters and excludes them with offer filters", async () => {
    await seedCategories();
    await seedStores();

    const offerless = await createProductDoc({ name: "Offerless Product" });
    const offered = await createProductDoc({ name: "Offered Product" });
    await createOffer({
      productId: offered._id,
      storeId: activeStoreA._id,
      regularPrice: 10000,
    });

    const all = await request(app).get("/api/v1/products");
    expect(all.status).toBe(200);
    expect(all.body.data.items.map((item) => item.id).sort()).toEqual(
      [offerless._id.toString(), offered._id.toString()].sort(),
    );
    const summary = all.body.data.items.find(
      (item) => item.id === offerless._id.toString(),
    ).offerSummary;
    expect(summary).toEqual({
      offerCount: 0,
      inStockOfferCount: 0,
      lowestEffectivePrice: null,
      hasDiscount: false,
    });

    for (const query of [
      `storeId=${activeStoreA._id}`,
      "minPrice=0",
      "maxPrice=999999",
      "inStock=true",
    ]) {
      const res = await request(app).get(`/api/v1/products?${query}`);
      expect(res.status).toBe(200);
      expect(res.body.data.items.map((item) => item.id)).toEqual([
        offered._id.toString(),
      ]);
    }

    const noOutOfStock = await request(app).get(
      "/api/v1/products?inStock=false",
    );
    expect(noOutOfStock.status).toBe(200);
    expect(noOutOfStock.body.data.items).toEqual([]);

    const detail = await request(app).get(`/api/v1/products/${offerless._id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.product.offerSummary).toEqual(summary);
    expect(detail.body.data.offers).toEqual([]);

    const offersRes = await request(app).get(
      `/api/v1/products/${offerless._id}/offers`,
    );
    expect(offersRes.status).toBe(200);
    expect(offersRes.body.data).toEqual({
      productId: offerless._id.toString(),
      offers: [],
    });
  });

  it("excludes inactive products, inactive StoreProducts, inactive stores, and inactive categories", async () => {
    await seedCategories();
    await seedStores();

    const inactiveProduct = await createProductDoc({
      name: "Inactive Product",
      isActive: false,
    });
    await createOffer({
      productId: inactiveProduct._id,
      storeId: activeStoreA._id,
      regularPrice: 10000,
    });

    const offerMix = await createProductDoc({ name: "Offer Eligibility Mix" });
    await createOffer({
      productId: offerMix._id,
      storeId: activeStoreA._id,
      regularPrice: 20000,
      discountedPrice: 18000,
      sku: "SECRET-SKU-1",
      stockOnHand: 5,
      reservedStock: 1,
      isFeatured: true,
    });
    await createOffer({
      productId: offerMix._id,
      storeId: activeStoreB._id,
      regularPrice: 12000,
      status: "inactive",
    });
    await createOffer({
      productId: offerMix._id,
      storeId: inactiveStore._id,
      regularPrice: 9000,
    });
    await createOffer({
      productId: offerMix._id,
      storeId: pendingStore._id,
      regularPrice: 8000,
    });

    const archivedCatProduct = await createProductDoc({
      name: "Archived Category Product",
      categoryId: inactiveCategory._id,
    });
    await createOffer({
      productId: archivedCatProduct._id,
      storeId: activeStoreA._id,
      regularPrice: 7000,
    });

    const list = await request(app).get("/api/v1/products");
    expect(list.status).toBe(200);
    expect(list.body.data.items.map((item) => item.id)).toEqual([
      offerMix._id.toString(),
    ]);
    expect(list.body.data.items[0].offerSummary).toEqual({
      offerCount: 1,
      inStockOfferCount: 1,
      lowestEffectivePrice: 18000,
      hasDiscount: true,
    });

    const detail = await request(app).get(`/api/v1/products/${offerMix._id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.offers).toHaveLength(1);
    expect(detail.body.data.offers[0].store.id).toBe(
      activeStoreA._id.toString(),
    );

    for (const unavailable of [
      inactiveProduct,
      archivedCatProduct,
      { _id: new mongoose.Types.ObjectId() },
    ]) {
      const detailRes = await request(app).get(
        `/api/v1/products/${unavailable._id}`,
      );
      expect(detailRes.status).toBe(404);
      expect(detailRes.body.success).toBe(false);
      expect(detailRes.body.error.code).toBe("RESOURCE_NOT_FOUND");

      const offersRes = await request(app).get(
        `/api/v1/products/${unavailable._id}/offers`,
      );
      expect(offersRes.status).toBe(404);
      expect(offersRes.body.error.code).toBe("RESOURCE_NOT_FOUND");
    }
  });

  it("returns safe public product detail and public offers using pricing and comparison utilities", async () => {
    await seedCategories();
    await seedStores();

    const product = await createProductDoc({
      name: "Sunflower Oil 1L",
      slug: "sunflower-oil-1l",
      brand: "FreshDrop",
      description: "Refined sunflower oil",
      attributes: { variant: "refined" },
    });
    const offerA = await createOffer({
      productId: product._id,
      storeId: activeStoreA._id,
      regularPrice: 20000,
      discountedPrice: 16400,
      sku: "SECRET-A",
      stockOnHand: 10,
      reservedStock: 2,
      isFeatured: true,
    });
    const offerB = await createOffer({
      productId: product._id,
      storeId: activeStoreB._id,
      regularPrice: 18000,
      sku: "SECRET-B",
      stockOnHand: 8,
      reservedStock: 0,
    });
    await createOffer({
      productId: product._id,
      storeId: inactiveStore._id,
      regularPrice: 10000,
    });

    const detail = await request(app).get(`/api/v1/products/${product._id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.success).toBe(true);
    expect(detail.body.data.product.id).toBe(product._id.toString());
    expect(detail.body.data.product.slug).toBe("sunflower-oil-1l");
    expect(detail.body.data.product.offerSummary).toEqual({
      offerCount: 2,
      inStockOfferCount: 2,
      lowestEffectivePrice: 16400,
      hasDiscount: true,
    });
    expectSafeProduct(detail.body.data.product);
    expectSafeOffers(detail.body.data.offers);
    expectNoPrivateFields(detail.body);

    const offersRes = await request(app).get(
      `/api/v1/products/${product._id}/offers`,
    );
    expect(offersRes.status).toBe(200);
    expect(offersRes.body.data.productId).toBe(product._id.toString());
    expect(offersRes.body.data.offers).toEqual(detail.body.data.offers);
    expectNoPrivateFields(offersRes.body);

    const [first, second] = offersRes.body.data.offers;
    expect(first.id).toBe(offerA._id.toString());
    expect(second.id).toBe(offerB._id.toString());
    expect(first.store).toEqual({
      id: activeStoreA._id.toString(),
      name: "Aqua Mart",
      slug: "aqua-mart",
      logoUrl: "https://cdn.example.com/aqua.png",
    });
    expect(first.regularPrice).toBe(20000);
    expect(first.discountedPrice).toBe(16400);
    expect(first.effectivePrice).toBe(calculateEffectivePrice(20000, 16400));
    expect(first.discountPercent).toBe(calculateDiscountPercent(20000, 16400));
    expect(first.inStock).toBe(true);
    expect(first.isFeatured).toBe(true);
    expect(first).toMatchObject({
      isLowestPrice: true,
      isUniqueLowestPrice: true,
      nextCheapestPrice: 18000,
      priceDifferenceAmount: 1600,
      priceAdvantagePercent: 8.9,
    });
    expect(second).toMatchObject({
      effectivePrice: 18000,
      discountedPrice: null,
      discountPercent: 0,
      inStock: true,
      isFeatured: false,
      isLowestPrice: false,
      isUniqueLowestPrice: false,
      nextCheapestPrice: 16400,
      priceDifferenceAmount: -1600,
      priceAdvantagePercent: -9.8,
    });
  });

  it("rejects invalid IDs and strict query validation with existing error conventions", async () => {
    await seedCategories();
    await seedStores();

    const invalidQueries = [
      "unknownField=1",
      "page=0",
      "limit=101",
      "sort=bogus",
      "inStock=maybe",
      "minPrice=-1",
      "minPrice=1.5",
      "minPrice=abc",
      "minPrice=20000&maxPrice=10000",
      "categoryId=not-an-object-id",
      "storeId=not-an-object-id",
      "q=" + "a".repeat(101),
    ];

    for (const query of invalidQueries) {
      const res = await request(app).get(`/api/v1/products?${query}`);
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
      expect(res.body.error.requestId).toBeDefined();
    }

    for (const path of [
      "/api/v1/products/not-an-object-id",
      "/api/v1/products/not-an-object-id/offers",
    ]) {
      const res = await request(app).get(path);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
    }
  });

  it("enforces the default 120 requests per minute per IP public read rate limit", async () => {
    const limitedApp = createApp({ config });
    let lastStatus;
    let limited;

    for (let index = 0; index < 120; index += 1) {
      const res = await request(limitedApp).get("/api/v1/products");
      lastStatus = res.status;
      if (lastStatus !== 200) {
        break;
      }
    }
    expect(lastStatus).toBe(200);

    limited = await request(limitedApp).get("/api/v1/products");
    expect(limited.status).toBe(429);
    expect(limited.body.success).toBe(false);
    expect(limited.body.error.code).toBe("RATE_LIMITED");
    expect(limited.headers["retry-after"]).toBeDefined();
  });

  it("supports injected public read rate limiters without auth or CSRF", async () => {
    const limitedApp = createApp({
      config,
      productOptions: {
        rateLimiters: {
          read: createRouteRateLimiter({
            name: "testPublicProductRead",
            policy: { windowSeconds: 60, max: 1 },
          }),
        },
      },
    });

    const first = await request(limitedApp).get("/api/v1/products");
    expect(first.status).toBe(200);
    expect(first.headers["cache-control"]).not.toBe("no-store");

    const second = await request(limitedApp).get("/api/v1/products");
    expect(second.status).toBe(429);
    expect(second.body.error.code).toBe("RATE_LIMITED");
  });
});
