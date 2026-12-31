// server/tests/store-api.test.js
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import request from "supertest";
import { createApp } from "../src/app.js";
import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import { loadEnv } from "../src/config/env.js";
import { createRouteRateLimiter } from "../src/middleware/rate-limit.js";
import { Store } from "../src/models/store.model.js";
import { User } from "../src/models/user.model.js";
import { presentPublicStore } from "../src/modules/products/product.service.js";

const ALLOWED_STORE_KEYS = [
  "id",
  "name",
  "slug",
  "description",
  "logoUrl",
  "bannerUrl",
  "createdAt",
  "updatedAt",
];

const FORBIDDEN_KEYS = new Set([
  "address",
  "phone",
  "email",
  "managerId",
  "sellerApplicationId",
  "status",
  "_id",
  "__v",
  "logo",
  "banner",
]);

function buildConfig(uri) {
  return loadEnv({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    MONGODB_URI: uri,
    MONGODB_DB_NAME: "greenbasket_store_api_test",
  });
}

function expectSafeStore(store) {
  expect(Object.keys(store).sort()).toEqual([...ALLOWED_STORE_KEYS].sort());
  expect(typeof store.id).toBe("string");
  expect(typeof store.description).toBe("string");
  expect(store.logoUrl === null || typeof store.logoUrl === "string").toBe(
    true,
  );
  expect(store.bannerUrl === null || typeof store.bannerUrl === "string").toBe(
    true,
  );
  expect(store.createdAt).toBe(new Date(store.createdAt).toISOString());
  expect(store.updatedAt).toBe(new Date(store.updatedAt).toISOString());
}

function expectNoPrivateFields(payload) {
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

describe("Stage 5 Slice B1 — Public Store API", () => {
  let replSet;
  let config;
  let app;
  let manager;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      binary: { version: "7.0.14" },
    });
    config = buildConfig(replSet.getUri());
    await connectDatabase(config);
    await Promise.all([Store.init(), User.init()]);
    app = createApp({ config });
  });

  afterEach(async () => {
    await Promise.all([
      Store.collection.deleteMany({}),
      User.collection.deleteMany({}),
    ]);
  });

  afterAll(async () => {
    await disconnectDatabase();
    await replSet.stop();
  });

  async function seedManager() {
    manager = await User.create({
      name: "Store Manager",
      email: `manager-${randomUUID()}@example.com`,
      roles: ["customer", "store_manager"],
      status: "active",
    });
    return manager;
  }

  async function createStore({
    name,
    slug,
    status = "active",
    description,
    logoUrl = null,
    bannerUrl = null,
    createdAt,
  }) {
    if (!manager) {
      await seedManager();
    }

    const doc = await Store.create({
      name,
      slug,
      status,
      description,
      logoUrl,
      bannerUrl,
      managerId: manager._id,
      address: {
        street: "Example Road",
        area: "Example Area",
        city: "Dhaka",
        district: "Dhaka",
        postalCode: "1200",
        country: "Bangladesh",
      },
      phone: "+8801712345678",
      email: "private-store@example.com",
      sellerApplicationId: new mongoose.Types.ObjectId(),
    });

    if (createdAt instanceof Date) {
      await Store.collection.updateOne(
        { _id: doc._id },
        { $set: { createdAt } },
      );
    }

    return doc;
  }

  it("returns active stores only with exact public allowlist and default pagination", async () => {
    const active = await createStore({
      name: "Green Valley Grocery",
      slug: "green-valley-grocery",
      description: "Fresh produce and everyday essentials.",
      logoUrl:
        "https://res.cloudinary.com/example/image/upload/v1710000000/stores/logo.png",
      bannerUrl: null,
    });
    await createStore({
      name: "Pending Store",
      slug: "pending-store",
      status: "pending",
    });
    await createStore({
      name: "Inactive Store",
      slug: "inactive-store",
      status: "inactive",
    });

    const res = await request(app).get("/api/v1/stores");

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.items).toHaveLength(1);
    expectSafeStore(res.body.data.items[0]);
    expect(res.body.data.items[0]).toMatchObject({
      id: active._id.toString(),
      name: "Green Valley Grocery",
      slug: "green-valley-grocery",
      description: "Fresh produce and everyday essentials.",
      logoUrl:
        "https://res.cloudinary.com/example/image/upload/v1710000000/stores/logo.png",
      bannerUrl: null,
    });
    expect(res.body.meta.pagination).toEqual({
      page: 1,
      limit: 20,
      totalItems: 1,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    });
    expect(res.headers["cache-control"]).not.toBe("no-store");
    expectNoPrivateFields(res.body);
  });

  it("defaults description to an empty string and allows null image URLs", async () => {
    await createStore({ name: "Minimal Store", slug: "minimal-store" });

    const res = await request(app).get("/api/v1/stores");

    expect(res.status).toBe(200);
    expectSafeStore(res.body.data.items[0]);
    expect(res.body.data.items[0].description).toBe("");
    expect(res.body.data.items[0].logoUrl).toBeNull();
    expect(res.body.data.items[0].bannerUrl).toBeNull();
  });

  it("returns 200 with empty items and zeroed pagination when no active stores exist", async () => {
    await createStore({
      name: "Inactive Only",
      slug: "inactive-only",
      status: "inactive",
    });

    const res = await request(app).get("/api/v1/stores");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      data: { items: [] },
      meta: {
        pagination: {
          page: 1,
          limit: 20,
          totalItems: 0,
          totalPages: 0,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      },
    });
  });

  it("paginates active stores server-side", async () => {
    for (let index = 1; index <= 5; index += 1) {
      await createStore({
        name: `Store ${index}`,
        slug: `store-${index}`,
      });
    }

    const secondPage = await request(app).get(
      "/api/v1/stores?page=2&limit=2&sort=name_asc",
    );
    expect(secondPage.status).toBe(200);
    expect(secondPage.body.data.items.map((store) => store.name)).toEqual([
      "Store 3",
      "Store 4",
    ]);
    expect(secondPage.body.meta.pagination).toEqual({
      page: 2,
      limit: 2,
      totalItems: 5,
      totalPages: 3,
      hasNextPage: true,
      hasPreviousPage: true,
    });

    const beyondLast = await request(app).get("/api/v1/stores?page=99&limit=2");
    expect(beyondLast.status).toBe(200);
    expect(beyondLast.body.data.items).toEqual([]);
    expect(beyondLast.body.meta.pagination).toMatchObject({
      page: 99,
      totalItems: 5,
      hasNextPage: false,
      hasPreviousPage: true,
    });
  });

  it("supports name_asc, name_desc, and newest with deterministic _id tie-breakers", async () => {
    const older = await createStore({
      name: "Same Name",
      slug: "same-name-a",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    const newerSameTime = await createStore({
      name: "Same Name",
      slug: "same-name-b",
      createdAt: new Date("2026-03-01T00:00:00.000Z"),
    });
    const alphaStore = await createStore({
      name: "Alpha Store",
      slug: "alpha-store",
      createdAt: new Date("2026-03-01T00:00:00.000Z"),
    });

    const asc = await request(app).get("/api/v1/stores");
    expect(asc.body.data.items.map((store) => store.id)).toEqual([
      alphaStore._id.toString(),
      older._id.toString(),
      newerSameTime._id.toString(),
    ]);

    const desc = await request(app).get("/api/v1/stores?sort=name_desc");
    expect(desc.body.data.items.map((store) => store.id)).toEqual([
      newerSameTime._id.toString(),
      older._id.toString(),
      alphaStore._id.toString(),
    ]);

    const byNewest = await request(app).get("/api/v1/stores?sort=newest");
    expect(byNewest.body.data.items.map((store) => store.id)).toEqual([
      alphaStore._id.toString(),
      newerSameTime._id.toString(),
      older._id.toString(),
    ]);
  });

  it("rejects unknown or invalid query parameters with 400 VALIDATION_ERROR", async () => {
    const invalidQueries = [
      "page=0",
      "page=10001",
      "page=abc",
      "page=1.5",
      "limit=0",
      "limit=101",
      "limit=abc",
      "sort=popular",
      "sort=NAME_ASC",
      "order=asc",
      "status=active",
      "foo=bar",
    ];

    for (const query of invalidQueries) {
      const res = await request(app).get(`/api/v1/stores?${query}`);
      expect(res.status, query).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
      expect(res.body.error.message).toBe(
        "The request could not be processed.",
      );
      expect(Array.isArray(res.body.error.details)).toBe(true);
      expect(res.body.error.details.length).toBeGreaterThan(0);
      expect(res.body.error.requestId).toBeDefined();
    }
  });

  it("returns active store detail with exact allowlist for a valid ObjectId", async () => {
    const active = await createStore({
      name: "Green Valley Grocery",
      slug: "green-valley-grocery",
      description: "Fresh produce and everyday essentials.",
      logoUrl: "https://res.cloudinary.com/example/image/upload/logo.png",
      bannerUrl: "https://res.cloudinary.com/example/image/upload/banner.png",
    });

    const res = await request(app).get(`/api/v1/stores/${active._id}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Object.keys(res.body.data)).toEqual(["store"]);
    expectSafeStore(res.body.data.store);
    expect(res.body.data.store).toMatchObject({
      id: active._id.toString(),
      name: "Green Valley Grocery",
      slug: "green-valley-grocery",
      description: "Fresh produce and everyday essentials.",
      logoUrl: "https://res.cloudinary.com/example/image/upload/logo.png",
      bannerUrl: "https://res.cloudinary.com/example/image/upload/banner.png",
    });
    expect(res.headers["cache-control"]).not.toBe("no-store");
    expectNoPrivateFields(res.body);
  });

  it("rejects malformed storeId values with field-level validation details", async () => {
    const invalidIds = [
      "not-an-id",
      "60c72b2f9b1d8b2d88f1000",
      "60c72b2f9b1d8b2d88f100001",
      "60c72b2f9b1d8b2d88f1000z",
    ];

    for (const storeId of invalidIds) {
      const res = await request(app).get(`/api/v1/stores/${storeId}`);
      expect(res.status, storeId).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
      expect(res.body.error.details).toEqual([
        { field: "storeId", message: "Invalid ID format." },
      ]);
    }
  });

  it("returns the same 404 for missing, pending, and inactive stores", async () => {
    const pending = await createStore({
      name: "Pending Store",
      slug: "pending-store",
      status: "pending",
    });
    const inactive = await createStore({
      name: "Inactive Store",
      slug: "inactive-store",
      status: "inactive",
    });

    const responses = await Promise.all([
      request(app).get(`/api/v1/stores/${new mongoose.Types.ObjectId()}`),
      request(app).get(`/api/v1/stores/${pending._id}`),
      request(app).get(`/api/v1/stores/${inactive._id}`),
    ]);

    for (const res of responses) {
      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.error).toMatchObject({
        code: "RESOURCE_NOT_FOUND",
        message: "Store not found.",
      });
      expect(res.body.error.details).toBeUndefined();
      expect(res.body.error.requestId).toBeDefined();
      expectNoPrivateFields(res.body);
    }
  });

  it("enforces the default 120 requests per minute per IP public read rate limit", async () => {
    const limitedApp = createApp({ config });
    let lastStatus;

    for (let index = 0; index < 120; index += 1) {
      const res = await request(limitedApp).get("/api/v1/stores");
      lastStatus = res.status;
      if (lastStatus !== 200) {
        break;
      }
    }
    expect(lastStatus).toBe(200);

    const limited = await request(limitedApp).get("/api/v1/stores");
    expect(limited.status).toBe(429);
    expect(limited.body.success).toBe(false);
    expect(limited.body.error.code).toBe("RATE_LIMITED");
    expect(limited.headers["retry-after"]).toBeDefined();
  });

  it("applies injected public read rate limiters to both endpoints", async () => {
    const active = await createStore({
      name: "Limited Store",
      slug: "limited-store",
    });
    const limitedApp = createApp({
      config,
      storeOptions: {
        rateLimiters: {
          read: createRouteRateLimiter({
            name: "testPublicStoreRead",
            policy: { windowSeconds: 60, max: 1 },
          }),
        },
      },
    });

    const first = await request(limitedApp).get("/api/v1/stores");
    expect(first.status).toBe(200);
    const second = await request(limitedApp).get("/api/v1/stores");
    expect(second.status).toBe(429);
    expect(second.body.error.code).toBe("RATE_LIMITED");

    const detail = await request(limitedApp).get(
      `/api/v1/stores/${active._id}`,
    );
    expect(detail.status).toBe(429);
    expect(detail.body.error.code).toBe("RATE_LIMITED");
  });

  it("keeps the nested store summary in product offers unchanged", () => {
    const doc = {
      _id: new mongoose.Types.ObjectId(),
      name: "Offer Store",
      slug: "offer-store",
      logoUrl: "https://res.cloudinary.com/example/image/upload/logo.png",
      managerId: new mongoose.Types.ObjectId(),
      phone: "+8801712345678",
    };

    expect(Object.keys(presentPublicStore(doc)).sort()).toEqual(
      ["id", "name", "slug", "logoUrl"].sort(),
    );
  });
});
