// server/tests/cookies.test.js
import cookieParser from "cookie-parser";
import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/config/env.js";
import {
  ACCESS_COOKIE_NAME,
  ACCESS_COOKIE_PATH,
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_PATH,
  clearAccessCookie,
  clearAuthCookies,
  clearRefreshCookie,
  getAccessCookieOptions,
  getClearAccessCookieOptions,
  getClearRefreshCookieOptions,
  getRefreshCookieOptions,
  readCookie,
  setAccessCookie,
  setRefreshCookie,
} from "../src/shared/cookies.js";

function createConfig(overrides = {}) {
  return loadEnv({
    NODE_ENV: "test",
    COOKIE_SECURE: "true",
    COOKIE_SAME_SITE: "lax",
    ...overrides,
  });
}

function createCookieTestApp(config) {
  const app = express();
  app.use(cookieParser());
  app.get("/set-access", (_req, res) => {
    setAccessCookie(res, "access-token-value", config);
    res.status(204).end();
  });
  app.get("/set-refresh", (_req, res) => {
    setRefreshCookie(res, "refresh-token-value", config);
    res.status(204).end();
  });
  app.get("/set-short-refresh", (_req, res) => {
    setRefreshCookie(res, "refresh-token-value", config, { maxAgeMs: 60_000 });
    res.status(204).end();
  });
  app.get("/clear-access", (_req, res) => {
    clearAccessCookie(res, config);
    res.status(204).end();
  });
  app.get("/clear-refresh", (_req, res) => {
    clearRefreshCookie(res, config);
    res.status(204).end();
  });
  app.get("/clear-all", (_req, res) => {
    clearAuthCookies(res, config);
    res.status(204).end();
  });
  return app;
}

function getSetCookies(response) {
  const header = response.headers["set-cookie"];
  return Array.isArray(header) ? header : header ? [header] : [];
}

describe("centralized cookie helpers", () => {
  it("uses the approved cookie names and paths", () => {
    expect(ACCESS_COOKIE_NAME).toBe("__Host-gb_access");
    expect(REFRESH_COOKIE_NAME).toBe("__Secure-gb_refresh");
    expect(ACCESS_COOKIE_PATH).toBe("/");
    expect(REFRESH_COOKIE_PATH).toBe("/api/v1/auth");
  });

  it("builds access cookie options matching token expiration and security config", () => {
    const config = createConfig();
    const options = getAccessCookieOptions(config);

    expect(options).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: 900 * 1000,
    });
    expect(options).not.toHaveProperty("domain");
    expect(getAccessCookieOptions(config, { maxAgeMs: 12_345 })).toMatchObject({
      maxAge: 12_345,
      path: "/",
    });
  });

  it("builds refresh cookie options with the auth path and seven-day maxAge", () => {
    const config = createConfig();
    const options = getRefreshCookieOptions(config);

    expect(options).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/api/v1/auth",
      maxAge: 604800 * 1000,
    });
    expect(options).not.toHaveProperty("domain");
    expect(getRefreshCookieOptions(config, { maxAgeMs: 60_000 })).toMatchObject(
      {
        maxAge: 60_000,
        path: "/api/v1/auth",
      },
    );
  });

  it("reflects configured Secure and SameSite settings without weakening them", () => {
    const development = createConfig({
      COOKIE_SECURE: "false",
      COOKIE_SAME_SITE: "strict",
    });
    const crossSite = createConfig({
      COOKIE_SECURE: "true",
      COOKIE_SAME_SITE: "none",
    });

    expect(getAccessCookieOptions(development)).toMatchObject({
      secure: false,
      sameSite: "strict",
    });
    expect(getRefreshCookieOptions(crossSite)).toMatchObject({
      secure: true,
      sameSite: "none",
    });
  });

  it("builds matching clearing options without Domain or Max-Age", () => {
    const config = createConfig();

    expect(getClearAccessCookieOptions(config)).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
    });
    expect(getClearRefreshCookieOptions(config)).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/api/v1/auth",
    });
    expect(getClearAccessCookieOptions(config)).not.toHaveProperty("domain");
    expect(getClearRefreshCookieOptions(config)).not.toHaveProperty("domain");
  });

  it("rejects invalid maxAge overrides and empty cookie tokens", () => {
    const config = createConfig();

    for (const maxAgeMs of [-1, 1.5, "900", null, Number.NaN]) {
      expect(() => getAccessCookieOptions(config, { maxAgeMs })).toThrow(
        TypeError,
      );
      expect(() => getRefreshCookieOptions(config, { maxAgeMs })).toThrow(
        TypeError,
      );
    }

    const mockRes = { cookie() {}, clearCookie() {} };
    expect(() => setAccessCookie(mockRes, "", config)).toThrow(TypeError);
    expect(() => setRefreshCookie(mockRes, null, config)).toThrow(TypeError);
  });

  it("sets HttpOnly, Secure, host-only access cookies through Express", async () => {
    const response = await request(createCookieTestApp(createConfig())).get(
      "/set-access",
    );
    const cookie = getSetCookies(response)[0];

    expect(response.status).toBe(204);
    expect(cookie).toMatch(/^__Host-gb_access=access-token-value;/);
    expect(cookie).toContain("Max-Age=900");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).not.toMatch(/Domain=/i);
    expect(response.body).toEqual({});
  });

  it("sets the refresh cookie under /api/v1/auth with seven-day Max-Age", async () => {
    const response = await request(
      createCookieTestApp(createConfig({ COOKIE_SAME_SITE: "strict" })),
    ).get("/set-refresh");
    const cookie = getSetCookies(response)[0];

    expect(cookie).toMatch(/^__Secure-gb_refresh=refresh-token-value;/);
    expect(cookie).toContain("Max-Age=604800");
    expect(cookie).toContain("Path=/api/v1/auth");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Strict");
    expect(cookie).not.toMatch(/Domain=/i);
  });

  it("supports custom maxAge and configured SameSite/Secure values", async () => {
    const response = await request(
      createCookieTestApp(
        createConfig({
          COOKIE_SECURE: "false",
          COOKIE_SAME_SITE: "lax",
        }),
      ),
    ).get("/set-short-refresh");
    const cookie = getSetCookies(response)[0];

    expect(cookie).toContain("Max-Age=60");
    expect(cookie).toContain("Path=/api/v1/auth");
    expect(cookie).not.toMatch(/;\s*Secure(?:;|$)/);
    expect(cookie).not.toMatch(/Domain=/i);
  });

  it("clears both cookies with matching paths and attributes", async () => {
    const app = createCookieTestApp(createConfig());

    const accessResponse = await request(app).get("/clear-access");
    const refreshResponse = await request(app).get("/clear-refresh");
    const accessCookie = getSetCookies(accessResponse)[0];
    const refreshCookie = getSetCookies(refreshResponse)[0];

    expect(accessCookie).toMatch(/^__Host-gb_access=;/);
    expect(accessCookie).toContain("Path=/");
    expect(accessCookie).toContain("HttpOnly");
    expect(accessCookie).toContain("Secure");
    expect(accessCookie).toContain("SameSite=Lax");
    expect(accessCookie).toMatch(/Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
    expect(accessCookie).not.toMatch(/Domain=/i);

    expect(refreshCookie).toMatch(/^__Secure-gb_refresh=;/);
    expect(refreshCookie).toContain("Path=/api/v1/auth");
    expect(refreshCookie).toContain("HttpOnly");
    expect(refreshCookie).toContain("Secure");
    expect(refreshCookie).toContain("SameSite=Lax");
    expect(refreshCookie).toMatch(/Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
    expect(refreshCookie).not.toMatch(/Domain=/i);

    const clearAllResponse = await request(app).get("/clear-all");
    const clearAllCookies = getSetCookies(clearAllResponse);
    expect(clearAllCookies).toHaveLength(2);
    expect(clearAllCookies[0]).toMatch(/^__Host-gb_access=;/);
    expect(clearAllCookies[1]).toMatch(/^__Secure-gb_refresh=;/);
  });

  it("reads cookie values from parsed cookies or a raw Cookie header", () => {
    expect(
      readCookie(
        {
          cookies: { [ACCESS_COOKIE_NAME]: "parsed-token" },
          headers: {},
        },
        ACCESS_COOKIE_NAME,
      ),
    ).toBe("parsed-token");
    expect(
      readCookie(
        {
          headers: {
            cookie:
              "other=value; __Host-gb_access=header.token-value; another=1",
          },
        },
        ACCESS_COOKIE_NAME,
      ),
    ).toBe("header.token-value");
    expect(
      readCookie(
        {
          cookies: {},
          headers: { cookie: "other=value; __Host-gb_access=encoded%2Etoken" },
        },
        ACCESS_COOKIE_NAME,
      ),
    ).toBe("encoded.token");
    expect(
      readCookie({ headers: { cookie: "other=value" } }, ACCESS_COOKIE_NAME),
    ).toBeNull();
    expect(
      readCookie({ cookies: { [ACCESS_COOKIE_NAME]: "" } }, ACCESS_COOKIE_NAME),
    ).toBeNull();
    expect(
      readCookie(
        { headers: { cookie: "__Host-gb_access=%E0%A4%A" } },
        ACCESS_COOKIE_NAME,
      ),
    ).toBeNull();
    expect(readCookie(null, ACCESS_COOKIE_NAME)).toBeNull();
  });
});
