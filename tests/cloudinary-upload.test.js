// server/tests/cloudinary-upload.test.js
import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, beforeAll, afterAll, vi } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import request from "supertest";
import { createApp } from "../src/app.js";
import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import { loadEnv } from "../src/config/env.js";
import { createRouteRateLimiter } from "../src/middleware/rate-limit.js";
import { User } from "../src/models/user.model.js";
import { AuthSession } from "../src/models/auth-session.model.js";
import { createAccessTokenService } from "../src/services/access-token.service.js";
import { createCsrfService } from "../src/services/csrf.service.js";
import {
  ALLOWED_IMAGE_FORMATS,
  MAX_IMAGE_BYTES,
  SIGNATURE_TTL_SECONDS,
} from "../src/infrastructure/cloudinary/cloudinary-policy.js";
import {
  buildUploadSignature,
  signUploadParams,
} from "../src/infrastructure/cloudinary/cloudinary-signer.js";
import {
  PUBLIC_ID_PATTERN,
  isAllowedCatalogueImageUrl,
  verifyUploadedAsset,
} from "../src/infrastructure/cloudinary/cloudinary-verifier.js";
import { ACCESS_COOKIE_NAME } from "../src/shared/cookies.js";
import {
  generateRefreshToken,
  generateTokenFamilyId,
  hashRefreshToken,
} from "../src/shared/refresh-token.js";

const CLOUD_NAME = "test-cloud";
const API_KEY = "1234567890";
const API_SECRET = "test-cloudinary-api-secret-xyz-987";
const FIXED_NOW = new Date("2026-12-30T10:00:00.000Z");
const FIXED_TIMESTAMP = Math.floor(FIXED_NOW.getTime() / 1000);

function buildTestConfig(uri, overrides = {}) {
  return loadEnv({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    MONGODB_URI: uri,
    MONGODB_DB_NAME: "greenbasket_upload_test",
    CLOUDINARY_CLOUD_NAME: CLOUD_NAME,
    CLOUDINARY_API_KEY: API_KEY,
    CLOUDINARY_API_SECRET: API_SECRET,
    ...overrides,
  });
}

function makeAssetResponse(publicId, overrides = {}) {
  return new Response(
    JSON.stringify({
      resource_type: "image",
      type: "upload",
      public_id: publicId,
      format: "jpg",
      bytes: 102400,
      width: 800,
      height: 600,
      version: 12345,
      ...overrides,
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

async function createActorSession({
  roles,
  email,
  accessTokenService,
  csrfService,
}) {
  const user = await User.create({
    name: `User ${email}`,
    email,
    roles,
    status: "active",
  });
  const tokenFamilyId = generateTokenFamilyId();
  const expiresAt = new Date(FIXED_NOW.getTime() + 7 * 24 * 60 * 60 * 1000);
  await AuthSession.create({
    userId: user._id,
    tokenFamilyId,
    refreshTokenHash: hashRefreshToken(generateRefreshToken()),
    expiresAt,
  });
  const { token: accessToken } = await accessTokenService.signAccessToken({
    userId: user._id.toString(),
    tokenFamilyId,
    issuedAt: FIXED_NOW,
  });
  const csrfToken = csrfService.generateToken(tokenFamilyId, {
    expiresAt,
    issuedAt: FIXED_NOW,
  });
  const refreshCsrfToken = csrfService.generateRefreshToken(tokenFamilyId, {
    expiresAt,
    issuedAt: FIXED_NOW,
  });

  return {
    user,
    userId: user._id.toString(),
    tokenFamilyId,
    accessToken,
    cookieHeader: `${ACCESS_COOKIE_NAME}=${accessToken}`,
    csrfToken,
    refreshCsrfToken,
  };
}

describe("Cloudinary Signer Unit Tests", () => {
  it("computes official SHA-1 signature while excluding Cloudinary-excluded and empty params", () => {
    const params = {
      timestamp: "1700000000",
      public_id: "greenbasket/uploads/abc/product_image/123",
      overwrite: "false",
      allowed_formats: ["jpg", "png"],
      api_key: "must-exclude",
      cloud_name: "must-exclude",
      file: "must-exclude",
      resource_type: "image",
      signature: "must-exclude",
      empty: "",
      nil: null,
      undef: undefined,
    };

    const expectedToSign =
      "allowed_formats=jpg,png&overwrite=false&public_id=greenbasket/uploads/abc/product_image/123&timestamp=1700000000";
    const expected = createHash("sha1")
      .update(expectedToSign + API_SECRET, "utf8")
      .digest("hex");

    expect(signUploadParams({ params, apiSecret: API_SECRET })).toBe(expected);
  });

  it("rejects invalid signUploadParams arguments", () => {
    expect(() =>
      signUploadParams({ params: null, apiSecret: API_SECRET }),
    ).toThrow(TypeError);
    expect(() =>
      signUploadParams({ params: [], apiSecret: API_SECRET }),
    ).toThrow(TypeError);
    expect(() => signUploadParams({ params: {}, apiSecret: "" })).toThrow(
      TypeError,
    );
  });

  it("builds signed payload using policy formats and valid ObjectId/Date without exposing apiSecret", () => {
    const userId = "507f1f77bcf86cd799439011";
    const payload = buildUploadSignature({
      purpose: "product_image",
      userId: userId.toUpperCase(),
      cloudName: CLOUD_NAME,
      apiKey: API_KEY,
      apiSecret: API_SECRET,
      now: FIXED_NOW,
    });

    expect(payload.cloudName).toBe(CLOUD_NAME);
    expect(payload.apiKey).toBe(API_KEY);
    expect(payload.uploadUrl).toBe(
      `https://api.cloudinary.com/v1_1/${CLOUD_NAME}/image/upload`,
    );
    expect(payload.params.allowed_formats).toBe(
      ALLOWED_IMAGE_FORMATS.join(","),
    );
    expect(payload.params.overwrite).toBe("false");
    expect(payload.params.timestamp).toBe(String(FIXED_TIMESTAMP));
    expect(payload.params.public_id).toMatch(PUBLIC_ID_PATTERN);
    expect(payload.params.public_id).toContain(`/${userId}/product_image/`);
    expect(payload.expiresAt).toBe(
      new Date((FIXED_TIMESTAMP + SIGNATURE_TTL_SECONDS) * 1000).toISOString(),
    );
    expect(payload.signature).toBe(
      signUploadParams({ params: payload.params, apiSecret: API_SECRET }),
    );
    expect(JSON.stringify(payload)).not.toContain(API_SECRET);
  });

  it("rejects invalid buildUploadSignature arguments and missing/invalid credentials", () => {
    const validUserId = "507f1f77bcf86cd799439011";
    const base = {
      purpose: "product_image",
      userId: validUserId,
      cloudName: CLOUD_NAME,
      apiKey: API_KEY,
      apiSecret: API_SECRET,
      now: FIXED_NOW,
    };

    expect(() => buildUploadSignature({ ...base, cloudName: "" })).toThrow();
    expect(() =>
      buildUploadSignature({ ...base, cloudName: "bad/cloud" }),
    ).toThrow();
    expect(() => buildUploadSignature({ ...base, apiKey: "" })).toThrow();
    expect(() => buildUploadSignature({ ...base, apiSecret: "" })).toThrow();
    expect(() =>
      buildUploadSignature({ ...base, purpose: "store_logo" }),
    ).toThrow(TypeError);
    expect(() =>
      buildUploadSignature({ ...base, userId: randomUUID() }),
    ).toThrow(TypeError);
    expect(() => buildUploadSignature({ ...base, userId: "../evil" })).toThrow(
      TypeError,
    );
    expect(() =>
      buildUploadSignature({ ...base, now: () => FIXED_NOW }),
    ).toThrow(TypeError);
    expect(() =>
      buildUploadSignature({ ...base, now: new Date("invalid") }),
    ).toThrow(TypeError);
  });
});

describe("Cloudinary Verifier Unit Tests", () => {
  const userId = "507f1f77bcf86cd799439011";
  const otherUserId = "507f1f77bcf86cd799439022";
  const assetUuid = randomUUID();
  const publicId = `greenbasket/uploads/${userId}/product_image/${assetUuid}`;
  const validUrl = `https://res.cloudinary.com/${CLOUD_NAME}/image/upload/f_auto,q_auto/v12345/${publicId}.webp`;

  it("enforces 24-hex ObjectId and strict UUID syntax in PUBLIC_ID_PATTERN", () => {
    expect(PUBLIC_ID_PATTERN.test(publicId)).toBe(true);
    expect(
      PUBLIC_ID_PATTERN.test(
        `greenbasket/uploads/${randomUUID()}/product_image/${assetUuid}`,
      ),
    ).toBe(false);
    expect(
      PUBLIC_ID_PATTERN.test(
        `greenbasket/uploads/${userId}/product_image/${"-".repeat(36)}`,
      ),
    ).toBe(false);
    expect(
      PUBLIC_ID_PATTERN.test(
        `greenbasket/uploads/${userId}/store_logo/${assetUuid}`,
      ),
    ).toBe(false);
    expect(
      PUBLIC_ID_PATTERN.test(
        `greenbasket/uploads/${userId}/product_image/../${assetUuid}`,
      ),
    ).toBe(false);
  });

  it("returns strict boolean from isAllowedCatalogueImageUrl and blocks regex injection", () => {
    expect(isAllowedCatalogueImageUrl(validUrl, CLOUD_NAME)).toBe(true);
    expect(
      isAllowedCatalogueImageUrl(validUrl, CLOUD_NAME, "product_image"),
    ).toBe(true);
    expect(
      isAllowedCatalogueImageUrl(validUrl, CLOUD_NAME, "category_image"),
    ).toBe(false);
    expect(isAllowedCatalogueImageUrl("", CLOUD_NAME)).toBe(false);
    expect(isAllowedCatalogueImageUrl(null, CLOUD_NAME)).toBe(false);
    expect(isAllowedCatalogueImageUrl(undefined, CLOUD_NAME)).toBe(false);
    expect(
      isAllowedCatalogueImageUrl(
        validUrl.replace("https://", "http://"),
        CLOUD_NAME,
      ),
    ).toBe(false);
    expect(
      isAllowedCatalogueImageUrl(
        validUrl.replace(CLOUD_NAME, "other-cloud"),
        CLOUD_NAME,
      ),
    ).toBe(false);
    expect(
      isAllowedCatalogueImageUrl(
        validUrl.replace("/v12345/", "/v0/"),
        CLOUD_NAME,
      ),
    ).toBe(false);
    expect(
      isAllowedCatalogueImageUrl(
        validUrl.replace("f_auto,q_auto", "w_100"),
        CLOUD_NAME,
      ),
    ).toBe(false);
    expect(
      isAllowedCatalogueImageUrl(validUrl.replace(".webp", ".svg"), CLOUD_NAME),
    ).toBe(false);
    expect(
      isAllowedCatalogueImageUrl(
        validUrl.replace(userId, randomUUID()),
        CLOUD_NAME,
      ),
    ).toBe(false);
    expect(
      isAllowedCatalogueImageUrl(validUrl, CLOUD_NAME, "product_image|.*"),
    ).toBe(false);
    expect(
      isAllowedCatalogueImageUrl(validUrl, "bad/cloud", "product_image"),
    ).toBe(false);
  });

  it("sends Basic auth with redirect:error and verifies valid asset metadata", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(makeAssetResponse(publicId));

    const result = await verifyUploadedAsset({
      publicId,
      expectedUserId: userId.toUpperCase(),
      expectedPurpose: "product_image",
      cloudName: CLOUD_NAME,
      apiKey: API_KEY,
      apiSecret: API_SECRET,
      fetchImpl,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe(
      `https://api.cloudinary.com/v1_1/${CLOUD_NAME}/resources/image/upload/${publicId}`,
    );
    expect(options.method).toBe("GET");
    expect(options.redirect).toBe("error");
    expect(options.headers.Authorization).toBe(
      `Basic ${Buffer.from(`${API_KEY}:${API_SECRET}`).toString("base64")}`,
    );
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(result).toEqual({
      url: `https://res.cloudinary.com/${CLOUD_NAME}/image/upload/f_auto,q_auto/v12345/${publicId}.jpg`,
      publicId,
      format: "jpg",
      bytes: 102400,
      width: 800,
      height: 600,
    });
  });

  it("rejects cross-user, wrong-purpose, invalid ObjectId, and malformed public IDs before fetching", async () => {
    const fetchImpl = vi.fn();
    const base = {
      publicId,
      expectedUserId: userId,
      expectedPurpose: "product_image",
      cloudName: CLOUD_NAME,
      apiKey: API_KEY,
      apiSecret: API_SECRET,
      fetchImpl,
    };

    await expect(
      verifyUploadedAsset({ ...base, expectedUserId: otherUserId }),
    ).rejects.toMatchObject({ statusCode: 422 });
    await expect(
      verifyUploadedAsset({ ...base, expectedPurpose: "category_image" }),
    ).rejects.toMatchObject({ statusCode: 422 });
    await expect(
      verifyUploadedAsset({ ...base, expectedUserId: randomUUID() }),
    ).rejects.toMatchObject({ statusCode: 422 });
    await expect(
      verifyUploadedAsset({
        ...base,
        publicId: `greenbasket/uploads/${randomUUID()}/product_image/${assetUuid}`,
      }),
    ).rejects.toMatchObject({ statusCode: 422 });
    await expect(
      verifyUploadedAsset({ ...base, cloudName: "" }),
    ).rejects.toMatchObject({ statusCode: 502 });

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects invalid raw metadata without Number coercion", async () => {
    const badPayloads = [
      { resource_type: "video" },
      { type: "private" },
      { public_id: "different/id" },
      { format: "svg" },
      { format: 123 },
      { bytes: 0 },
      { bytes: MAX_IMAGE_BYTES + 1 },
      { bytes: "1024" },
      { width: 15 },
      { width: 10001 },
      { width: "800" },
      { height: 15 },
      { height: 10001 },
      { height: 600.5 },
      { version: 0 },
      { version: true },
      { version: "12345" },
    ];

    for (const override of badPayloads) {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(makeAssetResponse(publicId, override));

      await expect(
        verifyUploadedAsset({
          publicId,
          expectedUserId: userId,
          expectedPurpose: "product_image",
          cloudName: CLOUD_NAME,
          apiKey: API_KEY,
          apiSecret: API_SECRET,
          fetchImpl,
        }),
      ).rejects.toMatchObject({ statusCode: 422 });
    }
  });

  it("maps 404, non-OK, timeout, redirect/network errors, and malformed JSON safely", async () => {
    const base = {
      publicId,
      expectedUserId: userId,
      expectedPurpose: "product_image",
      cloudName: CLOUD_NAME,
      apiKey: API_KEY,
      apiSecret: API_SECRET,
    };

    await expect(
      verifyUploadedAsset({
        ...base,
        fetchImpl: vi
          .fn()
          .mockResolvedValueOnce(new Response("", { status: 404 })),
      }),
    ).rejects.toMatchObject({ statusCode: 404 });

    await expect(
      verifyUploadedAsset({
        ...base,
        fetchImpl: vi
          .fn()
          .mockResolvedValueOnce(new Response("", { status: 500 })),
      }),
    ).rejects.toMatchObject({ statusCode: 502 });

    const timeoutError = new Error("Timed out");
    timeoutError.name = "TimeoutError";
    await expect(
      verifyUploadedAsset({
        ...base,
        fetchImpl: vi.fn().mockRejectedValueOnce(timeoutError),
      }),
    ).rejects.toMatchObject({
      statusCode: 502,
      message: "Cloudinary verification timed out.",
    });

    await expect(
      verifyUploadedAsset({
        ...base,
        fetchImpl: vi
          .fn()
          .mockRejectedValueOnce(new TypeError("redirect error")),
      }),
    ).rejects.toMatchObject({ statusCode: 502 });

    await expect(
      verifyUploadedAsset({
        ...base,
        fetchImpl: vi
          .fn()
          .mockResolvedValueOnce(new Response("{not-json", { status: 200 })),
      }),
    ).rejects.toMatchObject({ statusCode: 502 });
  });
});

describe("Upload HTTP Routes (mounted on createApp at /api/v1/uploads)", () => {
  let replSet;
  let config;
  let app;
  let adminSession;
  let otherAdminSession;
  let customerSession;
  let managerOnlySession;
  let fetchMock;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      binary: { version: "7.0.14" },
    });
    config = buildTestConfig(replSet.getUri());
    await connectDatabase(config);
    await Promise.all([User.init(), AuthSession.init()]);

    const now = () => FIXED_NOW;
    const accessTokenService = createAccessTokenService({ config, now });
    const csrfService = createCsrfService({ config, now });

    adminSession = await createActorSession({
      roles: ["admin"],
      email: "admin-upload@example.com",
      accessTokenService,
      csrfService,
    });
    otherAdminSession = await createActorSession({
      roles: ["admin"],
      email: "other-admin-upload@example.com",
      accessTokenService,
      csrfService,
    });
    customerSession = await createActorSession({
      roles: ["customer"],
      email: "customer-upload@example.com",
      accessTokenService,
      csrfService,
    });
    managerOnlySession = await createActorSession({
      roles: ["customer", "store_manager"],
      email: "manager-upload@example.com",
      accessTokenService,
      csrfService,
    });

    fetchMock = vi.fn(async (url) => {
      const publicId = url.split("/resources/image/upload/")[1];
      return makeAssetResponse(publicId);
    });

    app = createApp({
      config,
      uploadOptions: {
        now,
        fetchImpl: fetchMock,
        accessTokenService,
        csrfService,
      },
    });
  });

  afterAll(async () => {
    await disconnectDatabase();
    await replSet.stop();
  });

  it("issues upload signature with real CSRF, admin auth, no-store, and no secret leakage", async () => {
    const res = await request(app)
      .post("/api/v1/uploads/signature")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        purpose: "product_image",
        contentType: "image/jpeg",
        fileSize: 102400,
      });

    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body.success).toBe(true);
    expect(res.body.data.cloudName).toBe(CLOUD_NAME);
    expect(res.body.data.apiKey).toBe(API_KEY);
    expect(res.body.data.params.timestamp).toBe(String(FIXED_TIMESTAMP));
    expect(res.body.data.params.allowed_formats).toBe(
      ALLOWED_IMAGE_FORMATS.join(","),
    );
    expect(res.body.data.params.public_id).toMatch(PUBLIC_ID_PATTERN);
    expect(res.body.data.signature).toBe(
      signUploadParams({ params: res.body.data.params, apiSecret: API_SECRET }),
    );
    expect(JSON.stringify(res.body)).not.toContain(API_SECRET);
  });

  it("verifies completed upload ownership and returns canonical URL", async () => {
    const publicId = `greenbasket/uploads/${adminSession.userId}/product_image/${randomUUID()}`;

    const res = await request(app)
      .post("/api/v1/uploads/complete")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        purpose: "product_image",
        publicId,
      });

    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body.success).toBe(true);
    expect(res.body.data.url).toBe(
      `https://res.cloudinary.com/${CLOUD_NAME}/image/upload/f_auto,q_auto/v12345/${publicId}.jpg`,
    );
    expect(JSON.stringify(res.body)).not.toContain(API_SECRET);

    // Cross-user asset must be rejected
    const crossUserRes = await request(app)
      .post("/api/v1/uploads/complete")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        purpose: "product_image",
        publicId: `greenbasket/uploads/${otherAdminSession.userId}/product_image/${randomUUID()}`,
      });
    expect(crossUserRes.status).toBe(422);
    expect(crossUserRes.headers["cache-control"]).toBe("no-store");
  });

  it("enforces authentication, CSRF (including family/purpose), and Admin-only authorization", async () => {
    const sigBody = {
      purpose: "category_image",
      contentType: "image/png",
      fileSize: 2048,
    };
    const compBody = {
      purpose: "category_image",
      publicId: `greenbasket/uploads/${adminSession.userId}/category_image/${randomUUID()}`,
    };

    for (const [path, body] of [
      ["/api/v1/uploads/signature", sigBody],
      ["/api/v1/uploads/complete", compBody],
    ]) {
      // Unauthenticated
      const unauth = await request(app).post(path).send(body);
      expect(unauth.status).toBe(401);
      expect(unauth.headers["cache-control"]).toBe("no-store");

      // Missing CSRF
      const noCsrf = await request(app)
        .post(path)
        .set("Cookie", adminSession.cookieHeader)
        .send(body);
      expect(noCsrf.status).toBe(403);

      // Wrong-family CSRF
      const wrongFamily = await request(app)
        .post(path)
        .set("Cookie", adminSession.cookieHeader)
        .set("X-CSRF-Token", otherAdminSession.csrfToken)
        .send(body);
      expect(wrongFamily.status).toBe(403);

      // Refresh-purpose CSRF token
      const refreshCsrf = await request(app)
        .post(path)
        .set("Cookie", adminSession.cookieHeader)
        .set("X-CSRF-Token", adminSession.refreshCsrfToken)
        .send(body);
      expect(refreshCsrf.status).toBe(403);

      // Customer denied
      const custRes = await request(app)
        .post(path)
        .set("Cookie", customerSession.cookieHeader)
        .set("X-CSRF-Token", customerSession.csrfToken)
        .send(body);
      expect(custRes.status).toBe(403);

      // Store manager (non-admin) denied
      const mgrRes = await request(app)
        .post(path)
        .set("Cookie", managerOnlySession.cookieHeader)
        .set("X-CSRF-Token", managerOnlySession.csrfToken)
        .send(body);
      expect(mgrRes.status).toBe(403);
    }
  });

  it("enforces strict request validation for purpose, contentType, fileSize, publicId, and unknown fields", async () => {
    const invalidSignatureBodies = [
      { purpose: "store_logo", contentType: "image/jpeg", fileSize: 1000 },
      {
        purpose: "product_image",
        contentType: "image/svg+xml",
        fileSize: 1000,
      },
      { purpose: "product_image", contentType: "image/jpeg", fileSize: 0 },
      {
        purpose: "product_image",
        contentType: "image/jpeg",
        fileSize: MAX_IMAGE_BYTES + 1,
      },
      { purpose: "product_image", contentType: "image/jpeg", fileSize: 100.5 },
      {
        purpose: "product_image",
        contentType: "image/jpeg",
        fileSize: 1000,
        extra: true,
      },
    ];

    for (const body of invalidSignatureBodies) {
      const res = await request(app)
        .post("/api/v1/uploads/signature")
        .set("Cookie", adminSession.cookieHeader)
        .set("X-CSRF-Token", adminSession.csrfToken)
        .send(body);
      expect(res.status).toBe(400);
      expect(res.headers["cache-control"]).toBe("no-store");
    }

    const invalidCompleteBodies = [
      { purpose: "product_image", publicId: "not/a/valid/id" },
      {
        purpose: "product_image",
        publicId: `greenbasket/uploads/${randomUUID()}/product_image/${randomUUID()}`,
      },
      {
        purpose: "product_image",
        publicId: `greenbasket/uploads/${adminSession.userId}/product_image/${randomUUID()}`,
        extra: true,
      },
    ];

    for (const body of invalidCompleteBodies) {
      const res = await request(app)
        .post("/api/v1/uploads/complete")
        .set("Cookie", adminSession.cookieHeader)
        .set("X-CSRF-Token", adminSession.csrfToken)
        .send(body);
      expect(res.status).toBe(400);
      expect(res.headers["cache-control"]).toBe("no-store");
    }
  });

  it("returns 503 when Cloudinary is disabled", async () => {
    const disabledConfig = buildTestConfig(replSet.getUri(), {
      CLOUDINARY_CLOUD_NAME: "",
      CLOUDINARY_API_KEY: "",
      CLOUDINARY_API_SECRET: "",
    });
    const now = () => FIXED_NOW;
    const disabledApp = createApp({
      config: disabledConfig,
      uploadOptions: { now },
    });

    const sigRes = await request(disabledApp)
      .post("/api/v1/uploads/signature")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        purpose: "product_image",
        contentType: "image/jpeg",
        fileSize: 1024,
      });
    expect(sigRes.status).toBe(503);
    expect(sigRes.headers["cache-control"]).toBe("no-store");

    const compRes = await request(disabledApp)
      .post("/api/v1/uploads/complete")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send({
        purpose: "product_image",
        publicId: `greenbasket/uploads/${adminSession.userId}/product_image/${randomUUID()}`,
      });
    expect(compRes.status).toBe(503);
    expect(compRes.headers["cache-control"]).toBe("no-store");
  });

  it("enforces rate limits with 429 RATE_LIMITED and Retry-After header", async () => {
    const now = () => FIXED_NOW;
    const limitedApp = createApp({
      config,
      uploadOptions: {
        now,
        fetchImpl: fetchMock,
        rateLimiters: {
          signature: createRouteRateLimiter({
            name: "testUploadSignature",
            policy: { windowSeconds: 60, max: 1 },
          }),
          complete: createRouteRateLimiter({
            name: "testUploadComplete",
            policy: { windowSeconds: 60, max: 1 },
          }),
        },
      },
    });

    const body = {
      purpose: "product_image",
      contentType: "image/jpeg",
      fileSize: 1024,
    };

    const first = await request(limitedApp)
      .post("/api/v1/uploads/signature")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send(body);
    expect(first.status).toBe(200);

    const second = await request(limitedApp)
      .post("/api/v1/uploads/signature")
      .set("Cookie", adminSession.cookieHeader)
      .set("X-CSRF-Token", adminSession.csrfToken)
      .send(body);
    expect(second.status).toBe(429);
    expect(second.body.error.code).toBe("RATE_LIMITED");
    expect(second.headers["retry-after"]).toBeDefined();
    expect(second.headers["cache-control"]).toBe("no-store");
  });
});
