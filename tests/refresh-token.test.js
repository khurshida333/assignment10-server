// server/tests/refresh-token.test.js
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  REFRESH_TOKEN_BYTES,
  REFRESH_TOKEN_ENTROPY_BITS,
  REFRESH_TOKEN_HASH_PATTERN,
  REFRESH_TOKEN_PATTERN,
  generateRefreshToken,
  generateTokenFamilyId,
  hashRefreshToken,
  refreshTokenMatchesHash,
} from "../src/shared/refresh-token.js";

describe("refresh token primitives", () => {
  it("generates opaque URL-safe tokens with at least 256 bits of entropy", () => {
    const tokens = new Set();

    for (let index = 0; index < 50; index += 1) {
      const token = generateRefreshToken();

      expect(token).toMatch(REFRESH_TOKEN_PATTERN);
      expect(token).toHaveLength(43);
      expect(Buffer.from(token, "base64url")).toHaveLength(REFRESH_TOKEN_BYTES);
      tokens.add(token);
    }

    expect(REFRESH_TOKEN_BYTES).toBe(32);
    expect(REFRESH_TOKEN_ENTROPY_BITS).toBeGreaterThanOrEqual(256);
    expect(tokens.size).toBe(50);
  });

  it("hashes refresh tokens with lowercase SHA-256 hex", () => {
    const token = generateRefreshToken();
    const expectedHash = createHash("sha256")
      .update(token, "utf8")
      .digest("hex");

    const hash = hashRefreshToken(token);

    expect(hash).toBe(expectedHash);
    expect(hash).toMatch(REFRESH_TOKEN_HASH_PATTERN);
    expect(hash).toHaveLength(64);
    expect(hash).not.toContain(token);
    expect(hashRefreshToken(token)).toBe(hash);
    expect(hashRefreshToken(`${token}x`)).not.toBe(hash);
  });

  it("rejects empty or non-string values when hashing", () => {
    for (const invalid of ["", null, undefined, 123, {}, []]) {
      expect(() => hashRefreshToken(invalid)).toThrow(TypeError);
    }
  });

  it("compares token hashes safely and returns false for malformed inputs", () => {
    const token = generateRefreshToken();
    const otherToken = generateRefreshToken();
    const hash = hashRefreshToken(token);

    expect(refreshTokenMatchesHash(token, hash)).toBe(true);
    expect(refreshTokenMatchesHash(otherToken, hash)).toBe(false);
    expect(refreshTokenMatchesHash(token, hash.toUpperCase())).toBe(false);
    expect(refreshTokenMatchesHash(token, hash.slice(0, 63))).toBe(false);
    expect(refreshTokenMatchesHash(token, "not-a-hash")).toBe(false);
    expect(refreshTokenMatchesHash("", hash)).toBe(false);
    expect(refreshTokenMatchesHash(null, hash)).toBe(false);
    expect(refreshTokenMatchesHash(token, null)).toBe(false);
  });

  it("generates unique secure family identifiers", () => {
    const families = new Set();

    for (let index = 0; index < 25; index += 1) {
      const familyId = generateTokenFamilyId();

      expect(typeof familyId).toBe("string");
      expect(familyId.length).toBeGreaterThan(0);
      expect(familyId.length).toBeLessThanOrEqual(128);
      families.add(familyId);
    }

    expect(families.size).toBe(25);
  });
});
