// server/tests/auth-routes.test.js
import argon2 from "argon2";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose from "mongoose";
import pino from "pino";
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
import { createApp } from "../src/app.js";
import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import { loadEnv } from "../src/config/env.js";
import { runInTransaction } from "../src/config/transactions.js";
import { AuthSession } from "../src/models/auth-session.model.js";
import { User } from "../src/models/user.model.js";
import { createAccessTokenService } from "../src/services/access-token.service.js";
import { createCsrfService } from "../src/services/csrf.service.js";
import { createSessionService } from "../src/services/session.service.js";
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
} from "../src/shared/cookies.js";
import { hashRefreshToken } from "../src/shared/refresh-token.js";
import { ROLES } from "../src/shared/roles.js";

const TEST_DATABASE_NAME = "greenbasket_stage34_auth_routes_test";
const MEMORY_SERVER_BINARY_VERSION = "7.0.14";
const JWT_ACCESS_SECRET = "stage34-auth-access-signing-secret-000000000001";
const CSRF_SECRET = "stage34-auth-csrf-signing-secret-0000000000002";
const DEFAULT_PASSWORD = "GreenBasket1";
const GENEROUS_RATE_LIMITS = Object.freeze({
  AUTH_RATE_LIMIT_REGISTER_WINDOW_SECONDS: "60",
  AUTH_RATE_LIMIT_REGISTER_MAX: "1000",
  AUTH_RATE_LIMIT_LOGIN_WINDOW_SECONDS: "60",
  AUTH_RATE_LIMIT_LOGIN_MAX: "1000",
  AUTH_RATE_LIMIT_REFRESH_WINDOW_SECONDS: "60",
  AUTH_RATE_LIMIT_REFRESH_MAX: "1000",
  AUTH_RATE_LIMIT_LOGOUT_WINDOW_SECONDS: "60",
  AUTH_RATE_LIMIT_LOGOUT_MAX: "1000",
  AUTH_RATE_LIMIT_LOGOUT_ALL_WINDOW_SECONDS: "60",
  AUTH_RATE_LIMIT_LOGOUT_ALL_MAX: "1000",
  AUTH_RATE_LIMIT_ME_WINDOW_SECONDS: "60",
  AUTH_RATE_LIMIT_ME_MAX: "1000",
});
const TEST_LOGGER = Object.freeze({
  info() {},
  warn() {},
  error() {},
});

function createSilentLogger() {
  return pino({ level: "silent" });
}

function createCapturingLogger() {
  const lines = [];

  return {
    logger: pino(
      { level: "info", base: null },
      {
        write(chunk) {
          lines.push(String(chunk));
        },
      },
    ),
    lines,
    text() {
      return lines.join("");
    },
    records() {
      return lines.flatMap((line) =>
        line
          .split("\n")
          .filter(Boolean)
          .map((entry) => JSON.parse(entry)),
      );
    },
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

function createTestConfig(overrides = {}) {
  return loadEnv({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    MONGODB_URI: replSet.getUri(),
    MONGODB_DB_NAME: TEST_DATABASE_NAME,
    MONGODB_SERVER_SELECTION_TIMEOUT_MS: "5000",
    MONGODB_MAX_POOL_SIZE: "10",
    MONGODB_MIN_POOL_SIZE: "1",
    JWT_ACCESS_SECRET,
    CSRF_SECRET,
    COOKIE_SECURE: "true",
    COOKIE_SAME_SITE: "lax",
    ...GENEROUS_RATE_LIMITS,
    ...overrides,
  });
}

function buildAuthApp({
  config = baseConfig,
  clock,
  logger = createSilentLogger(),
  sessionService,
  accessTokenService,
  csrfService,
  rateLimiters,
} = {}) {
  const now = clock?.now;
  const sessions =
    sessionService ?? createSessionService({ config, now, logger });
  const tokens =
    accessTokenService ?? createAccessTokenService({ config, now });
  const csrf = csrfService ?? createCsrfService({ config, now });

  return createApp({
    config,
    logger,
    authOptions: {
      now,
      sessionService: sessions,
      accessTokenService: tokens,
      csrfService: csrf,
      rateLimiters,
    },
  });
}

function newEmail(label = "user") {
  return `${label}-${new mongoose.Types.ObjectId().toString()}@example.com`;
}

function setCookieHeaders(response) {
  const header = response.headers["set-cookie"];
  if (!header) {
    return [];
  }

  return Array.isArray(header) ? header : [header];
}

function findSetCookie(response, name) {
  return setCookieHeaders(response).find((cookie) =>
    cookie.startsWith(`${name}=`),
  );
}

function cookieValue(setCookieHeader) {
  const pair = setCookieHeader.split(";", 1)[0];
  return pair.slice(pair.indexOf("=") + 1);
}

function cookiePair(response, name) {
  const header = findSetCookie(response, name);
  if (!header) {
    throw new Error(`Expected a ${name} cookie in the response.`);
  }

  return `${name}=${cookieValue(header)}`;
}

function authCookieHeader(response) {
  return [
    cookiePair(response, ACCESS_COOKIE_NAME),
    cookiePair(response, REFRESH_COOKIE_NAME),
  ].join("; ");
}

function refreshCookieHeader(response) {
  return cookiePair(response, REFRESH_COOKIE_NAME);
}

function accessCookieHeader(response) {
  return cookiePair(response, ACCESS_COOKIE_NAME);
}

function expectNoSetCookie(response) {
  expect(response.headers["set-cookie"]).toBeUndefined();
}

function expectNoStore(response) {
  expect(response.headers["cache-control"]).toBe("no-store");
}

function expectCookieAttributes(
  response,
  { accessMaxAge = 900, refreshMaxAge = 604800, secure = true } = {},
) {
  const cookies = setCookieHeaders(response);
  expect(cookies).toHaveLength(2);

  const accessCookie = findSetCookie(response, ACCESS_COOKIE_NAME);
  const refreshCookie = findSetCookie(response, REFRESH_COOKIE_NAME);
  expect(accessCookie).toBeDefined();
  expect(refreshCookie).toBeDefined();

  expect(accessCookie).toContain(`Max-Age=${accessMaxAge}`);
  expect(accessCookie).toContain("Path=/");
  expect(accessCookie).toContain("HttpOnly");
  expect(accessCookie).toContain("SameSite=Lax");
  expect(refreshCookie).toContain(`Max-Age=${refreshMaxAge}`);
  expect(refreshCookie).toContain("Path=/api/v1/auth");
  expect(refreshCookie).toContain("HttpOnly");
  expect(refreshCookie).toContain("SameSite=Lax");

  for (const cookie of [accessCookie, refreshCookie]) {
    if (secure) {
      expect(cookie).toContain("Secure");
    } else {
      expect(cookie).not.toContain("Secure");
    }

    expect(cookie.toLowerCase()).not.toContain("domain=");
  }
}

function expectClearedAuthCookies(response) {
  const cookies = setCookieHeaders(response);
  expect(cookies).toHaveLength(2);

  for (const [name, path] of [
    [ACCESS_COOKIE_NAME, "/"],
    [REFRESH_COOKIE_NAME, "/api/v1/auth"],
  ]) {
    const cookie = findSetCookie(response, name);
    expect(cookie).toBeDefined();
    expect(cookie).toContain(`${name}=;`);
    expect(cookie).toContain("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
    expect(cookie).toContain(`Path=${path}`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie.toLowerCase()).not.toContain("domain=");
  }
}

function expectSafeSessionResponse(response, status = 200) {
  expect(response.status).toBe(status);
  expectNoStore(response);
  expect(response.body.success).toBe(true);
  expect(Object.keys(response.body.data).sort()).toEqual([
    "csrfToken",
    "refreshCsrfToken",
    "user",
  ]);
  expect(Object.keys(response.body.data.user).sort()).toEqual([
    "email",
    "id",
    "name",
    "photoURL",
    "roles",
    "status",
  ]);
  expect(Object.keys(response.body.data.user)).not.toContain("passwordHash");

  const serializedBody = JSON.stringify(response.body);
  for (const forbidden of [
    "passwordHash",
    "password",
    "accessToken",
    "refreshToken",
    "_id",
    "tokenFamilyId",
    "sessionId",
    "JWT_ACCESS_SECRET",
    "CSRF_SECRET",
  ]) {
    expect(serializedBody).not.toContain(forbidden);
  }
}

function expectGenericError(
  response,
  { status, code, message, noCookies = true, noStore = true },
) {
  expect(response.status).toBe(status);
  if (noStore) {
    expectNoStore(response);
  }
  if (noCookies) {
    expectNoSetCookie(response);
  }
  const expectedError = {
    code,
    message,
    requestId: expect.stringMatching(/^req_[0-9a-f-]{36}$/),
  };

  if (response.body?.error && "details" in response.body.error) {
    expectedError.details = expect.any(Array);
  }

  expect(response.body).toEqual({
    success: false,
    error: expectedError,
  });
}

async function registerUser(app, overrides = {}) {
  const payload = {
    name: "Ayesha Rahman",
    email: newEmail("ayesha"),
    password: DEFAULT_PASSWORD,
    photoURL: "https://cdn.example.com/avatar.png",
    ...overrides,
  };
  const response = await request(app)
    .post("/api/v1/auth/register")
    .send(payload);

  return { response, payload };
}

function extractSession(response, payload = {}) {
  return {
    response,
    payload,
    cookies: authCookieHeader(response),
    accessCookie: accessCookieHeader(response),
    refreshCookie: refreshCookieHeader(response),
    accessTokenValue: cookieValue(findSetCookie(response, ACCESS_COOKIE_NAME)),
    refreshTokenValue: cookieValue(
      findSetCookie(response, REFRESH_COOKIE_NAME),
    ),
    data: response.body.data,
    userId: response.body.data.user.id,
  };
}

async function registerSuccessfully(app, overrides = {}) {
  const { response, payload } = await registerUser(app, overrides);
  expectSafeSessionResponse(response, 201);
  expectCookieAttributes(response);

  return extractSession(response, payload);
}

async function loginSuccessfully(app, { email, password = DEFAULT_PASSWORD }) {
  const response = await request(app)
    .post("/api/v1/auth/login")
    .send({ email, password });
  expectSafeSessionResponse(response, 200);
  expectCookieAttributes(response);

  return extractSession(response, { email, password });
}

async function createStoredUser({
  email = newEmail("stored"),
  password = DEFAULT_PASSWORD,
  status = "active",
  roles = [ROLES.CUSTOMER],
  passwordHash = null,
  name = "Stored User",
} = {}) {
  const user = await User.create({
    name,
    email,
    roles,
    status,
    passwordHash:
      passwordHash ?? (password ? await argon2.hash(password) : undefined),
  });

  return { user, email, password };
}

let replSet;
let baseConfig;

describe("authentication HTTP routes", () => {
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

    baseConfig = createTestConfig();

    await connectDatabase(baseConfig, { logger: TEST_LOGGER });
    await Promise.all([AuthSession.init(), User.init()]);
  }, 180_000);

  afterEach(async () => {
    await Promise.all([
      AuthSession.collection.deleteMany({}),
      User.collection.deleteMany({}),
    ]);
  });

  afterAll(async () => {
    await disconnectDatabase({ logger: TEST_LOGGER });
    await replSet?.stop();
  });

  describe("customer registration", () => {
    it("creates a customer, hashes the password, sets secure cookies, and auto-logs in", async () => {
      const app = buildAuthApp();
      const { response, payload } = await registerUser(app, {
        name: "  Ayesha Rahman  ",
        email: "  AYESHA.EXAMPLE@Example.COM ",
      });

      expectSafeSessionResponse(response, 201);
      expectCookieAttributes(response);
      expect(response.body.data.user).toMatchObject({
        name: "Ayesha Rahman",
        email: "ayesha.example@example.com",
        photoURL: "https://cdn.example.com/avatar.png",
        roles: ["customer"],
        status: "active",
      });

      const stored = await User.findById(response.body.data.user.id)
        .select("+passwordHash")
        .lean();
      expect(stored).not.toBeNull();
      expect(stored).toMatchObject({
        name: "Ayesha Rahman",
        email: "ayesha.example@example.com",
        roles: ["customer"],
        status: "active",
        photoURL: "https://cdn.example.com/avatar.png",
        emailVerifiedAt: null,
      });
      expect(stored.passwordHash).not.toBe(payload.password);
      expect(stored.passwordHash).toMatch(/^\$argon2id\$/);
      expect(await argon2.verify(stored.passwordHash, payload.password)).toBe(
        true,
      );

      const normalQuery = await User.findById(
        response.body.data.user.id,
      ).lean();
      expect(normalQuery).not.toHaveProperty("passwordHash");

      const sessions = await AuthSession.find({ userId: stored._id }).lean();
      expect(sessions).toHaveLength(1);
      expect(sessions[0]).toMatchObject({
        revokedAt: null,
        revokedReason: null,
      });
      expect(sessions[0].refreshTokenHash).toBe(
        hashRefreshToken(
          cookieValue(findSetCookie(response, REFRESH_COOKIE_NAME)),
        ),
      );

      const serialized = JSON.stringify({
        body: response.body,
        headers: response.headers,
      });
      expect(serialized).not.toContain(payload.password);
      expect(serialized).not.toContain(stored.passwordHash);
      expect(serialized).not.toContain(JWT_ACCESS_SECRET);
      expect(serialized).not.toContain(CSRF_SECRET);

      const meResponse = await request(app)
        .get("/api/v1/auth/me")
        .set("Cookie", accessCookieHeader(response));
      expect(meResponse.status).toBe(200);
      expect(meResponse.body.data.user).toMatchObject({
        id: response.body.data.user.id,
        email: "ayesha.example@example.com",
        roles: ["customer"],
      });
    });

    it.each([
      ["role", { role: "admin" }],
      ["roles", { roles: ["admin"] }],
      ["status", { status: "suspended" }],
      ["user id", { _id: new mongoose.Types.ObjectId().toString() }],
      ["account verification", { emailVerifiedAt: new Date().toISOString() }],
      ["unknown field", { admin: true }],
    ])(
      "rejects client-supplied %s without creating an account",
      async (_label, extraFields) => {
        const app = buildAuthApp();
        const { response } = await registerUser(app, extraFields);

        expectGenericError(response, {
          status: 400,
          code: "VALIDATION_ERROR",
          message: "The request could not be processed.",
        });
        expect(response.body.error.details).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              field: expect.any(String),
              message: expect.any(String),
            }),
          ]),
        );
        expect(await User.countDocuments()).toBe(0);
        expect(await AuthSession.countDocuments()).toBe(0);
      },
    );

    it("rejects malformed registration input without echoing submitted values", async () => {
      const app = buildAuthApp();
      const invalidPayloads = [
        {
          name: "",
          email: newEmail("noname"),
          password: DEFAULT_PASSWORD,
        },
        {
          name: "Valid Name",
          email: "not-an-email",
          password: DEFAULT_PASSWORD,
        },
        {
          name: "Valid Name",
          email: newEmail("weak"),
          password: "lowercase1",
        },
        {
          name: "Valid Name",
          email: newEmail("photo"),
          password: DEFAULT_PASSWORD,
          photoURL: "javascript:alert(1)",
        },
        {
          name: "Valid Name",
          email: newEmail("short"),
          password: "Aa1",
        },
      ];

      for (const payload of invalidPayloads) {
        const response = await request(app)
          .post("/api/v1/auth/register")
          .send(payload);
        expectGenericError(response, {
          status: 400,
          code: "VALIDATION_ERROR",
          message: "The request could not be processed.",
        });
        expect(response.body.error.details.length).toBeGreaterThan(0);
        const serialized = JSON.stringify(response.body);
        expect(serialized).not.toContain(payload.password);
        expect(serialized).not.toContain("javascript:");
      }

      const arrayResponse = await request(app)
        .post("/api/v1/auth/register")
        .send([]);
      expectGenericError(arrayResponse, {
        status: 400,
        code: "VALIDATION_ERROR",
        message: "The request could not be processed.",
      });

      const pollutionResponse = await request(app)
        .post("/api/v1/auth/register")
        .set("Content-Type", "application/json")
        .send(
          `{"name":"Polluter","email":"${newEmail("pollute")}","password":"${DEFAULT_PASSWORD}","__proto__":{"role":"admin"}}`,
        );
      expectGenericError(pollutionResponse, {
        status: 400,
        code: "VALIDATION_ERROR",
        message: "The request could not be processed.",
      });
      expect(await User.countDocuments()).toBe(0);
      expect(await AuthSession.countDocuments()).toBe(0);
    });

    it("returns a generic conflict for duplicate emails without setting cookies", async () => {
      const app = buildAuthApp();
      const email = newEmail("duplicate");
      await registerSuccessfully(app, { email });

      const duplicateResponse = await request(app)
        .post("/api/v1/auth/register")
        .send({
          name: "Another Name",
          email: email.toUpperCase(),
          password: "AnotherPassword1",
        });

      expectGenericError(duplicateResponse, {
        status: 409,
        code: "CONFLICT",
        message: "Registration could not be completed.",
      });
      expect(await User.countDocuments()).toBe(1);
      expect(await AuthSession.countDocuments()).toBe(1);

      const loginResponse = await request(app)
        .post("/api/v1/auth/login")
        .send({ email, password: DEFAULT_PASSWORD });
      expectSafeSessionResponse(loginResponse, 200);
    });
  });

  describe("email and password login", () => {
    it("logs in with a normalized email and a newly issued session family", async () => {
      const app = buildAuthApp();
      const email = newEmail("login");
      await createStoredUser({ email, name: "Karim Ahmed" });

      const response = await request(app)
        .post("/api/v1/auth/login")
        .send({
          email: `  ${email.toUpperCase()} `,
          password: DEFAULT_PASSWORD,
        });

      expectSafeSessionResponse(response, 200);
      expectCookieAttributes(response);
      expect(response.body.data.user).toMatchObject({
        name: "Karim Ahmed",
        email,
        roles: ["customer"],
        status: "active",
      });

      const stored = await User.findOne({ email })
        .select("+passwordHash")
        .lean();
      const serialized = JSON.stringify({
        body: response.body,
        headers: response.headers,
      });
      expect(serialized).not.toContain(DEFAULT_PASSWORD);
      expect(serialized).not.toContain(stored.passwordHash);

      const sessions = await AuthSession.find({ userId: stored._id }).lean();
      expect(sessions).toHaveLength(1);
      expect(sessions[0].refreshTokenHash).toBe(
        hashRefreshToken(
          cookieValue(findSetCookie(response, REFRESH_COOKIE_NAME)),
        ),
      );
    });

    it("returns indistinguishable generic failures for unknown, wrong-password, passwordless, and inactive accounts", async () => {
      const app = buildAuthApp();
      const active = await createStoredUser({
        email: newEmail("active"),
        password: "CorrectPassword1",
      });
      const passwordless = await createStoredUser({
        email: newEmail("passwordless"),
        password: null,
        passwordHash: null,
      });
      const inactive = await createStoredUser({
        email: newEmail("inactive"),
        password: "InactivePassword1",
        status: "inactive",
      });
      const suspended = await createStoredUser({
        email: newEmail("suspended"),
        password: "SuspendedPassword1",
        status: "suspended",
      });

      const attempts = [
        { email: newEmail("unknown"), password: "CorrectPassword1" },
        { email: active.email, password: "WrongPassword1" },
        { email: passwordless.email, password: "CorrectPassword1" },
        { email: inactive.email, password: "InactivePassword1" },
        { email: suspended.email, password: "SuspendedPassword1" },
      ];
      const responses = [];

      for (const attempt of attempts) {
        const response = await request(app)
          .post("/api/v1/auth/login")
          .send(attempt);
        expectGenericError(response, {
          status: 401,
          code: "INVALID_CREDENTIALS",
          message: "Invalid email or password.",
        });
        expect(Object.keys(response.body.error).sort()).toEqual([
          "code",
          "message",
          "requestId",
        ]);
        const serialized = JSON.stringify(response.body);
        expect(serialized).not.toContain(attempt.password);
        expect(serialized).not.toContain(attempt.email);
        responses.push(response);
      }

      expect(new Set(responses.map((response) => response.status)).size).toBe(
        1,
      );
      expect(
        new Set(responses.map((response) => response.body.error.message)).size,
      ).toBe(1);
      expect(
        new Set(responses.map((response) => response.body.error.code)).size,
      ).toBe(1);
      expect(await AuthSession.countDocuments()).toBe(0);
    });

    it("performs one Argon2id verification for every login failure, using an identical dummy hash for unknown and passwordless accounts", async () => {
      const app = buildAuthApp();
      const active = await createStoredUser({
        email: newEmail("timing-active"),
        password: "ActivePassword1",
      });
      const passwordless = await createStoredUser({
        email: newEmail("timing-passwordless"),
        password: null,
        passwordHash: null,
      });
      const stored = await User.findById(active.user._id)
        .select("+passwordHash")
        .lean();
      const verifySpy = vi.spyOn(argon2, "verify");
      const attempts = [
        { email: newEmail("timing-unknown"), password: "UnknownPassword1" },
        { email: active.email, password: "WrongPassword1" },
        { email: passwordless.email, password: "Passwordless1" },
      ];
      const verifiedHashes = [];

      for (const attempt of attempts) {
        verifySpy.mockClear();
        const response = await request(app)
          .post("/api/v1/auth/login")
          .send(attempt);
        expectGenericError(response, {
          status: 401,
          code: "INVALID_CREDENTIALS",
          message: "Invalid email or password.",
        });

        expect(verifySpy).toHaveBeenCalledTimes(1);
        const [verifiedHash, verifiedPassword] = verifySpy.mock.calls[0];
        expect(verifiedHash).toMatch(/^\$argon2id\$/);
        expect(verifiedPassword).toBe(attempt.password);
        verifiedHashes.push(verifiedHash);
      }

      expect(verifiedHashes[0]).toBe(verifiedHashes[2]);
      expect(verifiedHashes[0]).not.toBe(stored.passwordHash);
      expect(verifiedHashes[1]).toBe(stored.passwordHash);
      expect(await AuthSession.countDocuments()).toBe(0);
    });

    it("rehashes a valid password hash with outdated parameters on login", async () => {
      const app = buildAuthApp();
      const email = newEmail("rehash");
      const oldHash = await argon2.hash(DEFAULT_PASSWORD, {
        type: argon2.argon2id,
        memoryCost: 4096,
        timeCost: 1,
        parallelism: 1,
        hashLength: 32,
      });
      const { user } = await createStoredUser({
        email,
        password: null,
        passwordHash: oldHash,
      });

      const response = await request(app)
        .post("/api/v1/auth/login")
        .send({ email, password: DEFAULT_PASSWORD });

      expectSafeSessionResponse(response, 200);
      const updated = await User.findById(user._id)
        .select("+passwordHash")
        .lean();
      expect(updated.passwordHash).not.toBe(oldHash);
      expect(await argon2.verify(updated.passwordHash, DEFAULT_PASSWORD)).toBe(
        true,
      );
      expect(JSON.stringify(response.body)).not.toContain(updated.passwordHash);
    });

    it("rejects invalid login bodies before credential verification", async () => {
      const app = buildAuthApp();
      const attempts = [
        { email: "not-an-email", password: DEFAULT_PASSWORD },
        { email: newEmail("short"), password: "" },
        { email: newEmail("long"), password: `Aa${"x".repeat(128)}` },
        { email: newEmail("extra"), password: DEFAULT_PASSWORD, role: "admin" },
      ];

      for (const attempt of attempts) {
        const response = await request(app)
          .post("/api/v1/auth/login")
          .send(attempt);
        expectGenericError(response, {
          status: 400,
          code: "VALIDATION_ERROR",
          message: "The request could not be processed.",
        });
        const serialized = JSON.stringify(response.body);
        if (attempt.password.length > 0) {
          expect(serialized).not.toContain(attempt.password);
        }
        expect(serialized).not.toContain("admin");
      }

      const missingBodyResponse = await request(app).post("/api/v1/auth/login");
      expectGenericError(missingBodyResponse, {
        status: 400,
        code: "VALIDATION_ERROR",
        message: "The request could not be processed.",
      });
      expect(await AuthSession.countDocuments()).toBe(0);
    });
  });

  describe("refresh-token rotation", () => {
    it("rotates the refresh token, preserves absolute expiry, and replaces both cookies", async () => {
      const app = buildAuthApp();
      const registered = await registerSuccessfully(app);
      const originalSession = await AuthSession.findOne({
        userId: registered.userId,
      }).lean();

      const response = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", registered.refreshCookie)
        .set("X-CSRF-Token", registered.data.refreshCsrfToken);

      expectSafeSessionResponse(response, 200);
      expectCookieAttributes(response);
      expect(response.body.data.user).toMatchObject({
        id: registered.userId,
        email: registered.payload.email,
        roles: ["customer"],
      });
      expect(response.body.data.csrfToken).not.toBe(registered.data.csrfToken);
      expect(response.body.data.refreshCsrfToken).not.toBe(
        registered.data.refreshCsrfToken,
      );

      const rotated = extractSession(response);
      expect(rotated.accessTokenValue).toMatch(
        /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/,
      );
      expect(rotated.refreshTokenValue).not.toBe(registered.refreshTokenValue);

      const sessions = await AuthSession.find({
        tokenFamilyId: originalSession.tokenFamilyId,
      }).lean();
      expect(sessions).toHaveLength(2);
      const previous = sessions.find(
        (session) => String(session._id) === String(originalSession._id),
      );
      const replacement = sessions.find(
        (session) => String(session._id) !== String(originalSession._id),
      );
      expect(previous).toMatchObject({
        revokedReason: "rotated",
        expiresAt: originalSession.expiresAt,
      });
      expect(String(previous.replacedBySessionId)).toBe(
        String(replacement._id),
      );
      expect(replacement).toMatchObject({
        userId: originalSession.userId,
        tokenFamilyId: originalSession.tokenFamilyId,
        expiresAt: originalSession.expiresAt,
        revokedAt: null,
        revokedReason: null,
      });
      expect(replacement.refreshTokenHash).toBe(
        hashRefreshToken(rotated.refreshTokenValue),
      );

      const serializedBody = JSON.stringify(response.body);
      expect(serializedBody).not.toContain(rotated.accessTokenValue);
      expect(serializedBody).not.toContain(rotated.refreshTokenValue);
      expect(serializedBody).not.toContain(registered.refreshTokenValue);

      const meResponse = await request(app)
        .get("/api/v1/auth/me")
        .set("Cookie", rotated.accessCookie);
      expect(meResponse.status).toBe(200);
      expect(meResponse.body.data.user.id).toBe(registered.userId);
    });

    it("keeps a 15-minute ordinary CSRF token while allowing refresh with the refresh-purpose token after access expiry", async () => {
      const clock = createMutableClock();
      const app = buildAuthApp({ clock });
      const registered = await registerSuccessfully(app);
      const originalSession = await AuthSession.findOne({
        userId: registered.userId,
      }).lean();

      clock.advanceSeconds(901);

      const csrfService = createCsrfService({
        config: baseConfig,
        now: clock.now,
      });
      expect(
        csrfService.verifyToken(
          registered.data.csrfToken,
          originalSession.tokenFamilyId,
        ),
      ).toEqual({ valid: false });
      expect(
        csrfService.verifyRefreshToken(
          registered.data.refreshCsrfToken,
          originalSession.tokenFamilyId,
        ),
      ).toMatchObject({ valid: true });

      const expiredAccessResponse = await request(app)
        .get("/api/v1/auth/me")
        .set("Cookie", registered.accessCookie);
      expectGenericError(expiredAccessResponse, {
        status: 401,
        code: "UNAUTHENTICATED",
        message: "Authentication is required.",
      });

      const ordinaryCsrfResponse = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", registered.refreshCookie)
        .set("X-CSRF-Token", registered.data.csrfToken);
      expectGenericError(ordinaryCsrfResponse, {
        status: 403,
        code: "FORBIDDEN",
        message: "You do not have permission to perform this action.",
      });
      expect(
        await AuthSession.countDocuments({
          tokenFamilyId: originalSession.tokenFamilyId,
          revokedAt: null,
        }),
      ).toBe(1);

      const refreshResponse = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", registered.refreshCookie)
        .set("X-CSRF-Token", registered.data.refreshCsrfToken);
      expectSafeSessionResponse(refreshResponse, 200);
      expectCookieAttributes(refreshResponse, {
        accessMaxAge: 900,
        refreshMaxAge: 604800 - 901,
      });
      expect(
        await AuthSession.countDocuments({
          tokenFamilyId: originalSession.tokenFamilyId,
          revokedAt: null,
        }),
      ).toBe(1);
    });

    it("rejects missing, misplaced, malformed, or wrong-purpose CSRF tokens without mutating state", async () => {
      const app = buildAuthApp();
      const registered = await registerSuccessfully(app);
      const originalSession = await AuthSession.findOne({
        userId: registered.userId,
      }).lean();

      const attempts = [
        () =>
          request(app)
            .post("/api/v1/auth/refresh")
            .set("Cookie", registered.refreshCookie),
        () =>
          request(app)
            .post("/api/v1/auth/refresh")
            .set("Cookie", registered.refreshCookie)
            .set("X-CSRF-Token", registered.data.csrfToken),
        () =>
          request(app)
            .post("/api/v1/auth/refresh")
            .set("Cookie", registered.refreshCookie)
            .set("X-CSRF-Token", "not-a-token"),
        () =>
          request(app)
            .post(
              `/api/v1/auth/refresh?csrfToken=${encodeURIComponent(registered.data.refreshCsrfToken)}`,
            )
            .set("Cookie", registered.refreshCookie),
        () =>
          request(app)
            .post("/api/v1/auth/refresh")
            .set("Cookie", registered.refreshCookie)
            .send({ csrfToken: registered.data.refreshCsrfToken }),
      ];

      for (const makeRequest of attempts) {
        const response = await makeRequest();
        expectGenericError(response, {
          status: 403,
          code: "FORBIDDEN",
          message: "You do not have permission to perform this action.",
        });
        expect(JSON.stringify(response.body)).not.toContain(
          registered.data.refreshCsrfToken,
        );
      }

      expect(
        await AuthSession.countDocuments({
          tokenFamilyId: originalSession.tokenFamilyId,
        }),
      ).toBe(1);
      expect(
        await AuthSession.findById(originalSession._id).lean(),
      ).toMatchObject({ revokedAt: null, revokedReason: null });

      const validResponse = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", registered.refreshCookie)
        .set("X-CSRF-Token", registered.data.refreshCsrfToken);
      expectSafeSessionResponse(validResponse, 200);
    });

    it("rejects a valid CSRF token from another session family without revoking or rotating either family", async () => {
      const app = buildAuthApp();
      const first = await registerSuccessfully(app);
      const second = await registerSuccessfully(app);

      const mismatchResponse = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", first.refreshCookie)
        .set("X-CSRF-Token", second.data.refreshCsrfToken);
      expectGenericError(mismatchResponse, {
        status: 403,
        code: "FORBIDDEN",
        message: "You do not have permission to perform this action.",
      });

      expect(await AuthSession.countDocuments({ revokedAt: null })).toBe(2);
      expect(await AuthSession.countDocuments({ revokedReason: "reuse" })).toBe(
        0,
      );

      const firstRefresh = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", first.refreshCookie)
        .set("X-CSRF-Token", first.data.refreshCsrfToken);
      expectSafeSessionResponse(firstRefresh, 200);

      const secondRefresh = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", second.refreshCookie)
        .set("X-CSRF-Token", second.data.refreshCsrfToken);
      expectSafeSessionResponse(secondRefresh, 200);
      expect(await AuthSession.countDocuments({ revokedReason: "reuse" })).toBe(
        0,
      );
    });

    it("rejects missing or unknown refresh tokens without clearing cookies, while validating CSRF before reuse handling", async () => {
      const app = buildAuthApp();
      const registered = await registerSuccessfully(app);
      const originalSession = await AuthSession.findOne({
        userId: registered.userId,
      }).lean();

      const missingCookieResponse = await request(app)
        .post("/api/v1/auth/refresh")
        .set("X-CSRF-Token", registered.data.refreshCsrfToken);
      expectGenericError(missingCookieResponse, {
        status: 401,
        code: "UNAUTHENTICATED",
        message: "Authentication is required.",
      });

      const unknownCookieResponse = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", `${REFRESH_COOKIE_NAME}=${"A".repeat(43)}`)
        .set("X-CSRF-Token", registered.data.refreshCsrfToken);
      expectGenericError(unknownCookieResponse, {
        status: 401,
        code: "UNAUTHENTICATED",
        message: "Authentication is required.",
      });

      const invalidCsrfWithUnknownCookie = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", `${REFRESH_COOKIE_NAME}=${"B".repeat(43)}`)
        .set("X-CSRF-Token", "invalid");
      expectGenericError(invalidCsrfWithUnknownCookie, {
        status: 403,
        code: "FORBIDDEN",
        message: "You do not have permission to perform this action.",
      });

      expect(
        await AuthSession.findById(originalSession._id).lean(),
      ).toMatchObject({ revokedAt: null, revokedReason: null });

      const validResponse = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", registered.refreshCookie)
        .set("X-CSRF-Token", registered.data.refreshCsrfToken);
      expectSafeSessionResponse(validResponse, 200);
    });

    it("revokes only the affected family on refresh-token reuse and returns a generic 401", async () => {
      const app = buildAuthApp();
      const first = await registerSuccessfully(app);
      const second = await registerSuccessfully(app);
      const firstSession = await AuthSession.findOne({
        userId: first.userId,
      }).lean();

      const rotatedResponse = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", first.refreshCookie)
        .set("X-CSRF-Token", first.data.refreshCsrfToken);
      expectSafeSessionResponse(rotatedResponse, 200);
      const rotated = extractSession(rotatedResponse);

      const reuseResponse = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", first.refreshCookie)
        .set("X-CSRF-Token", first.data.refreshCsrfToken);
      expectGenericError(reuseResponse, {
        status: 401,
        code: "UNAUTHENTICATED",
        message: "Authentication is required.",
      });

      expect(
        await AuthSession.countDocuments({
          tokenFamilyId: firstSession.tokenFamilyId,
          revokedAt: null,
        }),
      ).toBe(0);
      expect(
        await AuthSession.countDocuments({
          tokenFamilyId: firstSession.tokenFamilyId,
          revokedReason: "reuse",
        }),
      ).toBe(1);

      const secondSession = await AuthSession.findOne({
        userId: second.userId,
      }).lean();
      expect(
        await AuthSession.findById(secondSession._id).lean(),
      ).toMatchObject({ revokedAt: null, revokedReason: null });

      const revokedAccessResponse = await request(app)
        .get("/api/v1/auth/me")
        .set("Cookie", rotated.accessCookie);
      expectGenericError(revokedAccessResponse, {
        status: 401,
        code: "UNAUTHENTICATED",
        message: "Authentication is required.",
      });

      const secondRefreshResponse = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", second.refreshCookie)
        .set("X-CSRF-Token", second.data.refreshCsrfToken);
      expectSafeSessionResponse(secondRefreshResponse, 200);
    });

    it("does not clear or replace cookies when refresh processing fails", async () => {
      const app = buildAuthApp();
      const registered = await registerSuccessfully(app);
      const originalSession = await AuthSession.findOne({
        userId: registered.userId,
      }).lean();
      const realSessionService = createSessionService({ config: baseConfig });
      const failingSessionService = {
        ...realSessionService,
        commitRefreshRotation: vi
          .fn()
          .mockRejectedValue(new Error("Simulated database failure")),
      };
      const failingApp = buildAuthApp({
        sessionService: failingSessionService,
      });

      const response = await request(failingApp)
        .post("/api/v1/auth/refresh")
        .set("Cookie", registered.refreshCookie)
        .set("X-CSRF-Token", registered.data.refreshCsrfToken);

      expectGenericError(response, {
        status: 503,
        code: "SERVICE_UNAVAILABLE",
        message: "The service is temporarily unavailable.",
      });
      expect(failingSessionService.commitRefreshRotation).toHaveBeenCalledTimes(
        1,
      );
      expect(
        await AuthSession.findById(originalSession._id).lean(),
      ).toMatchObject({ revokedAt: null, revokedReason: null });

      const recoveryResponse = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", registered.refreshCookie)
        .set("X-CSRF-Token", registered.data.refreshCsrfToken);
      expectSafeSessionResponse(recoveryResponse, 200);
    });

    it("rejects refresh for an inactive account without setting or clearing cookies and disables its sessions", async () => {
      const app = buildAuthApp();
      const registered = await registerSuccessfully(app);

      await User.updateOne(
        { _id: registered.userId },
        { $set: { status: "suspended" } },
      );

      const response = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", registered.refreshCookie)
        .set("X-CSRF-Token", registered.data.refreshCsrfToken);

      expectGenericError(response, {
        status: 401,
        code: "UNAUTHENTICATED",
        message: "Authentication is required.",
      });

      const sessions = await AuthSession.find({
        userId: registered.userId,
      }).lean();
      expect(sessions).toHaveLength(1);
      expect(sessions.every((session) => session.revokedAt !== null)).toBe(
        true,
      );
      expect(
        sessions.filter(
          (session) => session.revokedReason === "account_disabled",
        ),
      ).toHaveLength(1);
      expect(
        await AuthSession.countDocuments({
          userId: registered.userId,
          revokedAt: null,
        }),
      ).toBe(0);
    });
  });

  describe("logout and logout-all", () => {
    it("logs out only the current family and clears both cookies with matching attributes", async () => {
      const app = buildAuthApp();
      const email = newEmail("logout");
      const first = await registerSuccessfully(app, { email });
      const second = await loginSuccessfully(app, { email });
      const firstSession = await AuthSession.findOne({
        userId: first.userId,
        tokenFamilyId: await AuthSession.findOne({
          userId: first.userId,
          refreshTokenHash: hashRefreshToken(first.refreshTokenValue),
        }).then((session) => session.tokenFamilyId),
      }).lean();

      const response = await request(app)
        .post("/api/v1/auth/logout")
        .set("Cookie", first.accessCookie)
        .set("X-CSRF-Token", first.data.csrfToken);

      expect(response.status).toBe(200);
      expectNoStore(response);
      expect(response.body).toEqual({ success: true, data: {} });
      expectClearedAuthCookies(response);

      expect(
        await AuthSession.countDocuments({
          tokenFamilyId: firstSession.tokenFamilyId,
          revokedAt: null,
        }),
      ).toBe(0);
      expect(
        await AuthSession.countDocuments({
          tokenFamilyId: firstSession.tokenFamilyId,
          revokedReason: "logout",
        }),
      ).toBe(1);
      expect(
        await AuthSession.countDocuments({
          userId: first.userId,
          revokedReason: "logout_all",
        }),
      ).toBe(0);

      const firstMeResponse = await request(app)
        .get("/api/v1/auth/me")
        .set("Cookie", first.accessCookie);
      expectGenericError(firstMeResponse, {
        status: 401,
        code: "UNAUTHENTICATED",
        message: "Authentication is required.",
      });

      const secondMeResponse = await request(app)
        .get("/api/v1/auth/me")
        .set("Cookie", second.accessCookie);
      expect(secondMeResponse.status).toBe(200);
      expect(secondMeResponse.body.data.user.id).toBe(first.userId);
      expect(
        await AuthSession.countDocuments({
          userId: first.userId,
          revokedAt: null,
        }),
      ).toBe(1);
    });

    it("requires an ordinary same-family CSRF token for logout and does not clear cookies on rejection", async () => {
      const app = buildAuthApp();
      const email = newEmail("logout-csrf");
      const first = await registerSuccessfully(app, { email });
      const second = await loginSuccessfully(app, { email });
      const firstSession = await AuthSession.findOne({
        userId: first.userId,
        refreshTokenHash: hashRefreshToken(first.refreshTokenValue),
      }).lean();

      const attempts = [
        () =>
          request(app)
            .post("/api/v1/auth/logout")
            .set("Cookie", first.accessCookie),
        () =>
          request(app)
            .post("/api/v1/auth/logout")
            .set("Cookie", first.accessCookie)
            .set("X-CSRF-Token", second.data.csrfToken),
        () =>
          request(app)
            .post("/api/v1/auth/logout")
            .set("Cookie", first.accessCookie)
            .set("X-CSRF-Token", first.data.refreshCsrfToken),
        () =>
          request(app)
            .post(
              `/api/v1/auth/logout?csrfToken=${encodeURIComponent(first.data.csrfToken)}`,
            )
            .set("Cookie", first.accessCookie),
        () =>
          request(app)
            .post("/api/v1/auth/logout")
            .set("Cookie", first.accessCookie)
            .send({ csrfToken: first.data.csrfToken }),
      ];

      for (const makeRequest of attempts) {
        const response = await makeRequest();
        expectGenericError(response, {
          status: 403,
          code: "FORBIDDEN",
          message: "You do not have permission to perform this action.",
        });
      }

      expect(await AuthSession.findById(firstSession._id).lean()).toMatchObject(
        { revokedAt: null, revokedReason: null },
      );

      const validResponse = await request(app)
        .post("/api/v1/auth/logout")
        .set("Cookie", first.accessCookie)
        .set("X-CSRF-Token", first.data.csrfToken);
      expect(validResponse.status).toBe(200);
      expectClearedAuthCookies(validResponse);
    });

    it("logs out all active sessions for the user without affecting another user", async () => {
      const app = buildAuthApp();
      const email = newEmail("logout-all");
      const first = await registerSuccessfully(app, { email });
      const second = await loginSuccessfully(app, { email });
      const otherUser = await registerSuccessfully(app);

      const missingCsrfResponse = await request(app)
        .post("/api/v1/auth/logout-all")
        .set("Cookie", first.accessCookie);
      expectGenericError(missingCsrfResponse, {
        status: 403,
        code: "FORBIDDEN",
        message: "You do not have permission to perform this action.",
      });
      expect(
        await AuthSession.countDocuments({
          userId: first.userId,
          revokedAt: null,
        }),
      ).toBe(2);

      const response = await request(app)
        .post("/api/v1/auth/logout-all")
        .set("Cookie", first.accessCookie)
        .set("X-CSRF-Token", first.data.csrfToken);

      expect(response.status).toBe(200);
      expectNoStore(response);
      expect(response.body).toEqual({ success: true, data: {} });
      expectClearedAuthCookies(response);

      expect(
        await AuthSession.countDocuments({
          userId: first.userId,
          revokedAt: null,
        }),
      ).toBe(0);
      expect(
        await AuthSession.countDocuments({
          userId: first.userId,
          revokedReason: "logout_all",
        }),
      ).toBe(2);
      expect(
        await AuthSession.countDocuments({
          userId: otherUser.userId,
          revokedAt: null,
        }),
      ).toBe(1);

      for (const session of [first, second]) {
        const meResponse = await request(app)
          .get("/api/v1/auth/me")
          .set("Cookie", session.accessCookie);
        expectGenericError(meResponse, {
          status: 401,
          code: "UNAUTHENTICATED",
          message: "Authentication is required.",
        });
      }

      const otherUserMeResponse = await request(app)
        .get("/api/v1/auth/me")
        .set("Cookie", otherUser.accessCookie);
      expect(otherUserMeResponse.status).toBe(200);
      expect(otherUserMeResponse.body.data.user.id).toBe(otherUser.userId);
    });

    it("requires a fresh refresh before logout when the access token has expired", async () => {
      const clock = createMutableClock();
      const app = buildAuthApp({ clock });
      const registered = await registerSuccessfully(app);

      clock.advanceSeconds(901);

      const expiredLogoutResponse = await request(app)
        .post("/api/v1/auth/logout")
        .set("Cookie", registered.cookies)
        .set("X-CSRF-Token", registered.data.csrfToken);
      expectGenericError(expiredLogoutResponse, {
        status: 401,
        code: "UNAUTHENTICATED",
        message: "Authentication is required.",
      });
      expect(
        await AuthSession.countDocuments({
          userId: registered.userId,
          revokedAt: null,
        }),
      ).toBe(1);

      const refreshResponse = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", registered.refreshCookie)
        .set("X-CSRF-Token", registered.data.refreshCsrfToken);
      expectSafeSessionResponse(refreshResponse, 200);
      const refreshed = extractSession(refreshResponse);

      const logoutResponse = await request(app)
        .post("/api/v1/auth/logout")
        .set("Cookie", refreshed.cookies)
        .set("X-CSRF-Token", refreshed.data.csrfToken);
      expect(logoutResponse.status).toBe(200);
      expectClearedAuthCookies(logoutResponse);
      expect(
        await AuthSession.countDocuments({
          userId: registered.userId,
          revokedAt: null,
        }),
      ).toBe(0);
    });
  });

  describe("current authenticated user", () => {
    it("returns the database-backed safe user and fresh ordinary and refresh CSRF tokens", async () => {
      const app = buildAuthApp();
      const registered = await registerSuccessfully(app);

      await User.updateOne(
        { _id: registered.userId },
        { $set: { roles: [ROLES.CUSTOMER, ROLES.STORE_MANAGER] } },
      );

      const response = await request(app)
        .get("/api/v1/auth/me")
        .set("Cookie", registered.accessCookie);

      expect(response.status).toBe(200);
      expectNoStore(response);
      expectNoSetCookie(response);
      expect(Object.keys(response.body.data).sort()).toEqual([
        "csrfToken",
        "refreshCsrfToken",
        "user",
      ]);
      expect(Object.keys(response.body.data.user).sort()).toEqual([
        "email",
        "id",
        "name",
        "photoURL",
        "roles",
        "status",
      ]);
      expect(response.body.data.user).toMatchObject({
        id: registered.userId,
        email: registered.payload.email,
        name: registered.payload.name,
        photoURL: registered.payload.photoURL,
        roles: ["customer", "store_manager"],
        status: "active",
      });
      expect(response.body.data.csrfToken).not.toBe(registered.data.csrfToken);
      expect(response.body.data.refreshCsrfToken).not.toBe(
        registered.data.refreshCsrfToken,
      );

      const serialized = JSON.stringify(response.body);
      expect(serialized).not.toContain("passwordHash");
      expect(serialized).not.toContain("tokenFamilyId");
      expect(serialized).not.toContain("sessionId");
      expect(serialized).not.toContain("password");

      const logoutResponse = await request(app)
        .post("/api/v1/auth/logout")
        .set("Cookie", registered.accessCookie)
        .set("X-CSRF-Token", response.body.data.csrfToken);
      expect(logoutResponse.status).toBe(200);
      expectClearedAuthCookies(logoutResponse);
    });

    it("rejects missing or invalid access cookies and inactive users with generic 401 responses", async () => {
      const app = buildAuthApp();
      const registered = await registerSuccessfully(app);

      const missingResponse = await request(app).get("/api/v1/auth/me");
      expectGenericError(missingResponse, {
        status: 401,
        code: "UNAUTHENTICATED",
        message: "Authentication is required.",
      });

      const invalidResponse = await request(app)
        .get("/api/v1/auth/me")
        .set("Cookie", `${ACCESS_COOKIE_NAME}=not-a-jwt`);
      expectGenericError(invalidResponse, {
        status: 401,
        code: "UNAUTHENTICATED",
        message: "Authentication is required.",
      });

      await User.updateOne(
        { _id: registered.userId },
        { $set: { status: "suspended" } },
      );
      const inactiveResponse = await request(app)
        .get("/api/v1/auth/me")
        .set("Cookie", registered.accessCookie);
      expectGenericError(inactiveResponse, {
        status: 401,
        code: "UNAUTHENTICATED",
        message: "Authentication is required.",
      });
    });
  });

  describe("partial failures and revocation confirmation", () => {
    it("does not claim registration success or duplicate the account when session creation fails, and allows login recovery", async () => {
      const email = newEmail("partial-session");
      const realSessionService = createSessionService({ config: baseConfig });
      const failingCreateService = {
        ...realSessionService,
        createSessionFamily: vi
          .fn()
          .mockRejectedValue(new Error("Simulated session creation failure")),
      };
      const failingApp = buildAuthApp({
        sessionService: failingCreateService,
      });
      const { response, payload } = await registerUser(failingApp, { email });

      expectGenericError(response, {
        status: 503,
        code: "SERVICE_UNAVAILABLE",
        message: "The service is temporarily unavailable.",
      });
      expect(failingCreateService.createSessionFamily).toHaveBeenCalledTimes(1);
      expect(await User.countDocuments({ email })).toBe(1);
      expect(await AuthSession.countDocuments()).toBe(0);

      const stored = await User.findOne({ email })
        .select("+passwordHash")
        .lean();
      expect(stored).toMatchObject({
        email,
        roles: ["customer"],
        status: "active",
      });
      expect(await argon2.verify(stored.passwordHash, payload.password)).toBe(
        true,
      );

      const retryApp = buildAuthApp();
      const retryResponse = await request(retryApp)
        .post("/api/v1/auth/register")
        .send(payload);
      expectGenericError(retryResponse, {
        status: 409,
        code: "CONFLICT",
        message: "Registration could not be completed.",
      });
      expect(await User.countDocuments({ email })).toBe(1);
      expect(await AuthSession.countDocuments()).toBe(0);

      const loginResponse = await request(retryApp)
        .post("/api/v1/auth/login")
        .send({ email, password: payload.password });
      expectSafeSessionResponse(loginResponse, 200);
      expectCookieAttributes(loginResponse);
      expect(
        await AuthSession.countDocuments({
          userId: stored._id,
          revokedAt: null,
        }),
      ).toBe(1);

      const meResponse = await request(retryApp)
        .get("/api/v1/auth/me")
        .set("Cookie", accessCookieHeader(loginResponse));
      expect(meResponse.status).toBe(200);
      expect(meResponse.body.data.user.email).toBe(email);
    });

    it("does not claim registration success when token signing fails after account and session creation", async () => {
      const email = newEmail("partial-token");
      const realAccessTokenService = createAccessTokenService({
        config: baseConfig,
      });
      const failingAccessTokenService = {
        ...realAccessTokenService,
        signAccessToken: vi
          .fn()
          .mockRejectedValue(new Error("Simulated signing failure")),
      };
      const failingApp = buildAuthApp({
        accessTokenService: failingAccessTokenService,
      });
      const { response, payload } = await registerUser(failingApp, { email });

      expectGenericError(response, {
        status: 503,
        code: "SERVICE_UNAVAILABLE",
        message: "The service is temporarily unavailable.",
      });
      expect(failingAccessTokenService.signAccessToken).toHaveBeenCalledTimes(
        1,
      );
      expect(await User.countDocuments({ email })).toBe(1);
      expect(await AuthSession.countDocuments()).toBe(1);
      expect(await AuthSession.countDocuments({ revokedAt: null })).toBe(1);

      const retryApp = buildAuthApp();
      const retryResponse = await request(retryApp)
        .post("/api/v1/auth/register")
        .send(payload);
      expectGenericError(retryResponse, {
        status: 409,
        code: "CONFLICT",
        message: "Registration could not be completed.",
      });
      expect(await User.countDocuments({ email })).toBe(1);
      expect(await AuthSession.countDocuments()).toBe(1);

      const loginResponse = await request(retryApp)
        .post("/api/v1/auth/login")
        .send({ email, password: payload.password });
      expectSafeSessionResponse(loginResponse, 200);
      expectCookieAttributes(loginResponse);
      expect(await AuthSession.countDocuments({ revokedAt: null })).toBe(2);
    });

    it("returns 503 without clearing cookies when the logout transaction cannot commit", async () => {
      const realApp = buildAuthApp();
      const registered = await registerSuccessfully(realApp);
      const failingSessionService = createSessionService({
        config: baseConfig,
        runInTransaction: (work) =>
          runInTransaction(async (transactionSession) => {
            await work(transactionSession);
            throw new Error("Simulated commit failure");
          }),
      });
      const failingApp = buildAuthApp({
        sessionService: failingSessionService,
      });

      const logoutResponse = await request(failingApp)
        .post("/api/v1/auth/logout")
        .set("Cookie", registered.accessCookie)
        .set("X-CSRF-Token", registered.data.csrfToken);

      expectGenericError(logoutResponse, {
        status: 503,
        code: "SERVICE_UNAVAILABLE",
        message: "The service is temporarily unavailable.",
      });
      expect(
        await AuthSession.countDocuments({
          userId: registered.userId,
          revokedAt: null,
          revokedReason: null,
        }),
      ).toBe(1);

      const retryResponse = await request(realApp)
        .post("/api/v1/auth/logout")
        .set("Cookie", registered.accessCookie)
        .set("X-CSRF-Token", registered.data.csrfToken);
      expect(retryResponse.status).toBe(200);
      expectClearedAuthCookies(retryResponse);
      expect(
        await AuthSession.countDocuments({
          userId: registered.userId,
          revokedAt: null,
        }),
      ).toBe(0);
    });

    it("returns 503 without clearing cookies when the logout-all transaction cannot commit", async () => {
      const realApp = buildAuthApp();
      const email = newEmail("logout-all-failure");
      const first = await registerSuccessfully(realApp, { email });
      const second = await loginSuccessfully(realApp, { email });
      const failingSessionService = createSessionService({
        config: baseConfig,
        runInTransaction: (work) =>
          runInTransaction(async (transactionSession) => {
            await work(transactionSession);
            throw new Error("Simulated commit failure");
          }),
      });
      const failingApp = buildAuthApp({
        sessionService: failingSessionService,
      });

      const response = await request(failingApp)
        .post("/api/v1/auth/logout-all")
        .set("Cookie", first.accessCookie)
        .set("X-CSRF-Token", first.data.csrfToken);

      expectGenericError(response, {
        status: 503,
        code: "SERVICE_UNAVAILABLE",
        message: "The service is temporarily unavailable.",
      });
      expect(
        await AuthSession.countDocuments({
          userId: first.userId,
          revokedAt: null,
          revokedReason: null,
        }),
      ).toBe(2);

      const retryResponse = await request(realApp)
        .post("/api/v1/auth/logout-all")
        .set("Cookie", second.accessCookie)
        .set("X-CSRF-Token", second.data.csrfToken);
      expect(retryResponse.status).toBe(200);
      expectClearedAuthCookies(retryResponse);
      expect(
        await AuthSession.countDocuments({
          userId: first.userId,
          revokedAt: null,
        }),
      ).toBe(0);
    });

    it("treats a missing revocation confirmation as a failed logout or logout-all", async () => {
      const realApp = buildAuthApp();
      const email = newEmail("unconfirmed");
      const registered = await registerSuccessfully(realApp, { email });
      const realSessionService = createSessionService({ config: baseConfig });
      const unconfirmedSessionService = {
        ...realSessionService,
        logoutSession: vi.fn().mockResolvedValue(undefined),
        logoutAllSessions: vi.fn().mockResolvedValue(undefined),
      };
      const unconfirmedApp = buildAuthApp({
        sessionService: unconfirmedSessionService,
      });

      for (const endpoint of ["/logout", "/logout-all"]) {
        const response = await request(unconfirmedApp)
          .post(`/api/v1/auth${endpoint}`)
          .set("Cookie", registered.accessCookie)
          .set("X-CSRF-Token", registered.data.csrfToken);
        expectGenericError(response, {
          status: 503,
          code: "SERVICE_UNAVAILABLE",
          message: "The service is temporarily unavailable.",
        });
      }

      expect(await AuthSession.countDocuments({ revokedAt: null })).toBe(1);
      expect(unconfirmedSessionService.logoutSession).toHaveBeenCalledTimes(1);
      expect(unconfirmedSessionService.logoutAllSessions).toHaveBeenCalledTimes(
        1,
      );
    });
  });

  describe("rate limiting", () => {
    function expectRateLimited(
      response,
      { policyName, max, windowSeconds = 60, exposeCors = false },
    ) {
      expectGenericError(response, {
        status: 429,
        code: "RATE_LIMITED",
        message: "Too many requests. Please try again later.",
      });
      expect(Object.keys(response.body.error).sort()).toEqual([
        "code",
        "message",
        "requestId",
      ]);
      expect(response.headers["retry-after"]).toMatch(/^\d+$/);
      const retryAfter = Number(response.headers["retry-after"]);
      expect(retryAfter).toBeGreaterThanOrEqual(1);
      expect(retryAfter).toBeLessThanOrEqual(windowSeconds);
      expect(response.headers.ratelimit).toMatch(
        new RegExp(`^"${policyName}"; r=0; t=\\d+$`),
      );
      expect(response.headers["ratelimit-policy"]).toContain(
        `"${policyName}"; q=${max}; w=${windowSeconds}; pk=`,
      );

      if (exposeCors) {
        const exposed = response.headers["access-control-expose-headers"];
        expect(exposed).toContain("Retry-After");
        expect(exposed).toContain("RateLimit");
        expect(exposed).toContain("RateLimit-Policy");
      }
    }

    it("applies registration and login limits before validation, returns a safe 429 envelope, and keeps endpoint buckets independent", async () => {
      const config = createTestConfig({
        AUTH_RATE_LIMIT_REGISTER_WINDOW_SECONDS: "60",
        AUTH_RATE_LIMIT_REGISTER_MAX: "1",
        AUTH_RATE_LIMIT_LOGIN_WINDOW_SECONDS: "60",
        AUTH_RATE_LIMIT_LOGIN_MAX: "1",
      });
      const app = buildAuthApp({ config });
      const stored = await createStoredUser({
        email: newEmail("limited-login"),
        password: "LoginPassword1",
      });
      const blockedRegistrationEmail = newEmail("limited-registration");
      const blockedRegistrationPassword = "BlockedPassword1";
      const blockedRegistrationName = "Blocked Registration";

      const invalidRegistration = await request(app)
        .post("/api/v1/auth/register")
        .send({
          name: blockedRegistrationName,
          email: newEmail("invalid-registration"),
          password: "short",
        });
      expectGenericError(invalidRegistration, {
        status: 400,
        code: "VALIDATION_ERROR",
        message: "The request could not be processed.",
      });

      const registrationResponse = await request(app)
        .post("/api/v1/auth/register")
        .set("Origin", config.CLIENT_URL)
        .send({
          name: blockedRegistrationName,
          email: blockedRegistrationEmail,
          password: blockedRegistrationPassword,
        });
      expectRateLimited(registrationResponse, {
        policyName: "registration",
        max: 1,
        exposeCors: true,
      });
      expect(
        await User.countDocuments({ email: blockedRegistrationEmail }),
      ).toBe(0);
      expect(await AuthSession.countDocuments()).toBe(0);

      const serializedRegistrationError = JSON.stringify(
        registrationResponse.body,
      );
      expect(serializedRegistrationError).not.toContain(
        blockedRegistrationEmail,
      );
      expect(serializedRegistrationError).not.toContain(
        blockedRegistrationPassword,
      );
      expect(serializedRegistrationError).not.toContain(
        blockedRegistrationName,
      );

      const invalidLogin = await request(app)
        .post("/api/v1/auth/login")
        .send({ email: stored.email, password: "" });
      expectGenericError(invalidLogin, {
        status: 400,
        code: "VALIDATION_ERROR",
        message: "The request could not be processed.",
      });

      const loginResponse = await request(app)
        .post("/api/v1/auth/login")
        .set("Origin", config.CLIENT_URL)
        .send({ email: stored.email, password: stored.password });
      expectRateLimited(loginResponse, {
        policyName: "login",
        max: 1,
        exposeCors: true,
      });
      expect(JSON.stringify(loginResponse.body)).not.toContain(stored.email);
      expect(JSON.stringify(loginResponse.body)).not.toContain(stored.password);
      expect(
        await AuthSession.countDocuments({ userId: stored.user._id }),
      ).toBe(0);
    });

    it("applies refresh, logout, logout-all, and me limits before cookie, authentication, or CSRF checks and mutates nothing when limited", async () => {
      const config = createTestConfig({
        AUTH_RATE_LIMIT_REFRESH_MAX: "1",
        AUTH_RATE_LIMIT_LOGOUT_MAX: "1",
        AUTH_RATE_LIMIT_LOGOUT_ALL_MAX: "1",
        AUTH_RATE_LIMIT_ME_MAX: "1",
      });
      const app = buildAuthApp({ config });
      const registered = await registerSuccessfully(app);

      const attempts = [
        {
          policyName: "refresh",
          makeInitialRequest: () => request(app).post("/api/v1/auth/refresh"),
          makeLimitedRequest: () =>
            request(app)
              .post("/api/v1/auth/refresh")
              .set("Cookie", registered.refreshCookie)
              .set("X-CSRF-Token", registered.data.refreshCsrfToken),
        },
        {
          policyName: "logout",
          makeInitialRequest: () => request(app).post("/api/v1/auth/logout"),
          makeLimitedRequest: () =>
            request(app)
              .post("/api/v1/auth/logout")
              .set("Cookie", registered.accessCookie)
              .set("X-CSRF-Token", registered.data.csrfToken),
        },
        {
          policyName: "logoutAll",
          makeInitialRequest: () =>
            request(app).post("/api/v1/auth/logout-all"),
          makeLimitedRequest: () =>
            request(app)
              .post("/api/v1/auth/logout-all")
              .set("Cookie", registered.accessCookie)
              .set("X-CSRF-Token", registered.data.csrfToken),
        },
        {
          policyName: "me",
          makeInitialRequest: () => request(app).get("/api/v1/auth/me"),
          makeLimitedRequest: () =>
            request(app)
              .get("/api/v1/auth/me")
              .set("Cookie", registered.accessCookie),
        },
      ];

      for (const attempt of attempts) {
        const initialResponse = await attempt.makeInitialRequest();
        expectGenericError(initialResponse, {
          status: 401,
          code: "UNAUTHENTICATED",
          message: "Authentication is required.",
        });

        const limitedResponse = await attempt.makeLimitedRequest();
        expectRateLimited(limitedResponse, {
          policyName: attempt.policyName,
          max: 1,
        });
      }

      expect(
        await AuthSession.countDocuments({
          userId: registered.userId,
          revokedAt: null,
          revokedReason: null,
        }),
      ).toBe(1);
      expect(await AuthSession.countDocuments({ revokedAt: null })).toBe(1);
    });

    it("keys limits by trusted proxy client addresses and IPv6 subnet, while ignoring untrusted forwarding headers", async () => {
      const proxiedConfig = createTestConfig({
        TRUST_PROXY: "1",
        AUTH_RATE_LIMIT_LOGIN_WINDOW_SECONDS: "60",
        AUTH_RATE_LIMIT_LOGIN_MAX: "1",
      });
      const proxiedApp = buildAuthApp({ config: proxiedConfig });
      const invalidLogin = (ipAddress) =>
        request(proxiedApp)
          .post("/api/v1/auth/login")
          .set("X-Forwarded-For", ipAddress)
          .send({ email: newEmail("proxy"), password: "" });

      expect((await invalidLogin("203.0.113.10")).status).toBe(400);
      expect((await invalidLogin("203.0.113.10")).status).toBe(429);
      expect((await invalidLogin("203.0.113.11")).status).toBe(400);

      expect((await invalidLogin("2001:db8:1:2::1")).status).toBe(400);
      expect((await invalidLogin("2001:db8:1:1::1")).status).toBe(429);
      expect((await invalidLogin("2001:db8:1:100::1")).status).toBe(400);

      const directConfig = createTestConfig({
        TRUST_PROXY: "0",
        AUTH_RATE_LIMIT_LOGIN_WINDOW_SECONDS: "60",
        AUTH_RATE_LIMIT_LOGIN_MAX: "1",
      });
      const directApp = buildAuthApp({ config: directConfig });
      const directLogin = (ipAddress) =>
        request(directApp)
          .post("/api/v1/auth/login")
          .set("X-Forwarded-For", ipAddress)
          .send({ email: newEmail("direct"), password: "" });

      expect((await directLogin("203.0.113.20")).status).toBe(400);
      expect((await directLogin("203.0.113.21")).status).toBe(429);
    });
  });

  describe("privacy-safe logging", () => {
    it("records useful auth audit events without logging credentials, tokens, CSRF values, cookies, request bodies, or session identifiers", async () => {
      const capture = createCapturingLogger();
      const app = buildAuthApp({ logger: capture.logger });
      const email = newEmail("privacy");
      const password = "PrivacyPassword1";
      const wrongPassword = "WrongPrivacyPassword1";
      const name = "Privacy Person Distinct";
      const photoURL =
        "https://cdn.example.com/privacy-unique-avatar-image.png";

      const registered = await registerSuccessfully(app, {
        email,
        password,
        name,
        photoURL,
      });
      const registeredSession = await AuthSession.findOne({
        userId: registered.userId,
      }).lean();

      const failedLogin = await request(app)
        .post("/api/v1/auth/login")
        .send({ email, password: wrongPassword });
      expectGenericError(failedLogin, {
        status: 401,
        code: "INVALID_CREDENTIALS",
        message: "Invalid email or password.",
      });

      const second = await loginSuccessfully(app, { email, password });
      const secondSession = await AuthSession.findOne({
        refreshTokenHash: hashRefreshToken(second.refreshTokenValue),
      }).lean();

      const invalidRefreshCsrf = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", registered.refreshCookie)
        .set("X-CSRF-Token", "not-a-valid-csrf-token");
      expectGenericError(invalidRefreshCsrf, {
        status: 403,
        code: "FORBIDDEN",
        message: "You do not have permission to perform this action.",
      });
      expect(JSON.stringify(invalidRefreshCsrf.body)).not.toContain(
        registered.data.refreshCsrfToken,
      );

      const misplacedRefreshCsrf = await request(app)
        .post(
          `/api/v1/auth/refresh?csrfToken=${encodeURIComponent(registered.data.refreshCsrfToken)}`,
        )
        .set("Cookie", registered.refreshCookie)
        .send({ csrfToken: registered.data.refreshCsrfToken });
      expectGenericError(misplacedRefreshCsrf, {
        status: 403,
        code: "FORBIDDEN",
        message: "You do not have permission to perform this action.",
      });

      const rotatedResponse = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", registered.refreshCookie)
        .set("X-CSRF-Token", registered.data.refreshCsrfToken);
      expectSafeSessionResponse(rotatedResponse, 200);
      expectCookieAttributes(rotatedResponse);
      const rotated = extractSession(rotatedResponse);
      const rotatedSession = await AuthSession.findOne({
        refreshTokenHash: hashRefreshToken(rotated.refreshTokenValue),
      }).lean();

      const reuseResponse = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", registered.refreshCookie)
        .set("X-CSRF-Token", registered.data.refreshCsrfToken);
      expectGenericError(reuseResponse, {
        status: 401,
        code: "UNAUTHENTICATED",
        message: "Authentication is required.",
      });

      const logoutResponse = await request(app)
        .post("/api/v1/auth/logout")
        .set("Cookie", second.accessCookie)
        .set("X-CSRF-Token", second.data.csrfToken);
      expect(logoutResponse.status).toBe(200);
      expectClearedAuthCookies(logoutResponse);

      const stored = await User.findOne({ email })
        .select("+passwordHash")
        .lean();
      const logText = capture.text();

      for (const event of [
        "auth.register_succeeded",
        "auth.login_failed",
        "auth.login_succeeded",
        "auth.refresh_csrf_rejected",
        "auth.refresh_succeeded",
        "auth.refresh_reuse_detected",
        "auth.refresh_failed",
        "auth.logout_succeeded",
      ]) {
        expect(logText).toContain(event);
      }

      const forbiddenValues = [
        email,
        name,
        photoURL,
        password,
        wrongPassword,
        stored.passwordHash,
        registered.accessTokenValue,
        registered.refreshTokenValue,
        registered.data.csrfToken,
        registered.data.refreshCsrfToken,
        second.accessTokenValue,
        second.refreshTokenValue,
        second.data.csrfToken,
        second.data.refreshCsrfToken,
        rotated.accessTokenValue,
        rotated.refreshTokenValue,
        rotated.data.csrfToken,
        rotated.data.refreshCsrfToken,
        String(registeredSession._id),
        registeredSession.tokenFamilyId,
        String(secondSession._id),
        secondSession.tokenFamilyId,
        String(rotatedSession._id),
        rotatedSession.tokenFamilyId,
        JWT_ACCESS_SECRET,
        CSRF_SECRET,
        replSet.getUri(),
        `${ACCESS_COOKIE_NAME}=`,
        `${REFRESH_COOKIE_NAME}=`,
      ];

      for (const value of forbiddenValues) {
        expect(typeof value).toBe("string");
        expect(value.length).toBeGreaterThan(0);
        expect(logText).not.toContain(value);
      }

      const authAuditRecords = capture
        .records()
        .filter(
          (record) =>
            typeof record.event === "string" &&
            record.event.startsWith("auth."),
        );
      const allowedAuditKeys = new Set([
        "level",
        "time",
        "req",
        "event",
        "requestId",
        "userId",
        "reason",
        "outcome",
        "ipAddress",
        "msg",
      ]);

      for (const record of authAuditRecords) {
        if (record.event === "auth.refresh_reuse_detected") {
          expect(Object.keys(record).sort()).toEqual(
            [
              "event",
              "level",
              "msg",
              "revocationFailed",
              "revokedReason",
              "time",
              "userId",
            ].sort(),
          );
          continue;
        }

        for (const key of Object.keys(record)) {
          expect(allowedAuditKeys.has(key)).toBe(true);
        }

        if (record.req !== undefined) {
          expect(Object.keys(record.req).sort()).toEqual([
            "id",
            "method",
            "url",
          ]);
        }
      }
    });
  });
});
