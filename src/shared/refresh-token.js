// server/src/shared/refresh-token.js
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";

export const REFRESH_TOKEN_BYTES = 32;
export const REFRESH_TOKEN_ENTROPY_BITS = REFRESH_TOKEN_BYTES * 8;
export const REFRESH_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const REFRESH_TOKEN_HASH_PATTERN = /^[a-f0-9]{64}$/;

export function generateRefreshToken() {
  return randomBytes(REFRESH_TOKEN_BYTES).toString("base64url");
}

export function generateTokenFamilyId() {
  return randomUUID();
}

export function hashRefreshToken(refreshToken) {
  if (typeof refreshToken !== "string" || refreshToken.length === 0) {
    throw new TypeError("A non-empty refresh token string is required.");
  }

  return createHash("sha256").update(refreshToken, "utf8").digest("hex");
}

export function refreshTokenMatchesHash(refreshToken, expectedHash) {
  if (
    typeof refreshToken !== "string" ||
    refreshToken.length === 0 ||
    typeof expectedHash !== "string" ||
    !REFRESH_TOKEN_HASH_PATTERN.test(expectedHash)
  ) {
    return false;
  }

  const actual = Buffer.from(hashRefreshToken(refreshToken), "hex");
  const expected = Buffer.from(expectedHash, "hex");

  if (actual.length !== expected.length) {
    return false;
  }

  return timingSafeEqual(actual, expected);
}
