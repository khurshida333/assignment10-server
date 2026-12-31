// server/tests/product-api.test.js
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
import { StoreProduct } from "../src/models/store-product.model.js";
import { User } from "../src/models/user.model.js";
import { isComparableProducts } from "../src/modules/products/comparison.js";
import { createProductService } from "../src/modules/products/product.service.js";
import { createAccessTokenService } from "../src/services/access-token.service.js";
import { createCsrfService } from "../src/services/csrf.service.js";
import { ACCESS_COOKIE_NAME } from "../src/shared/cookies.js";
import {
  generateRefreshToken,
  generateTokenFamilyId,
  hashRefreshToken,
} from "../src/shared/refresh-token.js";

const CLOUD_NAME = "test-cloud";
const FIXED_NOW = new Date("2026-12-30T11:30:00.000Z");


function buildConfig(uri, overrides = {}) {
  return loadEnv({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    MONGODB_URI: uri,
    MONGODB_DB_NAME: "greenbasket_product_api_p1_test",
    CLOUDINARY_CLOUD_NAME: CLOUD_NAME,
    CLOUDINARY_API_KEY: "1234567890",
    CLOUDINARY_API_SECRET: "test-cloudinary-api-secret-xyz-987",
    ...overrides,
  });
}

function validProductImageUrl(userId) {
  return `https://res.cloudinary.com/${CLOUD_NAME}/image/upload/f_auto,q_auto/v12345/greenbasket/uploads/${userId}/product_image/${randomUUID()}.webp`;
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

describe("Stage 5 Product API — P1 (Validation & Admin CRUD)", () => {
  let replSet;
  let config;
  let app;
  let adminSession;
  let otherAdminSession;
  let customerSession;
  let managerSession;
  let activeCategory;
  let inactiveCategory;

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
      StoreProduct.init(),
      AuditLog.init(),
    ]);

  const now = () => new Date();
    const accessTokenService = createAccessTokenService({ config, now });
    const csrfService = createCsrfService({ config, now });

    adminSession = await createActorSession({
      roles: ["admin"],
      email: "admin-prod@example.com",
      accessTokenService,
      csrfService,
      now,
    });
    otherAdminSession = await createActorSession({
      roles: ["admin"],
      email: "admin2-prod@example.com",
      accessTokenService,
      csrfService,
      now,
    });
    customerSession = await createActorSession({
      roles: ["customer"],
      email: "customer-prod@example.com",
      accessTokenService,
      csrfService,
      now,
    });
    managerSession = await createActorSession({
      roles: ["customer", "store_manager"],
      email: "manager-prod@example.com",
      accessTokenService,
      csrfService,
      now,
    });
    app = createApp({
      config,
      adminProductOptions: {
        now,
        accessTokenService,
        csrfService,
      },
    });
  });

  afterEach(async () => {
    await Promise.all([
      Product.collection.deleteMany({}),
      StoreProduct.collection.deleteMany({}),
      Category.collection.deleteMany({}),
      AuditLog.collection.deleteMany({}),
    ]);
  });

  afterAll(async () => {
    await disconnectDatabase();
    await replSet.stop();
  });

  async function seedCategories() {
    activeCategory = await Category.create({
      name: "Cooking Oil",
      slug: "cooking-oil",
      isActive: true,
    });
    inactiveCategory = await Category.create({
      name: "Archived",
      slug: "archived",
      isActive: false,
    });
  }

  it("defines the MongoDB text index on name, brand, and description", async () => {
    const indexes = await Product.collection.indexes();
    const textIndex = indexes.find(
      (index) => index.name === "products_text_search",
    );
    expect(textIndex).toBeDefined();
    expect(textIndex.weights).toMatchObject({
      name: 1,
      brand: 1,
      description: 1,
    });
  });

  it("supports fractional baseQuantity for non-piece units and integer only for piece in isComparableProducts", () => {
    const catId = new mongoose.Types.ObjectId().toString();
    const groupId = new mongoose.Types.ObjectId().toString();
    const p1Id = new mongoose.Types.ObjectId().toString();
    const p2Id = new mongoose.Types.ObjectId().toString();

    expect(
      isComparableProducts(
        {
          _id: p1Id,
          categoryId: catId,
          unit: "kg",
          baseQuantity: 0.5,
          comparisonGroupId: groupId,
        },
        {
          _id: p2Id,
          categoryId: catId,
          unit: "kg",
          baseQuantity: 0.5,
          comparisonGroupId: groupId,
        },
      ),
    ).toBe(true);

    expect(
      isComparableProducts(
        {
          _id: p1Id,
          categoryId: catId,
          unit: "kg",
          baseQuantity: 0.5,
          comparisonGroupId: groupId,
        },
        {
          _id: p2Id,
          categoryId: catId,
          unit: "kg",
          baseQuantity: 1,
          comparisonGroupId: groupId,
        },
      ),
    ).toBe(false);

    expect(
      isComparableProducts(
        {
          _id: p1Id,
          categoryId: catId,
          unit: "piece",
          baseQuantity: 1.5,
          comparisonGroupId: groupId,
        },
        {
          _id: p2Id,
          categoryId: catId,
          unit: "piece",
          baseQuantity: 1.5,
          comparisonGroupId: groupId,
        },
      ),
    ).toBe(false);

    expect(
      isComparableProducts(
        {
          _id: p1Id,
          categoryId: catId,
          unit: "piece",
          baseQuantity: 6,
          comparisonGroupId: groupId,
        },
        {
          _id: p2Id,
          categoryId: catId,
          unit: "piece",
          baseQuantity: 6,
          comparisonGroupId: groupId,
        },
      ),
    ).toBe(true);
  });

  it("creates products with fractional non-piece quantities, slugify, image checks, and audit logs", async () => {
    await seedCategories();
    const img = validProductImageUrl(adminSession.userId);

    const res = await request(app)
      .post("/api/v1/admin/products")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        name: "Sunflower Cooking Oil",
        brand: "FreshDrop",
        description: "Refined sunflower oil bottle",
        categoryId: activeCategory._id.toString(),
        unit: "litre",
        baseQuantity: 0.5,
        images: [img],
        attributes: { type: "sunflower", variant: "refined" },
      });

    expect(res.status).toBe(201);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body.data.product).toMatchObject({
      name: "Sunflower Cooking Oil",
      slug: "sunflower-cooking-oil",
      brand: "FreshDrop",
      categoryId: activeCategory._id.toString(),
      unit: "litre",
      baseQuantity: 0.5,
      images: [img],
      comparisonGroupId: null,
      attributes: { type: "sunflower", variant: "refined" },
      isActive: true,
    });
    expect(res.body.data.product).not.toHaveProperty("_id");
    expect(res.body.data.product).not.toHaveProperty("__v");

    const audit = await AuditLog.findOne({
      targetId: res.body.data.product.id,
    }).lean();
    expect(audit).toMatchObject({
      actorType: "user",
      action: "product.created",
      targetType: "product",
    });
    expect(audit.metadata).toMatchObject({ newStatus: "active" });

    // Duplicate slug -> 409
    const dup = await request(app)
      .post("/api/v1/admin/products")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        name: "Duplicate Oil",
        slug: "sunflower-cooking-oil",
        brand: "Other",
        categoryId: activeCategory._id.toString(),
        unit: "litre",
        baseQuantity: 1,
      });
    expect(dup.status).toBe(409);

    // Invalid piece fractional quantity -> 400
    const badPiece = await request(app)
      .post("/api/v1/admin/products")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        name: "Eggs",
        brand: "Farm",
        categoryId: activeCategory._id.toString(),
        unit: "piece",
        baseQuantity: 1.5,
      });
    expect(badPiece.status).toBe(400);

    // Duplicate image URL -> 400
    const dupImg = await request(app)
      .post("/api/v1/admin/products")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        name: "Dup Img",
        brand: "Farm",
        categoryId: activeCategory._id.toString(),
        unit: "kg",
        baseQuantity: 1,
        images: [img, img],
      });
    expect(dupImg.status).toBe(400);

    // Wrong image purpose -> 422
    const wrongPurpose = await request(app)
      .post("/api/v1/admin/products")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        name: "Wrong Purpose",
        brand: "Farm",
        categoryId: activeCategory._id.toString(),
        unit: "kg",
        baseQuantity: 1,
        images: [img.replace("product_image", "category_image")],
      });
    expect(wrongPurpose.status).toBe(422);

    // Inactive category -> 422
    const badCat = await request(app)
      .post("/api/v1/admin/products")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        name: "Archived Cat Prod",
        brand: "Farm",
        categoryId: inactiveCategory._id.toString(),
        unit: "kg",
        baseQuantity: 1,
      });
    expect(badCat.status).toBe(422);

    // Nonexistent comparisonGroupId -> 422
    const badGroup = await request(app)
      .post("/api/v1/admin/products")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        name: "Bad Group",
        brand: "Farm",
        categoryId: activeCategory._id.toString(),
        unit: "kg",
        baseQuantity: 1,
        comparisonGroupId: new mongoose.Types.ObjectId().toString(),
      });
    expect(badGroup.status).toBe(422);

    // Symbol-only name unable to derive slug -> 400
    const badName = await request(app)
      .post("/api/v1/admin/products")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        name: "!!!",
        brand: "Farm",
        categoryId: activeCategory._id.toString(),
        unit: "kg",
        baseQuantity: 1,
      });
    expect(badName.status).toBe(400);

    // Spoofed isActive / unknown field / bad attributes -> 400
    for (const extra of [
      { isActive: false },
      { unknownField: true },
      { attributes: { "bad.key": "x" } },
      { attributes: { $op: "x" } },
    ]) {
      const bad = await request(app)
        .post("/api/v1/admin/products")
        .set("Cookie", adminSession.cookieHeader)
        .set("X-CSRF-Token", adminSession.csrfToken)
        .send({
          name: "Strict Check",
          brand: "Farm",
          categoryId: activeCategory._id.toString(),
          unit: "kg",
          baseQuantity: 1,
          ...extra,
        });
      expect(bad.status).toBe(400);
    }
  });

  it("rejects non-empty product images when Cloudinary is disabled", async () => {
    await seedCategories();
    const disabledConfig = buildConfig(replSet.getUri(), {
      CLOUDINARY_CLOUD_NAME: "",
      CLOUDINARY_API_KEY: "",
      CLOUDINARY_API_SECRET: "",
    });
    const disabledApp = createApp({
      config: disabledConfig,
      adminProductOptions: { now: () => FIXED_NOW },
    });

    const rejected = await request(disabledApp)
      .post("/api/v1/admin/products")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        name: "No Cloud",
        brand: "Farm",
        categoryId: activeCategory._id.toString(),
        unit: "kg",
        baseQuantity: 1,
        images: [validProductImageUrl(adminSession.userId)],
      });
    expect(rejected.status).toBe(422);

    const allowedEmpty = await request(disabledApp)
      .post("/api/v1/admin/products")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        name: "Empty Images OK",
        brand: "Farm",
        categoryId: activeCategory._id.toString(),
        unit: "kg",
        baseQuantity: 1,
        images: [],
      });
    expect(allowedEmpty.status).toBe(201);
  });

  it("lists and searches admin products via MongoDB $text search and filters", async () => {
    await seedCategories();
    const p1 = await Product.create({
      name: "Organic Basmati Rice",
      slug: "organic-basmati-rice",
      brand: "HarvestGold",
      description: "Aged long grain aromatic rice",
      categoryId: activeCategory._id,
      unit: "kg",
      baseQuantity: 1,
      isActive: true,
    });
    const p2 = await Product.create({
      name: "Olive Oil Extra Virgin",
      slug: "olive-oil-extra-virgin",
      brand: "MedPure",
      description: "Cold pressed Mediterranean oil",
      categoryId: activeCategory._id,
      unit: "litre",
      baseQuantity: 0.5,
      isActive: false,
    });

    const searchRes = await request(app)
      .get("/api/v1/admin/products?q=basmati")
      .set("Cookie", adminSession.cookieHeader);
    expect(searchRes.status).toBe(200);
    expect(searchRes.headers["cache-control"]).toBe("no-store");
    expect(searchRes.body.data.items.map((item) => item.id)).toEqual([
      p1._id.toString(),
    ]);

    const inactiveOnly = await request(app)
      .get("/api/v1/admin/products?isActive=false")
      .set("Cookie", adminSession.cookieHeader);
    expect(inactiveOnly.status).toBe(200);
    expect(inactiveOnly.body.data.items.map((item) => item.id)).toEqual([
      p2._id.toString(),
    ]);

    const detail = await request(app)
      .get(`/api/v1/admin/products/${p2._id}`)
      .set("Cookie", adminSession.cookieHeader);
    expect(detail.status).toBe(200);
    expect(detail.body.data.product.id).toBe(p2._id.toString());
    expect(detail.body.data.product.isActive).toBe(false);

    expect(
      (
        await request(app)
          .get(`/api/v1/admin/products/${new mongoose.Types.ObjectId()}`)
          .set("Cookie", adminSession.cookieHeader)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .get("/api/v1/admin/products/bad-id")
          .set("Cookie", adminSession.cookieHeader)
      ).status,
    ).toBe(400);
  });

  it("updates products, allows self-anchor comparisonGroupId, rejects invalid unit change, and allows soft deactivation with active StoreProducts", async () => {
    await seedCategories();
    const product = await Product.create({
      name: "Soybean Oil",
      slug: "soybean-oil",
      brand: "Rupchanda",
      categoryId: activeCategory._id,
      unit: "litre",
      baseQuantity: 0.5,
      isActive: true,
    });
    const offer = await StoreProduct.create({
      productId: product._id,
      storeId: new mongoose.Types.ObjectId(),
      regularPrice: 12000,
      stockOnHand: 20,
      reservedStock: 2,
      status: "active",
    });

    // Self-anchor comparisonGroupId allowed; preserves slug when name changes
    const updated = await request(app)
      .patch(`/api/v1/admin/products/${product._id}`)
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        name: "Soybean Oil Fortified",
        comparisonGroupId: product._id.toString(),
      });
    expect(updated.status).toBe(200);
    expect(updated.body.data.product.slug).toBe("soybean-oil");
    expect(updated.body.data.product.comparisonGroupId).toBe(
      product._id.toString(),
    );

    // Changing unit to piece when stored baseQuantity is 0.5 must be rejected
    const badUnit = await request(app)
      .patch(`/api/v1/admin/products/${product._id}`)
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({ unit: "piece" });
    expect(badUnit.status).toBe(422);

    // Empty PATCH rejected
    const emptyPatch = await request(app)
      .patch(`/api/v1/admin/products/${product._id}`)
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({});
    expect(emptyPatch.status).toBe(400);

    // Soft deactivation ALLOWED even with active StoreProduct; StoreProduct untouched
    const deact = await request(app)
      .delete(`/api/v1/admin/products/${product._id}`)
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken);
    expect(deact.status).toBe(200);
    expect(deact.body.data.product.isActive).toBe(false);

    const stillActiveOffer = await StoreProduct.findById(offer._id).lean();
    expect(stillActiveOffer.status).toBe("active");
    expect(stillActiveOffer.stockOnHand).toBe(20);

    // Repeated DELETE is idempotent with no duplicate audit entry
    const deactCount = await AuditLog.countDocuments({
      targetId: product._id,
      action: "product.deactivated",
    });
    const repeat = await request(app)
      .delete(`/api/v1/admin/products/${product._id}`)
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken);
    expect(repeat.status).toBe(200);
    expect(
      await AuditLog.countDocuments({
        targetId: product._id,
        action: "product.deactivated",
      }),
    ).toBe(deactCount);

    // Reactivation requires active category
    await Category.updateOne(
      { _id: activeCategory._id },
      { $set: { isActive: false } },
    );
    const badReactivate = await request(app)
      .patch(`/api/v1/admin/products/${product._id}`)
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({ isActive: true });
    expect(badReactivate.status).toBe(422);

    await Category.updateOne(
      { _id: activeCategory._id },
      { $set: { isActive: true } },
    );
    const reactivated = await request(app)
      .patch(`/api/v1/admin/products/${product._id}`)
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({ isActive: true });
    expect(reactivated.status).toBe(200);
    expect(reactivated.body.data.product.isActive).toBe(true);

    const actions = (
      await AuditLog.find({ targetId: product._id })
        .sort({ createdAt: 1 })
        .lean()
    ).map((entry) => entry.action);
    expect(actions).toEqual([
      "product.updated",
      "product.deactivated",
      "product.activated",
    ]);
  });

  it("enforces auth, CSRF, Admin-only authorization, rate limits, and no-store headers", async () => {
    const targetId = new mongoose.Types.ObjectId().toString();

    expect((await request(app).get("/api/v1/admin/products")).status).toBe(401);
    expect(
      (
        await request(app)
          .get("/api/v1/admin/products")
          .set("Cookie", customerSession.cookieHeader)
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .get(`/api/v1/admin/products/${targetId}`)
          .set("Cookie", managerSession.cookieHeader)
      ).status,
    ).toBe(403);

    const mutationSpecs = [
      [
        "post",
        "/api/v1/admin/products",
        {
          name: "Sec Test",
          brand: "Brand",
          categoryId: targetId,
          unit: "kg",
          baseQuantity: 1,
        },
      ],
      ["patch", `/api/v1/admin/products/${targetId}`, { name: "Sec Test" }],
      ["delete", `/api/v1/admin/products/${targetId}`, undefined],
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

    // Confirm public /api/v1/products is mounted and accessible in P2
    expect((await request(app).get("/api/v1/products")).status).toBe(200);

    // Rate limit enforcement
    const limitedApp = createApp({
      config,
      adminProductOptions: {
        now: () => FIXED_NOW,
        rateLimiters: {
          read: createRouteRateLimiter({
            name: "testAdminProdRead",
            policy: { windowSeconds: 60, max: 1 },
          }),
          mutation: createRouteRateLimiter({
            name: "testAdminProdMutation",
            policy: { windowSeconds: 60, max: 1 },
          }),
        },
      },
    });

    const first = await request(limitedApp)
      .get("/api/v1/admin/products")
      .set("Cookie", adminSession.cookieHeader);
    expect(first.status).toBe(200);

    const second = await request(limitedApp)
      .get("/api/v1/admin/products")
      .set("Cookie", adminSession.cookieHeader);
    expect(second.status).toBe(429);
    expect(second.body.error.code).toBe("RATE_LIMITED");
    expect(second.headers["retry-after"]).toBeDefined();
    expect(second.headers["cache-control"]).toBe("no-store");
  });

  it("rolls back product writes when audit persistence fails", async () => {
    await seedCategories();
    const failingAudit = vi.fn().mockRejectedValueOnce(new Error("Audit down"));
    const service = createProductService({
      config,
      auditRecorder: failingAudit,
    });

    await expect(
      service.createProduct(
        {
          name: "Rollback Product",
          brand: "Brand",
          categoryId: activeCategory._id.toString(),
          unit: "kg",
          baseQuantity: 1,
          images: [],
          attributes: {},
        },
        { actor: { id: adminSession.userId } },
      ),
    ).rejects.toThrow("Audit down");

    expect(await Product.countDocuments({ slug: "rollback-product" })).toBe(0);
    expect(await AuditLog.countDocuments()).toBe(0);
  });
});
