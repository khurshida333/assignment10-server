// server/tests/auth-middleware.test.js
import cookieParser from "cookie-parser";
import express from "express";
import { SignJWT } from "jose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose from "mongoose";
import request from "supertest";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import { loadEnv } from "../src/config/env.js";
import { createAuthenticateMiddleware } from "../src/middleware/authenticate.js";
import { authorizeRole } from "../src/middleware/authorize-role.js";
import { createErrorHandler } from "../src/middleware/error-handler.js";
import { AuthSession } from "../src/models/auth-session.model.js";
import { User } from "../src/models/user.model.js";
import { createAccessTokenService } from "../src/services/access-token.service.js";
import { createCsrfService } from "../src/services/csrf.service.js";
import { createSessionService } from "../src/services/session.service.js";
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
} from "../src/shared/cookies.js";
import { ROLES } from "../src/shared/roles.js";

const TEST_DATABASE_NAME = "greenbasket_stage33_middleware_test";
const MEMORY_SERVER_BINARY_VERSION = "7.0.14";
const JWT_ACCESS_SECRET = "middleware-test-access-signing-secret-00000001";
const JWT_PREVIOUS_SECRET = "middleware-test-previous-signing-secret-00002";
const CSRF_SECRET = "middleware-test-csrf-signing-secret-000000000003";
const TEST_REQUEST_ID = "req_middleware_test";

function createTestLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function createMutableClock(initial = "2026-12-28T12:00:00.000Z") {
  let current = new Date(initial);

  return {
    now: () => new Date(current),
    current: () => new Date(current),
    advanceSeconds(seconds) {
      current = new Date(current.getTime() + seconds * 1000);
    },
  };
}

function newObjectId() {
  return new mongoose.Types.ObjectId();
}

function createAppConfig(overrides = {}) {
  return loadEnv({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    MONGODB_URI: replSet.getUri(),
    MONGODB_DB_NAME: TEST_DATABASE_NAME,
    MONGODB_SERVER_SELECTION_TIMEOUT_MS: "5000",
    MONGODB_MAX_POOL_SIZE: "5",
    MONGODB_MIN_POOL_SIZE: "1",
    JWT_ACCESS_SECRET,
    JWT_ACCESS_PREVIOUS_SECRET: JWT_PREVIOUS_SECRET,
    CSRF_SECRET,
    ...overrides,
  });
}

function createTestApp({
  config,
  clock = createMutableClock(),
  accessTokenService,
  sessionService,
  includeCookieParser = true,
} = {}) {
  const tokens =
    accessTokenService ?? createAccessTokenService({ config, now: clock.now });
  const sessions =
    sessionService ?? createSessionService({ config, now: clock.now });
  const authenticate = createAuthenticateMiddleware({
    config,
    accessTokenService: tokens,
    sessionService: sessions,
  });
  const testApp = express();
  testApp.use((req, _res, next) => {
    req.id = TEST_REQUEST_ID;
    next();
  });

  if (includeCookieParser) {
    testApp.use(cookieParser());
  }

  testApp.get("/protected", authenticate, (req, res) => {
    res.status(200).json({
      success: true,
      data: {
        auth: req.auth,
        user: req.user,
      },
    });
  });
  testApp.get(
    "/admin",
    authenticate,
    authorizeRole(ROLES.ADMIN),
    (_req, res) => {
      res.status(200).json({ success: true, data: { scope: "admin" } });
    },
  );
  testApp.get(
    "/customer-or-manager",
    authenticate,
    authorizeRole(ROLES.CUSTOMER, ROLES.STORE_MANAGER),
    (_req, res) => {
      res.status(200).json({ success: true, data: { scope: "multi" } });
    },
  );
  testApp.get(
    "/role-without-authenticate",
    authorizeRole(ROLES.ADMIN),
    (_req, res) => {
      res.status(200).json({ success: true, data: { scope: "unexpected" } });
    },
  );
  testApp.use((_req, res) => {
    res.status(404).json({
      success: false,
      error: {
        code: "RESOURCE_NOT_FOUND",
        message: "The requested resource was not found.",
        requestId: TEST_REQUEST_ID,
      },
    });
  });
  testApp.use(createErrorHandler({ isProduction: true }));

  return { testApp, tokens, sessions, clock };
}

async function createTestUser(overrides = {}) {
  return User.create({
    name: "Ayesha Rahman",
    email: `user-${newObjectId().toString()}@example.com`,
    roles: [ROLES.CUSTOMER],
    status: "active",
    passwordHash: "stored-password-hash-not-for-output",
    ...overrides,
  });
}

async function createAuthenticatedFixture({
  tokens,
  sessions,
  userOverrides = {},
} = {}) {
  const user = await createTestUser(userOverrides);
  const family = await sessions.createSessionFamily({ userId: user._id });
  const { token, expiresAt } = await tokens.signAccessToken({
    userId: user._id.toString(),
    tokenFamilyId: family.tokenFamilyId,
  });

  return {
    user,
    family,
    accessToken: token,
    accessTokenExpiresAt: expiresAt,
    cookie: `${ACCESS_COOKIE_NAME}=${token}`,
  };
}

function expectGenericUnauthenticated(response) {
  expect(response.status).toBe(401);
  expect(response.body).toEqual({
    success: false,
    error: {
      code: "UNAUTHENTICATED",
      message: "Authentication is required.",
      requestId: TEST_REQUEST_ID,
    },
  });
  expect(JSON.stringify(response.body)).not.toContain("stack");
  expect(JSON.stringify(response.body)).not.toContain("passwordHash");
}

let replSet;
let baseConfig;

describe("authentication and role middleware", () => {
  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      binary: {
        version: MEMORY_SERVER_BINARY_VERSION,
      },
      replSet: {
        count: 1,
        storageEngine: "wiredTiger",
      },
    });

    baseConfig = createAppConfig();

    await connectDatabase(baseConfig, { logger: createTestLogger() });
    await Promise.all([AuthSession.init(), User.init()]);
  }, 180_000);

  afterEach(async () => {
    await Promise.all([
      AuthSession.collection.deleteMany({}),
      User.collection.deleteMany({}),
    ]);
  });

  afterAll(async () => {
    await disconnectDatabase({ logger: createTestLogger() });
    await replSet?.stop();
  });

  describe("authenticate middleware", () => {
    it("rejects a missing access cookie with the generic error envelope", async () => {
      const { testApp } = createTestApp({ config: baseConfig });

      const response = await request(testApp).get("/protected");

      expectGenericUnauthenticated(response);

      const refreshCookieResponse = await request(testApp)
        .get("/protected")
        .set("Cookie", `${REFRESH_COOKIE_NAME}=refresh-cookie-not-access`);
      expectGenericUnauthenticated(refreshCookieResponse);
    });

    it("rejects malformed, tampered, and expired JWTs generically", async () => {
      const clock = createMutableClock();
      const config = createAppConfig();
      const { testApp, tokens, sessions } = createTestApp({ config, clock });
      const fixture = await createAuthenticatedFixture({
        config,
        clock,
        tokens,
        sessions,
      });

      for (const invalidCookieValue of [
        `${ACCESS_COOKIE_NAME}=not-a-jwt`,
        `${ACCESS_COOKIE_NAME}=${fixture.accessToken}tampered`,
        `${ACCESS_COOKIE_NAME}=a.b.c`,
      ]) {
        const response = await request(testApp)
          .get("/protected")
          .set("Cookie", invalidCookieValue);
        expectGenericUnauthenticated(response);
        expect(JSON.stringify(response.body)).not.toContain(
          fixture.accessToken,
        );
        expect(JSON.stringify(response.body)).not.toContain(JWT_ACCESS_SECRET);
      }

      clock.advanceSeconds(901);
      const expiredJwtResponse = await request(testApp)
        .get("/protected")
        .set("Cookie", fixture.cookie);
      expectGenericUnauthenticated(expiredJwtResponse);
    });

    it("rejects a valid JWT when its session family is expired", async () => {
      const clock = createMutableClock();
      const config = createAppConfig();
      const { testApp, tokens, sessions } = createTestApp({ config, clock });
      const fixture = await createAuthenticatedFixture({
        config,
        clock,
        tokens,
        sessions,
      });

      await AuthSession.updateOne(
        { _id: fixture.family.sessionId },
        { $set: { expiresAt: new Date(clock.current().getTime() - 1000) } },
      );

      const response = await request(testApp)
        .get("/protected")
        .set("Cookie", fixture.cookie);

      expectGenericUnauthenticated(response);
    });

    it("rejects a valid JWT when its session family is revoked", async () => {
      const clock = createMutableClock();
      const config = createAppConfig();
      const { testApp, tokens, sessions } = createTestApp({ config, clock });
      const fixture = await createAuthenticatedFixture({
        config,
        clock,
        tokens,
        sessions,
      });

      await sessions.logoutSession({
        userId: fixture.user._id,
        tokenFamilyId: fixture.family.tokenFamilyId,
      });

      const response = await request(testApp)
        .get("/protected")
        .set("Cookie", fixture.cookie);

      expectGenericUnauthenticated(response);
      expect(
        await AuthSession.findById(fixture.family.sessionId).lean(),
      ).toMatchObject({ revokedReason: "logout" });
    });

    it("rejects inactive and suspended users while preserving valid active sessions", async () => {
      for (const status of ["inactive", "suspended"]) {
        const clock = createMutableClock();
        const config = createAppConfig();
        const { testApp, tokens, sessions } = createTestApp({ config, clock });
        const fixture = await createAuthenticatedFixture({
          config,
          clock,
          tokens,
          sessions,
          userOverrides: { status },
        });

        const response = await request(testApp)
          .get("/protected")
          .set("Cookie", fixture.cookie);

        expectGenericUnauthenticated(response);
        expect(JSON.stringify(response.body)).not.toContain(status);
      }
    });

    it("rejects a JWT whose subject does not own the session family", async () => {
      const clock = createMutableClock();
      const config = createAppConfig();
      const { testApp, tokens, sessions } = createTestApp({ config, clock });
      const owner = await createTestUser();
      const otherUser = await createTestUser();
      const family = await sessions.createSessionFamily({ userId: owner._id });
      const { token } = await tokens.signAccessToken({
        userId: otherUser._id.toString(),
        tokenFamilyId: family.tokenFamilyId,
      });

      const response = await request(testApp)
        .get("/protected")
        .set("Cookie", `${ACCESS_COOKIE_NAME}=${token}`);

      expectGenericUnauthenticated(response);
    });

    it("accepts tokens signed with the previous JWT secret during key rotation and rejects them once it is removed", async () => {
      const clock = createMutableClock();
      const previousSigner = createAccessTokenService({
        config: createAppConfig({
          JWT_ACCESS_SECRET: JWT_PREVIOUS_SECRET,
          JWT_ACCESS_PREVIOUS_SECRET: undefined,
        }),
        now: clock.now,
      });
      const currentConfig = createAppConfig();
      const { testApp, sessions } = createTestApp({
        config: currentConfig,
        clock,
      });
      const user = await createTestUser();
      const family = await sessions.createSessionFamily({ userId: user._id });
      const { token } = await previousSigner.signAccessToken({
        userId: user._id.toString(),
        tokenFamilyId: family.tokenFamilyId,
      });
      const cookie = `${ACCESS_COOKIE_NAME}=${token}`;

      const response = await request(testApp)
        .get("/protected")
        .set("Cookie", cookie);

      expect(response.status).toBe(200);
      expect(response.body.data.auth.user.id).toBe(user._id.toString());

      const { testApp: strictApp } = createTestApp({
        config: createAppConfig({ JWT_ACCESS_PREVIOUS_SECRET: undefined }),
        clock,
      });
      const strictResponse = await request(strictApp)
        .get("/protected")
        .set("Cookie", cookie);

      expectGenericUnauthenticated(strictResponse);
    });

    it("does not accept a CSRF token as an authentication credential", async () => {
      const clock = createMutableClock();
      const config = createAppConfig();
      const { testApp, sessions } = createTestApp({ config, clock });
      const user = await createTestUser();
      const family = await sessions.createSessionFamily({ userId: user._id });
      const csrfService = createCsrfService({ config, now: clock.now });
      const csrfToken = csrfService.generateToken(family.tokenFamilyId);

      const response = await request(testApp)
        .get("/protected")
        .set("Cookie", `${ACCESS_COOKIE_NAME}=${csrfToken}`)
        .set("X-CSRF-Token", csrfToken);

      expectGenericUnauthenticated(response);
      expect(JSON.stringify(response.body)).not.toContain(csrfToken);
    });

    it("attaches only safe user and session context and does not include password hashes", async () => {
      const clock = createMutableClock();
      const config = createAppConfig();
      const { testApp, tokens, sessions } = createTestApp({ config, clock });
      const fixture = await createAuthenticatedFixture({
        config,
        clock,
        tokens,
        sessions,
        userOverrides: {
          name: "Safe User",
          email: "safe-user@example.com",
          photoURL: "https://example.com/avatar.png",
          roles: [ROLES.CUSTOMER],
        },
      });

      const response = await request(testApp)
        .get("/protected")
        .set("Cookie", fixture.cookie);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        success: true,
        data: {
          auth: {
            user: {
              id: fixture.user._id.toString(),
              name: "Safe User",
              email: "safe-user@example.com",
              photoURL: "https://example.com/avatar.png",
              roles: ["customer"],
              status: "active",
            },
            session: {
              id: fixture.family.sessionId,
              userId: fixture.user._id.toString(),
              tokenFamilyId: fixture.family.tokenFamilyId,
              expiresAt: fixture.family.expiresAt.toISOString(),
            },
          },
          user: {
            id: fixture.user._id.toString(),
            name: "Safe User",
            email: "safe-user@example.com",
            photoURL: "https://example.com/avatar.png",
            roles: ["customer"],
            status: "active",
          },
        },
      });
      const serialized = JSON.stringify(response.body);
      expect(serialized).not.toContain("passwordHash");
      expect(serialized).not.toContain("stored-password-hash-not-for-output");
      expect(serialized).not.toContain("refreshTokenHash");
      expect(serialized).not.toContain(fixture.accessToken);
      expect(response.body.data.auth).not.toHaveProperty("accessToken");
      expect(response.body.data.auth).not.toHaveProperty("refreshToken");
    });

    it("loads current roles from MongoDB on every request and ignores role claims in the JWT", async () => {
      const clock = createMutableClock();
      const config = createAppConfig();
      const { testApp, tokens, sessions } = createTestApp({ config, clock });
      const user = await createTestUser({ roles: [ROLES.CUSTOMER] });
      const family = await sessions.createSessionFamily({ userId: user._id });
      const issuedAt = Math.floor(clock.current().getTime() / 1000);
      const secret = new TextEncoder().encode(config.JWT_ACCESS_SECRET);
      const tokenWithAdminRoleClaim = await new SignJWT({
        sid: family.tokenFamilyId,
        roles: [ROLES.ADMIN],
        permissions: ["*"],
      })
        .setProtectedHeader({ alg: "HS256", typ: "JWT" })
        .setSubject(user._id.toString())
        .setIssuer(config.JWT_ISSUER)
        .setAudience(config.JWT_AUDIENCE)
        .setIssuedAt(issuedAt)
        .setExpirationTime(issuedAt + 900)
        .sign(secret);
      const cookie = `${ACCESS_COOKIE_NAME}=${tokenWithAdminRoleClaim}`;

      const spoofedAdminResponse = await request(testApp)
        .get("/admin")
        .set("Cookie", cookie);
      expect(spoofedAdminResponse.status).toBe(403);
      expect(spoofedAdminResponse.body).toEqual({
        success: false,
        error: {
          code: "FORBIDDEN",
          message: "You do not have permission to perform this action.",
          requestId: TEST_REQUEST_ID,
        },
      });

      await User.updateOne(
        { _id: user._id },
        { $set: { roles: [ROLES.CUSTOMER, ROLES.ADMIN] } },
      );
      const promotedResponse = await request(testApp)
        .get("/admin")
        .set("Cookie", cookie);
      expect(promotedResponse.status).toBe(200);
      expect(promotedResponse.body).toEqual({
        success: true,
        data: { scope: "admin" },
      });

      await User.updateOne(
        { _id: user._id },
        { $set: { roles: [ROLES.CUSTOMER] } },
      );
      const demotedResponse = await request(testApp)
        .get("/admin")
        .set("Cookie", cookie);
      expect(demotedResponse.status).toBe(403);

      const refreshRoleResponse = await request(testApp)
        .get("/protected")
        .set("Cookie", cookie);
      expect(refreshRoleResponse.body.data.auth.user.roles).toEqual([
        "customer",
      ]);

      const freshToken = await tokens.signAccessToken({
        userId: user._id.toString(),
        tokenFamilyId: family.tokenFamilyId,
      });
      const freshRoleResponse = await request(testApp)
        .get("/protected")
        .set("Cookie", `${ACCESS_COOKIE_NAME}=${freshToken.token}`);
      expect(freshRoleResponse.body.data.auth.user.roles).toEqual(["customer"]);
    });

    it("reads the access cookie from a raw Cookie header without cookie-parser", async () => {
      const clock = createMutableClock();
      const config = createAppConfig();
      const { tokens, sessions } = createTestApp({ config, clock });
      const { testApp } = createTestApp({
        config,
        clock,
        tokens,
        sessions,
        includeCookieParser: false,
      });
      const fixture = await createAuthenticatedFixture({
        config,
        clock,
        tokens,
        sessions,
      });

      const response = await request(testApp)
        .get("/protected")
        .set("Cookie", `noise=1; ${fixture.cookie}; other=2`);

      expect(response.status).toBe(200);
      expect(response.body.data.auth.user.id).toBe(fixture.user._id.toString());
    });

    it("does not leak internal service errors and returns a generic authentication failure", async () => {
      const clock = createMutableClock();
      const config = createAppConfig();
      const tokens = createAccessTokenService({ config, now: clock.now });
      const sessionService = {
        authenticateSession: vi
          .fn()
          .mockRejectedValue(
            new Error(
              "MongoServerError: internal database host and query secret details",
            ),
          ),
      };
      const { testApp } = createTestApp({
        config,
        clock,
        accessTokenService: tokens,
        sessionService,
      });
      const family = {
        tokenFamilyId: "family-internal-error",
      };
      const { token } = await tokens.signAccessToken({
        userId: newObjectId().toString(),
        tokenFamilyId: family.tokenFamilyId,
      });

      const response = await request(testApp)
        .get("/protected")
        .set("Cookie", `${ACCESS_COOKIE_NAME}=${token}`);

      expectGenericUnauthenticated(response);
      expect(JSON.stringify(response.body)).not.toContain("MongoServerError");
      expect(JSON.stringify(response.body)).not.toContain("internal database");
      expect(JSON.stringify(response.body)).not.toContain("query secret");
    });
  });

  describe("authorizeRole middleware", () => {
    it("allows an authenticated user with a matching role and denies insufficient roles", async () => {
      const clock = createMutableClock();
      const config = createAppConfig();
      const { testApp, tokens, sessions } = createTestApp({ config, clock });
      const customer = await createAuthenticatedFixture({
        config,
        clock,
        tokens,
        sessions,
        userOverrides: { roles: [ROLES.CUSTOMER] },
      });
      const admin = await createAuthenticatedFixture({
        config,
        clock,
        tokens,
        sessions,
        userOverrides: { roles: [ROLES.ADMIN] },
      });

      const customerAllowed = await request(testApp)
        .get("/customer-or-manager")
        .set("Cookie", customer.cookie);
      expect(customerAllowed.status).toBe(200);
      expect(customerAllowed.body).toEqual({
        success: true,
        data: { scope: "multi" },
      });

      const adminDeniedMulti = await request(testApp)
        .get("/customer-or-manager")
        .set("Cookie", admin.cookie);
      expect(adminDeniedMulti.status).toBe(403);
      expect(adminDeniedMulti.body).toEqual({
        success: false,
        error: {
          code: "FORBIDDEN",
          message: "You do not have permission to perform this action.",
          requestId: TEST_REQUEST_ID,
        },
      });

      const adminAllowed = await request(testApp)
        .get("/admin")
        .set("Cookie", admin.cookie);
      expect(adminAllowed.status).toBe(200);

      const customerDenied = await request(testApp)
        .get("/admin")
        .set("Cookie", customer.cookie);
      expect(customerDenied.status).toBe(403);
      expect(customerDenied.body).toEqual({
        success: false,
        error: {
          code: "FORBIDDEN",
          message: "You do not have permission to perform this action.",
          requestId: TEST_REQUEST_ID,
        },
      });
    });

    it("supports users with multiple roles and preserves customer with store_manager", async () => {
      const clock = createMutableClock();
      const config = createAppConfig();
      const { testApp, tokens, sessions } = createTestApp({ config, clock });
      const managerFixture = await createAuthenticatedFixture({
        config,
        clock,
        tokens,
        sessions,
        userOverrides: {
          roles: [ROLES.CUSTOMER, ROLES.STORE_MANAGER],
        },
      });

      const managerResponse = await request(testApp)
        .get("/customer-or-manager")
        .set("Cookie", managerFixture.cookie);
      expect(managerResponse.status).toBe(200);

      const adminResponse = await request(testApp)
        .get("/admin")
        .set("Cookie", managerFixture.cookie);
      expect(adminResponse.status).toBe(403);
    });

    it("rejects missing authentication with 401 rather than 403", async () => {
      const { testApp } = createTestApp({ config: baseConfig });

      const response = await request(testApp).get("/role-without-authenticate");

      expectGenericUnauthenticated(response);
    });

    it("validates allowed role arguments when the middleware is created", () => {
      expect(() => authorizeRole()).toThrow(TypeError);
      expect(() => authorizeRole("owner")).toThrow(TypeError);
      expect(() => authorizeRole(ROLES.CUSTOMER, "store-manager")).toThrow(
        TypeError,
      );
      expect(typeof authorizeRole(ROLES.ADMIN)).toBe("function");
      expect(
        typeof authorizeRole(ROLES.CUSTOMER, ROLES.STORE_MANAGER, ROLES.ADMIN),
      ).toBe("function");
    });
  });
});
