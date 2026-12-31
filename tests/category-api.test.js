// server/tests/category-api.test.js
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import {
  describe,
  expect,
  it,
  beforeAll,
  afterEach,
  afterAll,
  vi,
} from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import request from "supertest";
import { createApp } from "../src/app.js";
import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import { loadEnv } from "../src/config/env.js";
import { createRouteRateLimiter } from "../src/middleware/rate-limit.js";
import { AuditLog } from "../src/models/audit-log.model.js";
import { AuthSession } from "../src/models/auth-session.model.js";
import { Category } from "../src/models/category.model.js";
import { Product } from "../src/models/product.model.js";
import { User } from "../src/models/user.model.js";
import { createCategoryService } from "../src/modules/categories/category.service.js";
import { createAccessTokenService } from "../src/services/access-token.service.js";
import { createCsrfService } from "../src/services/csrf.service.js";
import { ACCESS_COOKIE_NAME } from "../src/shared/cookies.js";
import {
  generateRefreshToken,
  generateTokenFamilyId,
  hashRefreshToken,
} from "../src/shared/refresh-token.js";

const CLOUD_NAME = "test-cloud";
const FIXED_NOW = new Date("2026-12-30T11:00:00.000Z");

function buildConfig(uri, overrides = {}) {
  return loadEnv({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    MONGODB_URI: uri,
    MONGODB_DB_NAME: "greenbasket_category_api_test",
    CLOUDINARY_CLOUD_NAME: CLOUD_NAME,
    CLOUDINARY_API_KEY: "1234567890",
    CLOUDINARY_API_SECRET: "test-cloudinary-api-secret-xyz-987",
    ...overrides,
  });
}

function validCategoryImageUrl(userId) {
  return `https://res.cloudinary.com/${CLOUD_NAME}/image/upload/f_auto,q_auto/v12345/greenbasket/uploads/${userId}/category_image/${randomUUID()}.webp`;
}

async function createActorSession({
  roles,
  email,
  accessTokenService,
  csrfService,
  now = () => new Date(),
}) {
  const user = await User.create({
    name: `User ${email}`,
    email,
    roles,
    status: "active",
  });
  const tokenFamilyId = generateTokenFamilyId();
  const issuedAt = now();
  const expiresAt = new Date(issuedAt.getTime() + 7 * 24 * 60 * 60 * 1000);
  await AuthSession.create({
    userId: user._id,
    tokenFamilyId,
    refreshTokenHash: hashRefreshToken(generateRefreshToken()),
    expiresAt,
  });
  const { token: accessToken } = await accessTokenService.signAccessToken({
    userId: user._id.toString(),
    tokenFamilyId,
    issuedAt,
  });
  const csrfToken = csrfService.generateToken(tokenFamilyId, {
    expiresAt,
    issuedAt,
  });
  const refreshCsrfToken = csrfService.generateRefreshToken(tokenFamilyId, {
    expiresAt,
    issuedAt,
  });

  return {
    userId: user._id.toString(),
    cookieHeader: `${ACCESS_COOKIE_NAME}=${accessToken}`,
    csrfToken,
    refreshCsrfToken,
  };
}

describe("Stage 5 Category API", () => {
  let replSet;
  let config;
  let app;
  let adminSession;
  let otherAdminSession;
  let customerSession;
  let managerSession;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      binary: { version: "7.0.14" },
    });
    config = buildConfig(replSet.getUri());
    await connectDatabase(config);
    await Promise.all([
      User.init(),
      AuthSession.init(),
      Category.init(),
      Product.init(),
      AuditLog.init(),
    ]);

    const now = () => new Date();
    const accessTokenService = createAccessTokenService({ config, now });
    const csrfService = createCsrfService({ config, now });

    adminSession = await createActorSession({
      roles: ["admin"],
      email: "admin-cat@example.com",
      accessTokenService,
      csrfService,
      now,
    });
    otherAdminSession = await createActorSession({
      roles: ["admin"],
      email: "admin2-cat@example.com",
      accessTokenService,
      csrfService,
      now,
    });
    customerSession = await createActorSession({
      roles: ["customer"],
      email: "customer-cat@example.com",
      accessTokenService,
      csrfService,
      now,
    });
    managerSession = await createActorSession({
      roles: ["customer", "store_manager"],
      email: "manager-cat@example.com",
      accessTokenService,
      csrfService,
      now,
    });
    app = createApp({
      config,
      adminCategoryOptions: {
        now,
        accessTokenService,
        csrfService,
      },
    });
  });

  afterEach(async () => {
    await Promise.all([
      Category.collection.deleteMany({}),
      Product.collection.deleteMany({}),
      AuditLog.collection.deleteMany({}),
    ]);
  });

  afterAll(async () => {
    await disconnectDatabase();
    await replSet.stop();
  });

  it("lists only active public categories in deterministic { sortOrder: 1, _id: 1 } order with pagination and parentId filtering", async () => {
    const c1 = await Category.create({
      name: "Second",
      slug: "second",
      sortOrder: 2,
      isActive: true,
    });
    const c2 = await Category.create({
      name: "First A",
      slug: "first-a",
      sortOrder: 1,
      isActive: true,
    });
    const c3 = await Category.create({
      name: "First B",
      slug: "first-b",
      sortOrder: 1,
      isActive: true,
    });
    const inactive = await Category.create({
      name: "Hidden",
      slug: "hidden",
      sortOrder: 0,
      isActive: false,
    });
    const child = await Category.create({
      name: "Leaf",
      slug: "leaf",
      parentId: c2._id,
      sortOrder: 0,
      isActive: true,
    });

    const page1 = await request(app).get("/api/v1/categories?page=1&limit=2");
    expect(page1.status).toBe(200);
    expect(page1.body.success).toBe(true);
    expect(page1.body.meta.pagination).toEqual({
      page: 1,
      limit: 2,
      totalItems: 4,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    });
    expect(page1.body.data.items.map((item) => item.id)).toEqual([
      child._id.toString(),
      c2._id.toString(),
    ]);

    const rootsOnly = await request(app).get(
      "/api/v1/categories?parentId=null",
    );
    expect(rootsOnly.status).toBe(200);
    expect(rootsOnly.body.data.items.map((item) => item.id)).toEqual([
      c2._id.toString(),
      c3._id.toString(),
      c1._id.toString(),
    ]);

    const byParent = await request(app).get(
      `/api/v1/categories?parentId=${c2._id}`,
    );
    expect(byParent.status).toBe(200);
    expect(byParent.body.data.items.map((item) => item.id)).toEqual([
      child._id.toString(),
    ]);

    // Public detail: active 200, inactive 404, missing 404, invalid 400
    expect(
      (await request(app).get(`/api/v1/categories/${c2._id}`)).status,
    ).toBe(200);
    expect(
      (await request(app).get(`/api/v1/categories/${inactive._id}`)).status,
    ).toBe(404);
    expect(
      (
        await request(app).get(
          `/api/v1/categories/${new mongoose.Types.ObjectId()}`,
        )
      ).status,
    ).toBe(404);
    expect(
      (await request(app).get("/api/v1/categories/not-an-id")).status,
    ).toBe(400);
  });

  it("supports admin list (with isActive filter) and admin detail for active and inactive categories", async () => {
    const active = await Category.create({
      name: "Active Cat",
      slug: "active-cat",
      sortOrder: 1,
      isActive: true,
    });
    const inactive = await Category.create({
      name: "Inactive Cat",
      slug: "inactive-cat",
      sortOrder: 0,
      isActive: false,
    });

    const allRes = await request(app)
      .get("/api/v1/admin/categories?page=1&limit=10")
      .set("Cookie", adminSession.cookieHeader);
    expect(allRes.status).toBe(200);
    expect(allRes.headers["cache-control"]).toBe("no-store");
    expect(allRes.body.data.items.map((item) => item.id)).toEqual([
      inactive._id.toString(),
      active._id.toString(),
    ]);

    const inactiveOnly = await request(app)
      .get("/api/v1/admin/categories?isActive=false")
      .set("Cookie", adminSession.cookieHeader);
    expect(inactiveOnly.status).toBe(200);
    expect(inactiveOnly.body.data.items.map((item) => item.id)).toEqual([
      inactive._id.toString(),
    ]);

    const activeOnly = await request(app)
      .get("/api/v1/admin/categories?isActive=true")
      .set("Cookie", adminSession.cookieHeader);
    expect(activeOnly.status).toBe(200);
    expect(activeOnly.body.data.items.map((item) => item.id)).toEqual([
      active._id.toString(),
    ]);

    const detailRes = await request(app)
      .get(`/api/v1/admin/categories/${inactive._id}`)
      .set("Cookie", adminSession.cookieHeader);
    expect(detailRes.status).toBe(200);
    expect(detailRes.headers["cache-control"]).toBe("no-store");
    expect(detailRes.body.data.category.id).toBe(inactive._id.toString());
    expect(detailRes.body.data.category.isActive).toBe(false);
  });

  it("creates categories with slugify, duplicate-slug 409, strict validation, and audit logging", async () => {
    const imageUrl = validCategoryImageUrl(adminSession.userId);
    const created = await request(app)
      .post("/api/v1/admin/categories")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        name: "Fresh Fruits & Berries",
        description: "Seasonal fruits",
        image: imageUrl,
        sortOrder: 3,
      });

    expect(created.status).toBe(201);
    expect(created.headers["cache-control"]).toBe("no-store");
    expect(created.body.data.category).toMatchObject({
      name: "Fresh Fruits & Berries",
      slug: "fresh-fruits-berries",
      description: "Seasonal fruits",
      image: imageUrl,
      parentId: null,
      isActive: true,
      sortOrder: 3,
    });
    expect(created.body.data.category).not.toHaveProperty("_id");
    expect(created.body.data.category).not.toHaveProperty("__v");

    const audit = await AuditLog.findOne({
      targetId: created.body.data.category.id,
    }).lean();
    expect(audit).toMatchObject({
      actorType: "user",
      action: "category.created",
      targetType: "category",
    });
    expect(audit.metadata).toMatchObject({ newStatus: "active" });

    // Duplicate slug -> 409
    const dup = await request(app)
      .post("/api/v1/admin/categories")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        name: "Another Name",
        slug: "fresh-fruits-berries",
      });
    expect(dup.status).toBe(409);

    // Invalid inputs
    const invalidBodies = [
      { name: "!!!" }, // cannot slugify to valid slug
      { name: "Bad Order", sortOrder: "5" }, // no string coercion
      { name: "Bad Order Float", sortOrder: 1.5 },
      { name: "Spoof Active", isActive: false }, // not allowed on create
      { name: "Unknown Field", extra: true },
      { name: "Bad Slug Length", slug: "a".repeat(121) },
    ];
    for (const body of invalidBodies) {
      const res = await request(app)
        .post("/api/v1/admin/categories")
        .set("Cookie", adminSession.cookieHeader)
        .set("X-CSRF-Token", adminSession.csrfToken)
        .send(body);
      expect(res.status).toBe(400);
    }

    // Wrong purpose or untrusted image URL -> 422
    const badImageRes = await request(app)
      .post("/api/v1/admin/categories")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        name: "Bad Image",
        image: imageUrl.replace("category_image", "product_image"),
      });
    expect(badImageRes.status).toBe(422);
  });

  it("rejects non-null category images when Cloudinary is disabled", async () => {
    const disabledConfig = buildConfig(replSet.getUri(), {
      CLOUDINARY_CLOUD_NAME: "",
      CLOUDINARY_API_KEY: "",
      CLOUDINARY_API_SECRET: "",
    });
    const now = () => FIXED_NOW;
    const disabledApp = createApp({
      config: disabledConfig,
      adminCategoryOptions: { now },
    });

    const rejected = await request(disabledApp)
      .post("/api/v1/admin/categories")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        name: "No Cloud Image",
        image: validCategoryImageUrl(adminSession.userId),
      });
    expect(rejected.status).toBe(422);

    const allowedNull = await request(disabledApp)
      .post("/api/v1/admin/categories")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        name: "Null Image OK",
        image: null,
      });
    expect(allowedNull.status).toBe(201);
    expect(allowedNull.body.data.category.image).toBeNull();
  });

  it("enforces parent validity, cycle prevention, and maximum 5-level nesting depth including subtree moves", async () => {
    const create = (name, parentId = null) =>
      request(app)
        .post("/api/v1/admin/categories")
        .set("Cookie", adminSession.cookieHeader)
        .set("X-CSRF-Token", adminSession.csrfToken)
        .send({ name, parentId });

    const l1 = await create("Level 1");
    const l2 = await create("Level 2", l1.body.data.category.id);
    const l3 = await create("Level 3", l2.body.data.category.id);
    const l4 = await create("Level 4", l3.body.data.category.id);
    const l5 = await create("Level 5", l4.body.data.category.id);
    expect(l5.status).toBe(201);

    // Level 6 rejected
    const l6 = await create("Level 6", l5.body.data.category.id);
    expect(l6.status).toBe(422);

    // Self-parent rejected
    const selfParent = await request(app)
      .patch(`/api/v1/admin/categories/${l1.body.data.category.id}`)
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({ parentId: l1.body.data.category.id });
    expect(selfParent.status).toBe(422);

    // Multi-node cycle rejected (l1 -> l3)
    const cycle = await request(app)
      .patch(`/api/v1/admin/categories/${l1.body.data.category.id}`)
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({ parentId: l3.body.data.category.id });
    expect(cycle.status).toBe(422);

    // Subtree depth violation: move branch (branchA -> branchB -> branchC, height 2) under l4 (depth 4 -> total 7)
    const branchA = await create("Branch A");
    const branchB = await create("Branch B", branchA.body.data.category.id);
    await create("Branch C", branchB.body.data.category.id);

    const subtreeTooDeep = await request(app)
      .patch(`/api/v1/admin/categories/${branchA.body.data.category.id}`)
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({ parentId: l4.body.data.category.id });
    expect(subtreeTooDeep.status).toBe(422);

    // Moving branchA under l2 (depth 2 -> 3,4,5) succeeds and preserves slug when name changes
    const moved = await request(app)
      .patch(`/api/v1/admin/categories/${branchA.body.data.category.id}`)
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({ name: "Branch A Renamed", parentId: l2.body.data.category.id });
    expect(moved.status).toBe(200);
    expect(moved.body.data.category.slug).toBe("branch-a");

    // Empty PATCH rejected
    const emptyPatch = await request(app)
      .patch(`/api/v1/admin/categories/${l1.body.data.category.id}`)
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({});
    expect(emptyPatch.status).toBe(400);

    // Missing parent rejected
    const missingParent = await create(
      "Orphan",
      new mongoose.Types.ObjectId().toString(),
    );
    expect(missingParent.status).toBe(422);
  });

  it("enforces deactivation protection, idempotent DELETE, and active-parent reactivation rules", async () => {
    const parent = await Category.create({
      name: "Produce",
      slug: "produce",
      isActive: true,
    });
    const child = await Category.create({
      name: "Leafy Greens",
      slug: "leafy-greens",
      parentId: parent._id,
      isActive: true,
    });
    const product = await Product.create({
      name: "Spinach",
      slug: "spinach",
      brand: "Farm",
      categoryId: child._id,
      unit: "kg",
      baseQuantity: 1,
      isActive: true,
    });

    // Cannot deactivate parent with active child (DELETE & PATCH)
    expect(
      (
        await request(app)
          .delete(`/api/v1/admin/categories/${parent._id}`)
          .set("Cookie", adminSession.cookieHeader)
          .set("X-CSRF-Token", adminSession.csrfToken)
      ).status,
    ).toBe(409);
    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/categories/${parent._id}`)
          .set("Cookie", adminSession.cookieHeader)
          .set("X-CSRF-Token", adminSession.csrfToken)
          .send({ isActive: false })
      ).status,
    ).toBe(409);

    // Cannot deactivate child with active product
    expect(
      (
        await request(app)
          .delete(`/api/v1/admin/categories/${child._id}`)
          .set("Cookie", adminSession.cookieHeader)
          .set("X-CSRF-Token", adminSession.csrfToken)
      ).status,
    ).toBe(409);

    // Deactivate product -> child can be deactivated -> parent can be deactivated
    await Product.updateOne(
      { _id: product._id },
      { $set: { isActive: false } },
    );

    const deactChild = await request(app)
      .delete(`/api/v1/admin/categories/${child._id}`)
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken);
    expect(deactChild.status).toBe(200);
    expect(deactChild.body.data.category.isActive).toBe(false);

    // Repeated DELETE is idempotent 200 and does not add duplicate audit log
    const auditCountBefore = await AuditLog.countDocuments({
      targetId: child._id,
      action: "category.deactivated",
    });
    const repeatDeact = await request(app)
      .delete(`/api/v1/admin/categories/${child._id}`)
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken);
    expect(repeatDeact.status).toBe(200);
    expect(
      await AuditLog.countDocuments({
        targetId: child._id,
        action: "category.deactivated",
      }),
    ).toBe(auditCountBefore);

    // Deactivate parent
    const deactParent = await request(app)
      .patch(`/api/v1/admin/categories/${parent._id}`)
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({ isActive: false });
    expect(deactParent.status).toBe(200);
    expect(deactParent.body.data.category.isActive).toBe(false);

    // Cannot reactivate child while parent is inactive
    const badReactivate = await request(app)
      .patch(`/api/v1/admin/categories/${child._id}`)
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({ isActive: true });
    expect(badReactivate.status).toBe(422);

    // Reactivate parent then child succeeds and records category.activated audit logs
    const reactParent = await request(app)
      .patch(`/api/v1/admin/categories/${parent._id}`)
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({ isActive: true });
    expect(reactParent.status).toBe(200);

    const reactChild = await request(app)
      .patch(`/api/v1/admin/categories/${child._id}`)
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({ isActive: true });
    expect(reactChild.status).toBe(200);

    const actions = (
      await AuditLog.find({ targetId: child._id }).sort({ createdAt: 1 }).lean()
    ).map((entry) => entry.action);
    expect(actions).toEqual(["category.deactivated", "category.activated"]);
  });

  it("enforces auth, CSRF, Admin-only access, rate limits, and no-store headers", async () => {
    const targetId = new mongoose.Types.ObjectId().toString();

    // Admin reads require auth + admin role
    expect((await request(app).get("/api/v1/admin/categories")).status).toBe(
      401,
    );
    expect(
      (
        await request(app)
          .get("/api/v1/admin/categories")
          .set("Cookie", customerSession.cookieHeader)
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .get(`/api/v1/admin/categories/${targetId}`)
          .set("Cookie", managerSession.cookieHeader)
      ).status,
    ).toBe(403);

    // Admin mutations require auth + ordinary same-family CSRF + admin role
    const mutationSpecs = [
      ["post", "/api/v1/admin/categories", { name: "Sec Test" }],
      ["patch", `/api/v1/admin/categories/${targetId}`, { name: "Sec Test" }],
      ["delete", `/api/v1/admin/categories/${targetId}`, undefined],
    ];

    for (const [method, path, body] of mutationSpecs) {
      const sendAs = (cookie, csrf) => {
        const req = request(app)[method](path);
        if (cookie) req.set("Cookie", cookie);
        if (csrf) req.set("X-CSRF-Token", csrf);
        return req.send(body);
      };

      expect((await sendAs()).status).toBe(401);
      expect((await sendAs(adminSession.cookieHeader)).status).toBe(403);
      expect(
        (await sendAs(adminSession.cookieHeader, otherAdminSession.csrfToken))
          .status,
      ).toBe(403);
      expect(
        (await sendAs(adminSession.cookieHeader, adminSession.refreshCsrfToken))
          .status,
      ).toBe(403);
      expect(
        (await sendAs(customerSession.cookieHeader, customerSession.csrfToken))
          .status,
      ).toBe(403);
      expect(
        (await sendAs(managerSession.cookieHeader, managerSession.csrfToken))
          .status,
      ).toBe(403);
    }

    // Rate limiting returns 429 + Retry-After + no-store
    const limitedApp = createApp({
      config,
      adminCategoryOptions: {
        now: () => FIXED_NOW,
        rateLimiters: {
          read: createRouteRateLimiter({
            name: "testAdminCatRead",
            policy: { windowSeconds: 60, max: 1 },
          }),
          mutation: createRouteRateLimiter({
            name: "testAdminCatMutation",
            policy: { windowSeconds: 60, max: 1 },
          }),
        },
      },
    });

    const first = await request(limitedApp)
      .get("/api/v1/admin/categories")
      .set("Cookie", adminSession.cookieHeader);
    expect(first.status).toBe(200);

    const second = await request(limitedApp)
      .get("/api/v1/admin/categories")
      .set("Cookie", adminSession.cookieHeader);
    expect(second.status).toBe(429);
    expect(second.body.error.code).toBe("RATE_LIMITED");
    expect(second.headers["retry-after"]).toBeDefined();
    expect(second.headers["cache-control"]).toBe("no-store");
  });

  it("rolls back category writes when audit persistence fails", async () => {
    const failingAudit = vi.fn().mockRejectedValueOnce(new Error("Audit down"));
    const service = createCategoryService({
      config,
      auditRecorder: failingAudit,
    });

    await expect(
      service.createCategory(
        { name: "Rollback Test", sortOrder: 0 },
        { actor: { id: adminSession.userId } },
      ),
    ).rejects.toThrow("Audit down");

    expect(await Category.countDocuments({ slug: "rollback-test" })).toBe(0);
    expect(await AuditLog.countDocuments()).toBe(0);
  });
});
