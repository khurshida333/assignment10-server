// server/tests/rate-limit.test.js
import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { loadEnv } from "../src/config/env.js";
import { createErrorHandler } from "../src/middleware/error-handler.js";
import {
  createAuthRateLimiter,
  createAuthRateLimiters,
} from "../src/middleware/rate-limit.js";
import { AUTH_AUDIT_EVENTS } from "../src/modules/auth/auth.constants.js";

const TEST_REQUEST_ID = "req_rate_limit_test";
const RATE_LIMITED_MESSAGE = "Too many requests. Please try again later.";

function createTestLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function createLimiterApp({
  name = "login",
  policy,
  store,
  logger,
  trustProxy = false,
} = {}) {
  const app = express();

  app.set("trust proxy", trustProxy);
  app.use((req, res, next) => {
    req.id = TEST_REQUEST_ID;
    if (logger) {
      req.log = logger;
    }
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.get(
    "/limited",
    createAuthRateLimiter({ name, policy, store }),
    (_req, res) => {
      res.json({ success: true, data: { allowed: true } });
    },
  );
  app.use(createErrorHandler({ isProduction: true }));

  return app;
}

describe("authentication rate limiter", () => {
  it("returns a safe 429 envelope with draft-8 headers, Retry-After, and an audit event only for the limited client", async () => {
    const logger = createTestLogger();
    const app = createLimiterApp({
      name: "login",
      policy: { windowSeconds: 60, max: 2 },
      logger,
    });

    const firstAllowed = await request(app).get("/limited");
    const secondAllowed = await request(app).get("/limited");
    const limited = await request(app).get("/limited");

    expect(firstAllowed.status).toBe(200);
    expect(firstAllowed.headers.ratelimit).toMatch(/^"login"; r=1; t=\d+$/);
    expect(firstAllowed.headers["retry-after"]).toBeUndefined();
    expect(secondAllowed.status).toBe(200);
    expect(secondAllowed.headers.ratelimit).toMatch(/^"login"; r=0; t=\d+$/);

    expect(limited.status).toBe(429);
    expect(limited.headers["cache-control"]).toBe("no-store");
    expect(limited.headers.ratelimit).toMatch(/^"login"; r=0; t=\d+$/);
    expect(limited.headers["ratelimit-policy"]).toMatch(
      /^"login"; q=2; w=60; pk=:.+:$/,
    );
    expect(Number(limited.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    expect(Number(limited.headers["retry-after"])).toBeLessThanOrEqual(60);
    expect(limited.body).toEqual({
      success: false,
      error: {
        code: "RATE_LIMITED",
        message: RATE_LIMITED_MESSAGE,
        requestId: TEST_REQUEST_ID,
      },
    });
    expect(JSON.stringify(limited.body)).not.toContain("127.0.0.1");
    expect(JSON.stringify(limited.body)).not.toContain("::1");
    expect(JSON.stringify(limited.headers)).not.toContain("127.0.0.1");

    const auditCalls = logger.warn.mock.calls.filter(
      ([context]) => context?.event === AUTH_AUDIT_EVENTS.RATE_LIMITED,
    );
    expect(auditCalls).toHaveLength(1);
    expect(auditCalls[0]).toEqual([
      {
        event: AUTH_AUDIT_EVENTS.RATE_LIMITED,
        requestId: TEST_REQUEST_ID,
        reason: "rate_limit",
      },
      "Authentication request rate limited",
    ]);
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("builds six independent limiters from the validated per-endpoint configuration", async () => {
    const definitions = [
      {
        key: "registration",
        name: "registration",
        path: "/register",
        windowSeconds: 61,
        max: 1,
      },
      {
        key: "login",
        name: "login",
        path: "/login",
        windowSeconds: 62,
        max: 2,
      },
      {
        key: "refresh",
        name: "refresh",
        path: "/refresh",
        windowSeconds: 63,
        max: 3,
      },
      {
        key: "logout",
        name: "logout",
        path: "/logout",
        windowSeconds: 64,
        max: 4,
      },
      {
        key: "logoutAll",
        name: "logoutAll",
        path: "/logout-all",
        windowSeconds: 65,
        max: 5,
      },
      {
        key: "me",
        name: "me",
        path: "/me",
        windowSeconds: 66,
        max: 6,
      },
    ];
    const config = loadEnv({
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      AUTH_RATE_LIMIT_REGISTER_WINDOW_SECONDS: "61",
      AUTH_RATE_LIMIT_REGISTER_MAX: "1",
      AUTH_RATE_LIMIT_LOGIN_WINDOW_SECONDS: "62",
      AUTH_RATE_LIMIT_LOGIN_MAX: "2",
      AUTH_RATE_LIMIT_REFRESH_WINDOW_SECONDS: "63",
      AUTH_RATE_LIMIT_REFRESH_MAX: "3",
      AUTH_RATE_LIMIT_LOGOUT_WINDOW_SECONDS: "64",
      AUTH_RATE_LIMIT_LOGOUT_MAX: "4",
      AUTH_RATE_LIMIT_LOGOUT_ALL_WINDOW_SECONDS: "65",
      AUTH_RATE_LIMIT_LOGOUT_ALL_MAX: "5",
      AUTH_RATE_LIMIT_ME_WINDOW_SECONDS: "66",
      AUTH_RATE_LIMIT_ME_MAX: "6",
    });
    const limiters = createAuthRateLimiters({ config });
    const app = express();

    expect(Object.isFrozen(limiters)).toBe(true);
    expect(Object.keys(limiters).sort()).toEqual(
      definitions.map((definition) => definition.key).sort(),
    );

    app.use((req, _res, next) => {
      req.id = TEST_REQUEST_ID;
      next();
    });

    for (const definition of definitions) {
      app.get(definition.path, limiters[definition.key], (_req, res) => {
        res.json({ success: true, data: { policy: definition.name } });
      });
    }
    app.use(createErrorHandler({ isProduction: true }));

    for (const definition of definitions) {
      for (let attempt = 1; attempt <= definition.max; attempt += 1) {
        const allowed = await request(app).get(definition.path);
        expect(allowed.status).toBe(200);
        expect(allowed.body.data.policy).toBe(definition.name);
        expect(allowed.headers["ratelimit-policy"]).toMatch(
          new RegExp(
            `^"${definition.name}"; q=${definition.max}; w=${definition.windowSeconds}; pk=:.+:$`,
          ),
        );
      }

      const limited = await request(app).get(definition.path);
      expect(limited.status).toBe(429);
      expect(limited.body.error.code).toBe("RATE_LIMITED");
      expect(limited.headers["ratelimit-policy"]).toContain(
        `"${definition.name}"; q=${definition.max}; w=${definition.windowSeconds};`,
      );
    }
  });

  it("groups IPv6 clients by subnet, separates IPv4 clients, and honors trusted-proxy configuration", async () => {
    const proxiedApp = createLimiterApp({
      name: "login",
      policy: { windowSeconds: 60, max: 1 },
      trustProxy: 1,
    });
    const proxiedRequest = (ipAddress) =>
      request(proxiedApp).get("/limited").set("X-Forwarded-For", ipAddress);

    expect((await proxiedRequest("2001:db8:1:2::1")).status).toBe(200);
    expect((await proxiedRequest("2001:db8:1:1::1")).status).toBe(429);
    expect((await proxiedRequest("2001:db8:1:100::1")).status).toBe(200);

    expect((await proxiedRequest("203.0.113.10")).status).toBe(200);
    expect((await proxiedRequest("203.0.113.10")).status).toBe(429);
    expect((await proxiedRequest("203.0.113.11")).status).toBe(200);

    const directApp = createLimiterApp({
      name: "login",
      policy: { windowSeconds: 60, max: 1 },
      trustProxy: false,
    });
    const directRequest = (ipAddress) =>
      request(directApp).get("/limited").set("X-Forwarded-For", ipAddress);

    expect((await directRequest("203.0.113.20")).status).toBe(200);
    expect((await directRequest("203.0.113.21")).status).toBe(429);
  });

  it("validates limiter names, policies, and configuration", () => {
    const validPolicy = { windowSeconds: 60, max: 5 };

    expect(() =>
      createAuthRateLimiter({ name: "", policy: validPolicy }),
    ).toThrow(TypeError);
    expect(() => createAuthRateLimiter({ policy: validPolicy })).toThrow(
      TypeError,
    );
    expect(() => createAuthRateLimiter({ name: "login" })).toThrow(TypeError);
    expect(() =>
      createAuthRateLimiter({
        name: "login",
        policy: { windowSeconds: 0, max: 5 },
      }),
    ).toThrow(TypeError);
    expect(() =>
      createAuthRateLimiter({
        name: "login",
        policy: { windowSeconds: 60, max: 1.5 },
      }),
    ).toThrow(TypeError);
    expect(() => createAuthRateLimiters()).toThrow(TypeError);
    expect(() => createAuthRateLimiters({ config: {} })).toThrow(TypeError);
  });
});
