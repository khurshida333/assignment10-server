import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { loadEnv } from "../src/config/env.js";
import { createErrorHandler } from "../src/middleware/error-handler.js";
import { createPublicHomeRouter } from "../src/modules/home/home.routes.js";
import {
  createHomeService,
  HERO_SLIDES,
} from "../src/modules/home/home.service.js";

const config = loadEnv({ NODE_ENV: "test", LOG_LEVEL: "silent" });

function createTestApp(homeService) {
  const app = express();
  app.use(
    "/api/v1/home",
    createPublicHomeRouter({
      config,
      homeService,
      rateLimiters: { read: (_req, _res, next) => next() },
    }),
  );
  app.use(createErrorHandler({ isProduction: false }));
  return app;
}

describe("public homepage contract", () => {
  it("loads bounded public sections in the documented order and presentation", async () => {
    const categories = { items: [{ id: "category-1" }] };
    const featuredProducts = { items: [{ id: "featured-1" }] };
    const specialOffers = { items: [{ id: "offer-1" }] };
    const stores = { items: [{ id: "store-1" }] };
    const categoryService = {
      listPublicCategories: vi.fn().mockResolvedValue(categories),
    };
    const productService = {
      listPublicProducts: vi
        .fn()
        .mockResolvedValueOnce(featuredProducts)
        .mockResolvedValueOnce(specialOffers),
    };
    const storeService = {
      listPublicStores: vi.fn().mockResolvedValue(stores),
    };

    const result = await createHomeService({
      categoryService,
      productService,
      storeService,
    }).getHomeSections();

    expect(categoryService.listPublicCategories).toHaveBeenCalledWith({
      page: 1,
      limit: 12,
    });
    expect(productService.listPublicProducts).toHaveBeenNthCalledWith(1, {
      page: 1,
      limit: 8,
      featured: true,
      sort: "price_asc",
    });
    expect(productService.listPublicProducts).toHaveBeenNthCalledWith(2, {
      page: 1,
      limit: 8,
      discounted: true,
      sort: "price_asc",
    });
    expect(storeService.listPublicStores).toHaveBeenCalledWith({
      page: 1,
      limit: 6,
      sort: "name_asc",
    });
    expect(result).toEqual({
      heroSlides: HERO_SLIDES,
      categories: categories.items,
      featuredProducts: featuredProducts.items,
      specialOffers: specialOffers.items,
      stores: stores.items,
    });
  });

  it("is publicly readable and rejects unknown query parameters", async () => {
    const data = {
      heroSlides: HERO_SLIDES,
      categories: [],
      featuredProducts: [],
      specialOffers: [],
      stores: [],
    };
    const app = createTestApp({
      getHomeSections: vi.fn().mockResolvedValue(data),
    });

    const response = await request(app).get("/api/v1/home");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, data });

    const invalidResponse = await request(app).get("/api/v1/home?limit=3");
    expect(invalidResponse.status).toBe(400);
    expect(invalidResponse.body.error.code).toBe("VALIDATION_ERROR");
  });
});
