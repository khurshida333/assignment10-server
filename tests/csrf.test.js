// server/tests/csrf.test.js
import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/config/env.js";
import {
  CSRF_TOKEN_TTL_SECONDS,
  createCsrfService,
} from "../src/services/csrf.service.js";

const CURRENT_CSRF_SECRET = "current-csrf-signing-secret-00000000000000001";
const PREVIOUS_CSRF_SECRET = "previous-csrf-signing-secret-0000000000000002";
const OTHER_CSRF_SECRET = "other-csrf-signing-secret-00000000000000000003";

function createConfig(overrides = {}) {
  return loadEnv({
    NODE_ENV: "test",
    JWT_ACCESS_SECRET: "access-signing-secret-0000000000000000000000001",
    CSRF_SECRET: CURRENT_CSRF_SECRET,
    CSRF_PREVIOUS_SECRET: PREVIOUS_CSRF_SECRET,
    ...overrides,
  });
}

function createMutableClock(initial = "2026-12-28T12:00:00.000Z") {
  let current = new Date(initial);

  return {
    now: () => new Date(current),
    advanceSeconds(seconds) {
      current = new Date(current.getTime() + seconds * 1000);
    },
  };
}

describe("CSRF service", () => {
  it("generates signed session-family-bound tokens with unique nonces", () => {
    const clock = createMutableClock();
    const service = createCsrfService({
      config: createConfig(),
      now: clock.now,
    });

    const first = service.generateToken("family-1");
    const second = service.generateToken("family-1");

    expect(typeof first).toBe("string");
    expect(first).not.toBe(second);
    expect(first.split(".")).toHaveLength(3);
    expect(first.startsWith("v1.")).toBe(true);
    expect(first).not.toContain(CURRENT_CSRF_SECRET);
    expect(service.verifyToken(first, "family-1")).toEqual({
      valid: true,
      tokenFamilyId: "family-1",
      expiresAt: new Date(
        clock.now().getTime() + CSRF_TOKEN_TTL_SECONDS * 1000,
      ),
    });
    expect(service.verifyToken(second, "family-1").valid).toBe(true);
  });

  it("rejects expired tokens", () => {
    const clock = createMutableClock();
    const service = createCsrfService({
      config: createConfig(),
      now: clock.now,
    });
    const token = service.generateToken("family-1");

    clock.advanceSeconds(CSRF_TOKEN_TTL_SECONDS - 1);
    expect(service.verifyToken(token, "family-1").valid).toBe(true);

    clock.advanceSeconds(1);
    expect(service.verifyToken(token, "family-1")).toEqual({ valid: false });
  });

  it("rejects invalid signatures and tampered payloads", () => {
    const clock = createMutableClock();
    const service = createCsrfService({
      config: createConfig(),
      now: clock.now,
    });
    const token = service.generateToken("family-1");
    const [version, payload, signature] = token.split(".");
    const flippedLastCharacter = signature.endsWith("A")
      ? `${signature.slice(0, -1)}B`
      : `${signature.slice(0, -1)}A`;
    const tamperedSignature = `${version}.${payload}.${flippedLastCharacter}`;
    const decoded = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    const tamperedPayload = Buffer.from(
      JSON.stringify({ ...decoded, sid: "family-2" }),
      "utf8",
    ).toString("base64url");
    const tamperedPayloadToken = `${version}.${tamperedPayload}.${signature}`;
    const otherSecretService = createCsrfService({
      config: createConfig({
        CSRF_SECRET: OTHER_CSRF_SECRET,
        CSRF_PREVIOUS_SECRET: undefined,
      }),
      now: clock.now,
    });
    const otherToken = otherSecretService.generateToken("family-1");

    expect(service.verifyToken(tamperedSignature, "family-1")).toEqual({
      valid: false,
    });
    expect(service.verifyToken(tamperedPayloadToken, "family-1")).toEqual({
      valid: false,
    });
    expect(service.verifyToken(otherToken, "family-1")).toEqual({
      valid: false,
    });
  });

  it("rejects tokens presented for a different session family", () => {
    const clock = createMutableClock();
    const service = createCsrfService({
      config: createConfig(),
      now: clock.now,
    });
    const token = service.generateToken("family-1");

    expect(service.verifyToken(token, "family-2")).toEqual({ valid: false });
    expect(service.verifyToken(token, { tokenFamilyId: "family-2" })).toEqual({
      valid: false,
    });
    expect(
      service.verifyToken(token, { tokenFamilyId: "family-1" }),
    ).toMatchObject({ valid: true, tokenFamilyId: "family-1" });
  });

  it("rejects missing, malformed, and non-CSRF tokens", () => {
    const clock = createMutableClock();
    const service = createCsrfService({
      config: createConfig(),
      now: clock.now,
    });
    const token = service.generateToken("family-1");
    const [version, payload] = token.split(".");

    for (const invalid of [
      undefined,
      null,
      "",
      "not-a-token",
      "v1.only-two",
      "v2.malformed.signature",
      `${version}.${payload}.short`,
      `${version}.${payload}.${"!".repeat(43)}`,
      `v1.${"!".repeat(10)}.${"A".repeat(43)}`,
      "a".repeat(5000),
      123,
    ]) {
      expect(service.verifyToken(invalid, "family-1")).toEqual({
        valid: false,
      });
    }

    expect(service.verifyToken(token, "")).toEqual({ valid: false });
    expect(service.verifyToken(token, null)).toEqual({ valid: false });
    expect(service.verifyToken(token, "x".repeat(129))).toEqual({
      valid: false,
    });
  });

  it("verifies tokens signed with the previous secret during rotation", () => {
    const clock = createMutableClock();
    const oldService = createCsrfService({
      config: createConfig({
        CSRF_SECRET: PREVIOUS_CSRF_SECRET,
        CSRF_PREVIOUS_SECRET: undefined,
      }),
      now: clock.now,
    });
    const rotatedService = createCsrfService({
      config: createConfig(),
      now: clock.now,
    });
    const serviceWithoutPrevious = createCsrfService({
      config: createConfig({ CSRF_PREVIOUS_SECRET: undefined }),
      now: clock.now,
    });
    const oldToken = oldService.generateToken("family-1");

    expect(rotatedService.verifyToken(oldToken, "family-1")).toMatchObject({
      valid: true,
      tokenFamilyId: "family-1",
    });
    expect(serviceWithoutPrevious.verifyToken(oldToken, "family-1")).toEqual({
      valid: false,
    });

    clock.advanceSeconds(CSRF_TOKEN_TTL_SECONDS + 1);
    expect(rotatedService.verifyToken(oldToken, "family-1")).toEqual({
      valid: false,
    });
  });

  it("supports configured token lifetime overrides for testing", () => {
    const clock = createMutableClock();
    const service = createCsrfService({
      config: createConfig(),
      now: clock.now,
      ttlSeconds: 30,
    });
    const token = service.generateToken("family-1");

    clock.advanceSeconds(29);
    expect(service.verifyToken(token, "family-1").valid).toBe(true);

    clock.advanceSeconds(1);
    expect(service.verifyToken(token, "family-1")).toEqual({ valid: false });
  });

  it("issues purpose-separated refresh tokens that outlive ordinary CSRF tokens", () => {
    const clock = createMutableClock();
    const service = createCsrfService({
      config: createConfig(),
      now: clock.now,
    });
    const ordinaryToken = service.generateToken("family-1");
    const refreshToken = service.generateRefreshToken("family-1");

    expect(refreshToken.startsWith("v1r.")).toBe(true);
    expect(refreshToken).not.toBe(ordinaryToken);
    expect(service.verifyRefreshToken(refreshToken)).toMatchObject({
      valid: true,
      tokenFamilyId: "family-1",
      expiresAt: new Date(clock.now().getTime() + 604800 * 1000),
    });
    expect(service.verifyRefreshToken(refreshToken, "family-1")).toMatchObject({
      valid: true,
      tokenFamilyId: "family-1",
    });
    expect(service.verifyRefreshToken(refreshToken, "family-2")).toEqual({
      valid: false,
    });
    expect(service.verifyRefreshToken(ordinaryToken)).toEqual({ valid: false });
    expect(service.verifyRefreshToken(ordinaryToken, "family-1")).toEqual({
      valid: false,
    });
    expect(service.verifyToken(refreshToken, "family-1")).toEqual({
      valid: false,
    });
    expect(service.verifyToken(refreshToken)).toEqual({ valid: false });

    clock.advanceSeconds(CSRF_TOKEN_TTL_SECONDS + 1);
    expect(service.verifyToken(ordinaryToken, "family-1")).toEqual({
      valid: false,
    });
    expect(service.verifyRefreshToken(refreshToken).valid).toBe(true);

    clock.advanceSeconds(604800 - CSRF_TOKEN_TTL_SECONDS - 1);
    expect(service.verifyRefreshToken(refreshToken)).toEqual({ valid: false });
  });

  it("caps refresh CSRF tokens at the session family's absolute expiry", () => {
    const clock = createMutableClock();
    const service = createCsrfService({
      config: createConfig(),
      now: clock.now,
    });
    const familyExpiresAt = new Date(clock.now().getTime() + 60 * 1000);
    const token = service.generateRefreshToken("family-1", {
      expiresAt: familyExpiresAt,
    });

    expect(service.verifyRefreshToken(token)).toMatchObject({
      valid: true,
      expiresAt: familyExpiresAt,
    });

    clock.advanceSeconds(59);
    expect(service.verifyRefreshToken(token).valid).toBe(true);
    clock.advanceSeconds(1);
    expect(service.verifyRefreshToken(token)).toEqual({ valid: false });

    expect(() =>
      service.generateRefreshToken("family-1", {
        expiresAt: new Date(clock.now().getTime() - 1000),
      }),
    ).toThrow(RangeError);
    expect(() =>
      service.generateToken("family-1", {
        expiresAt: new Date(clock.now().getTime() - 1000),
      }),
    ).toThrow(RangeError);
  });

  it("verifies previous-secret refresh tokens during rotation", () => {
    const clock = createMutableClock();
    const oldService = createCsrfService({
      config: createConfig({
        CSRF_SECRET: PREVIOUS_CSRF_SECRET,
        CSRF_PREVIOUS_SECRET: undefined,
      }),
      now: clock.now,
    });
    const rotatedService = createCsrfService({
      config: createConfig(),
      now: clock.now,
    });
    const oldRefreshToken = oldService.generateRefreshToken("family-1");

    expect(
      rotatedService.verifyRefreshToken(oldRefreshToken, "family-1"),
    ).toMatchObject({ valid: true, tokenFamilyId: "family-1" });
    expect(
      createCsrfService({
        config: createConfig({ CSRF_PREVIOUS_SECRET: undefined }),
        now: clock.now,
      }).verifyRefreshToken(oldRefreshToken, "family-1"),
    ).toEqual({ valid: false });
  });

  it("validates configuration and token family arguments", () => {
    expect(() => createCsrfService({ config: {} })).toThrow(TypeError);
    expect(() =>
      createCsrfService({ config: createConfig(), ttlSeconds: 0 }),
    ).toThrow(TypeError);
    expect(() =>
      createCsrfService({ config: createConfig(), ttlSeconds: 1.5 }),
    ).toThrow(TypeError);
    expect(() =>
      createCsrfService({ config: createConfig(), refreshTtlSeconds: 0 }),
    ).toThrow(TypeError);
    expect(() =>
      createCsrfService({ config: createConfig(), refreshTtlSeconds: 1.5 }),
    ).toThrow(TypeError);

    const service = createCsrfService({ config: createConfig() });

    for (const invalidFamily of [
      "",
      null,
      "x".repeat(129),
      { tokenFamilyId: "" },
    ]) {
      expect(() => service.generateToken(invalidFamily)).toThrow(TypeError);
    }
  });
});
