// server/tests/seed-dev-and-journey.test.js
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import request from "supertest";
import { createApp } from "../src/app.js";
import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import { loadEnv } from "../src/config/env.js";
import { roundPercentHalfUpOneDecimal } from "../src/modules/products/pricing.js";
import { Category } from "../src/models/category.model.js";
import { Product } from "../src/models/product.model.js";
import { Store } from "../src/models/store.model.js";
import { StoreProduct } from "../src/models/store-product.model.js";
import { User } from "../src/models/user.model.js";
import {
  assertSafeSeedEnvironment,
  seedDevelopmentData,
} from "../scripts/seed-dev.js";

const COLLECTIONS = [Category, Product, Store, StoreProduct, User];
const PUBLIC_STORE_KEYS = [
  "id",
  "name",
  "slug",
  "description",
  "logoUrl",
  "bannerUrl",
  "createdAt",
  "updatedAt",
];
const OFFER_STORE_KEYS = ["id", "name", "slug", "logoUrl"];

function buildConfig(uri) {
  return loadEnv({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    MONGODB_URI: uri,
    MONGODB_DB_NAME: "greenbasket_seed_journey_test",
  });
}

describe("Stage 5 closeout — development seed and public marketplace journey", () => {
  let replSet;
  let config;
  let app;
  let seeded;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      binary: { version: "7.0.14" },
    });
    config = buildConfig(replSet.getUri());
    await connectDatabase(config);
    app = createApp({ config });
    seeded = await seedDevelopmentData();
  }, 180_000);

  afterAll(async () => {
    await Promise.all(
      COLLECTIONS.map((model) => model.collection.deleteMany({})),
    );
    await disconnectDatabase();
    await replSet.stop();
  });

  it("refuses to seed production-like environments", () => {
    expect(() =>
      assertSafeSeedEnvironment({
        NODE_ENV: "production",
        MONGODB_DB_NAME: "greenbasket_dev",
      }),
    ).toThrow(/production/i);
    expect(() =>
      assertSafeSeedEnvironment({
        NODE_ENV: "development",
        MONGODB_DB_NAME: "greenbasket",
      }),
    ).toThrow(/production/i);
    expect(() =>
      assertSafeSeedEnvironment({
        NODE_ENV: "development",
        MONGODB_DB_NAME: "greenbasket_prod_copy",
      }),
    ).toThrow(/prod/i);
    expect(() => assertSafeSeedEnvironment(config)).not.toThrow();
  });

  it("seeds deterministic catalogue, stores, and offers idempotently", async () => {
    expect(seeded).toEqual({
      categories: { count: 4, inserted: 4, modified: 0 },
      stores: { count: 3, inserted: 3, modified: 0 },
      products: { count: 9, inserted: 9, modified: 0 },
      offers: { count: 16, inserted: 16, modified: 0 },
    });

    const counts = await Promise.all(
      COLLECTIONS.map((model) => model.countDocuments()),
    );
    expect(counts).toEqual([4, 9, 3, 16, 1]);

    // Re-running updates the same documents instead of creating duplicates.
    const secondRun = await seedDevelopmentData();
    expect(secondRun.categories).toMatchObject({ count: 4, inserted: 0 });
    expect(secondRun.stores).toMatchObject({ count: 3, inserted: 0 });
    expect(secondRun.products).toMatchObject({ count: 9, inserted: 0 });
    expect(secondRun.offers).toMatchObject({ count: 16, inserted: 0 });
    expect(
      await Promise.all(COLLECTIONS.map((model) => model.countDocuments())),
    ).toEqual([4, 9, 3, 16, 1]);

    // Active stores require managerId, but the seeded manager has no password.
    const manager = await User.findOne({
      email: "seed-manager@greenbasket.local",
    }).select("+passwordHash");
    expect(manager.roles).toEqual(["customer", "store_manager"]);
    expect(manager.passwordHash).toBeUndefined();
    const activeStores = await Store.find({ status: "active" });
    expect(activeStores).toHaveLength(3);
    activeStores.forEach((store) => {
      expect(String(store.managerId)).toBe(manager.id);
    });
  });

  it("completes the public journey: homepage, catalogue, details, comparison, and stores", async () => {
    const homeResponse = await request(app).get("/api/v1/home");
    expect(homeResponse.status).toBe(200);
    expect(homeResponse.body.success).toBe(true);
    expect(homeResponse.body.data.heroSlides).toHaveLength(3);
    homeResponse.body.data.heroSlides.forEach((slide) => {
      expect(slide.heading).toBeTruthy();
      expect(slide.description).toBeTruthy();
      expect(slide.imageUrl).toBeNull();
      expect(slide.ctaLabel).toBe("Shop now");
      expect(slide.ctaHref.startsWith("/")).toBe(true);
    });
    expect(homeResponse.body.data.categories).toHaveLength(4);
    expect(homeResponse.body.data.featuredProducts.length).toBeGreaterThan(0);
    expect(homeResponse.body.data.featuredProducts.length).toBeLessThanOrEqual(
      8,
    );
    expect(homeResponse.body.data.specialOffers.length).toBeGreaterThan(0);
    expect(homeResponse.body.data.specialOffers.length).toBeLessThanOrEqual(8);
    expect(homeResponse.body.data.stores.length).toBeGreaterThan(0);
    expect(homeResponse.body.data.stores.length).toBeLessThanOrEqual(6);
    homeResponse.body.data.featuredProducts.forEach((item) => {
      expect(item.offerSummary.inStockOfferCount).toBeGreaterThan(0);
      expect(item.slug).toBeTruthy();
    });
    homeResponse.body.data.specialOffers.forEach((item) => {
      expect(item.offerSummary.hasDiscount).toBe(true);
    });
    homeResponse.body.data.stores.forEach((store) => {
      expect(Object.keys(store).sort()).toEqual([...PUBLIC_STORE_KEYS].sort());
    });

    const badHomeResponse = await request(app).get("/api/v1/home?limit=3");
    expect(badHomeResponse.status).toBe(400);
    expect(badHomeResponse.body.error.code).toBe("VALIDATION_ERROR");

    const oilCategoryResponse = await request(app).get("/api/v1/categories");
    expect(oilCategoryResponse.status).toBe(200);
    const categories = oilCategoryResponse.body.data.items;
    expect(categories).toHaveLength(4);
    expect(homeResponse.body.data.categories).toEqual(categories);
    const cookingOil = categories.find((item) => item.slug === "cooking-oil");
    expect(cookingOil).toBeDefined();

    const featuredResponse = await request(app).get(
      "/api/v1/products?featured=true&limit=8&sort=price_asc",
    );
    expect(featuredResponse.status).toBe(200);
    expect(featuredResponse.body.data.items.length).toBeGreaterThan(0);
    featuredResponse.body.data.items.forEach((item) => {
      expect(
        item.offerSummary.inStockOfferCount > 0 ||
          item.offerSummary.offerCount > 0,
      ).toBe(true);
    });
    expect(homeResponse.body.data.featuredProducts).toEqual(
      featuredResponse.body.data.items,
    );

    const discountedResponse = await request(app).get(
      "/api/v1/products?discounted=true&limit=8&sort=price_asc",
    );
    expect(discountedResponse.status).toBe(200);
    expect(discountedResponse.body.data.items.length).toBeGreaterThan(0);
    const cheapestDiscounted =
      discountedResponse.body.data.items[0].offerSummary.lowestEffectivePrice;
    discountedResponse.body.data.items.forEach((item) => {
      expect(item.offerSummary.hasDiscount).toBe(true);
      expect(item.offerSummary.lowestEffectivePrice).toBeGreaterThanOrEqual(
        cheapestDiscounted,
      );
    });
    expect(homeResponse.body.data.specialOffers).toEqual(
      discountedResponse.body.data.items,
    );

    const storesResponse = await request(app).get(
      "/api/v1/stores?sort=name_asc",
    );
    expect(storesResponse.status).toBe(200);
    const stores = storesResponse.body.data.items;
    expect(homeResponse.body.data.stores).toEqual(stores.slice(0, 6));
    expect(stores.map((store) => store.name)).toEqual([
      "City Fresh Market",
      "Green Valley Grocery",
      "Riverside Mart",
    ]);
    Object.keys(stores[0])
      .sort()
      .forEach((key, index) => {
        expect(key).toBe([...PUBLIC_STORE_KEYS].sort()[index]);
      });

    // Catalogue search + combined offer-level filters + sorting + pagination.
    const catalogueResponse = await request(app).get(
      `/api/v1/products?q=sunflower&categoryId=${cookingOil.id}&discounted=true&inStock=true&brand=FreshDrop&sort=price_asc&page=1&limit=2`,
    );
    expect(catalogueResponse.status).toBe(200);
    expect(catalogueResponse.body.data.items).toHaveLength(2);
    expect(catalogueResponse.body.meta.pagination).toMatchObject({
      page: 1,
      limit: 2,
      totalItems: 2,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    });
    expect(
      catalogueResponse.body.data.items.map(
        (item) => item.offerSummary.lowestEffectivePrice,
      ),
    ).toEqual([16400, 78500]);

    const storeDiscoveryResponse = await request(app).get(
      `/api/v1/products?storeId=${stores[1].id}&limit=50`,
    );
    expect(storeDiscoveryResponse.status).toBe(200);
    expect(storeDiscoveryResponse.body.data.items.length).toBeGreaterThan(0);

    const storeDetailResponse = await request(app).get(
      `/api/v1/stores/${stores[1].id}`,
    );
    expect(storeDetailResponse.status).toBe(200);
    expect(Object.keys(storeDetailResponse.body.data.store).sort()).toEqual(
      [...PUBLIC_STORE_KEYS].sort(),
    );
    expect(storeDetailResponse.body.data.store.name).toBe(
      "Green Valley Grocery",
    );

    const anchor = catalogueResponse.body.data.items[0];
    expect(anchor.brand).toBe("FreshDrop");
    expect(anchor.offerSummary.lowestEffectivePrice).toBe(16400);

    const detailsResponse = await request(app).get(
      `/api/v1/products/${anchor.id}`,
    );
    expect(detailsResponse.status).toBe(200);
    expect(detailsResponse.body.data.product.id).toBe(anchor.id);
    expect(detailsResponse.body.data.offers).toHaveLength(3);
    expect(
      detailsResponse.body.data.product.offerSummary.inStockOfferCount,
    ).toBe(2);

    const offersResponse = await request(app).get(
      `/api/v1/products/${anchor.id}/offers`,
    );
    expect(offersResponse.status).toBe(200);
    expect(offersResponse.body.data.productId).toBe(anchor.id);
    const bestOffer = offersResponse.body.data.offers[0];
    expect(bestOffer.effectivePrice).toBe(16400);
    expect(bestOffer.discountPercent).toBe(8.9);
    expect(bestOffer.priceAdvantagePercent).toBe(11.4);
    expect(bestOffer.isUniqueLowestPrice).toBe(true);
    expect(Object.keys(bestOffer.store).sort()).toEqual(
      [...OFFER_STORE_KEYS].sort(),
    );

    const comparisonResponse = await request(app).get(
      `/api/v1/products/${anchor.id}/compare`,
    );
    expect(comparisonResponse.status).toBe(200);
    expect(comparisonResponse.body.data.anchor.id).toBe(anchor.id);
    expect(comparisonResponse.body.data.products).toHaveLength(1);
    expect(comparisonResponse.body.data.products[0].brand).toBe("Golden Sun");
    const compatible = comparisonResponse.body.data.products[0];
    expect(compatible.offerSummary.lowestEffectivePrice).toBe(18000);
    expect(compatible.id).not.toBe(anchor.id);
    // PRD §9.3: (18000 - 16400) / 18000 * 100 = 8.9% advantage over the
    // next-cheapest compatible product's lowest in-stock effective price.
    expect(
      roundPercentHalfUpOneDecimal(
        compatible.offerSummary.lowestEffectivePrice -
          comparisonResponse.body.data.anchor.offerSummary.lowestEffectivePrice,
        compatible.offerSummary.lowestEffectivePrice,
      ),
    ).toBe(8.9);
  });

  it("handles seed-data edge cases without inventing comparisons or leaking private fields", async () => {
    const allProducts = await request(app).get("/api/v1/products?limit=50");
    expect(allProducts.status).toBe(200);
    expect(allProducts.body.data.items).toHaveLength(8);

    const tomatoes = allProducts.body.data.items.find(
      (item) => item.slug === "green-fields-tomatoes-1kg",
    );
    expect(tomatoes.offerSummary.offerCount).toBe(1);
    const noGroupResponse = await request(app).get(
      `/api/v1/products/${tomatoes.id}/compare`,
    );
    expect(noGroupResponse.status).toBe(404);
    expect(noGroupResponse.body.error.code).toBe("RESOURCE_NOT_FOUND");

    const inactiveOfferResponse = await request(app).get(
      `/api/v1/products/${tomatoes.id}/offers`,
    );
    expect(inactiveOfferResponse.status).toBe(200);
    expect(inactiveOfferResponse.body.data.offers).toHaveLength(1);
    expect(inactiveOfferResponse.body.data.offers[0].store.name).toBe(
      "City Fresh Market",
    );

    const invalidBooleanResponse = await request(app).get(
      "/api/v1/products?discounted=maybe",
    );
    expect(invalidBooleanResponse.status).toBe(400);
    expect(invalidBooleanResponse.body.error.code).toBe("VALIDATION_ERROR");

    const invalidStoreResponse = await request(app).get(
      "/api/v1/stores/not-an-id",
    );
    expect(invalidStoreResponse.status).toBe(400);
    expect(invalidStoreResponse.body.error.code).toBe("VALIDATION_ERROR");

    const storeProducts = await request(app).get("/api/v1/stores");
    storeProducts.body.data.items.forEach((store) => {
      expect(store.address).toBeUndefined();
      expect(store.managerId).toBeUndefined();
      expect(store.status).toBeUndefined();
    });
  });
});
