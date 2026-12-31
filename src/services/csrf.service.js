// server/src/services/csrf.service.js
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const CSRF_TOKEN_VERSION = "v1";
export const CSRF_REFRESH_TOKEN_VERSION = "v1r";
export const CSRF_TOKEN_PURPOSE = "request";
export const CSRF_REFRESH_TOKEN_PURPOSE = "refresh";
export const CSRF_TOKEN_TTL_SECONDS = 15 * 60;
export const CSRF_TOKEN_MAX_LENGTH = 2048;

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const HMAC_SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function resolveTokenFamilyId(value) {
  const tokenFamilyId =
    typeof value === "string" ? value : value?.tokenFamilyId;

  if (
    typeof tokenFamilyId !== "string" ||
    tokenFamilyId.length === 0 ||
    tokenFamilyId.length > 128
  ) {
    return null;
  }

  return tokenFamilyId;
}

function resolveFamilyExpirySeconds(expiresAt) {
  const date = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);

  if (!expiresAt || Number.isNaN(date.getTime())) {
    throw new TypeError("A valid session family expiry is required.");
  }

  return Math.floor(date.getTime() / 1000);
}

function resolveIssuedAtDate(issuedAt, now) {
  const value = issuedAt === undefined ? now() : issuedAt;
  const date =
    value instanceof Date ? new Date(value.getTime()) : new Date(value);

  if (Number.isNaN(date.getTime())) {
    throw new TypeError("A valid token issuance time is required.");
  }

  return date;
}

function sign(signingInput, secret) {
  return createHmac("sha256", secret)
    .update(signingInput, "utf8")
    .digest("base64url");
}

function timingSafeStringEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string") {
    return false;
  }

  const leftBuffer = Buffer.from(left, "utf8");
  const rightBuffer = Buffer.from(right, "utf8");

  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }

  return timingSafeEqual(leftBuffer, rightBuffer);
}

function hasValidSignature(signingInput, signature, secrets) {
  if (!HMAC_SIGNATURE_PATTERN.test(signature)) {
    return false;
  }

  return secrets.some((secret) =>
    timingSafeStringEqual(signature, sign(signingInput, secret)),
  );
}

function decodePayload(encodedPayload) {
  if (!BASE64URL_PATTERN.test(encodedPayload)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8"),
    );

    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
}

export function createCsrfService({
  config,
  now = () => new Date(),
  ttlSeconds = CSRF_TOKEN_TTL_SECONDS,
  refreshTtlSeconds = config?.REFRESH_TOKEN_TTL_SECONDS,
} = {}) {
  if (
    !config ||
    typeof config.CSRF_SECRET !== "string" ||
    config.CSRF_SECRET.length === 0
  ) {
    throw new TypeError(
      "CSRF service requires validated authentication configuration.",
    );
  }

  if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
    throw new TypeError("CSRF token ttlSeconds must be a positive integer.");
  }

  if (!Number.isInteger(refreshTtlSeconds) || refreshTtlSeconds <= 0) {
    throw new TypeError(
      "Refresh CSRF token ttlSeconds must be a positive integer.",
    );
  }

  const verificationSecrets = [config.CSRF_SECRET];

  if (
    typeof config.CSRF_PREVIOUS_SECRET === "string" &&
    config.CSRF_PREVIOUS_SECRET.length > 0
  ) {
    verificationSecrets.push(config.CSRF_PREVIOUS_SECRET);
  }

  function issueToken({
    tokenFamilyIdInput,
    version,
    purpose,
    lifetimeSeconds,
    familyExpiresAt,
    issuedAt,
  }) {
    const tokenFamilyId = resolveTokenFamilyId(tokenFamilyIdInput);

    if (!tokenFamilyId) {
      throw new TypeError("A valid session family id is required.");
    }

    const issuedAtSeconds = Math.floor(
      resolveIssuedAtDate(issuedAt, now).getTime() / 1000,
    );
    const maximumExpiry = issuedAtSeconds + lifetimeSeconds;
    const expiresAtSeconds =
      familyExpiresAt === undefined
        ? maximumExpiry
        : Math.min(maximumExpiry, resolveFamilyExpirySeconds(familyExpiresAt));

    if (expiresAtSeconds <= issuedAtSeconds) {
      throw new RangeError("The session family has already expired.");
    }

    const payload = {
      sid: tokenFamilyId,
      typ: purpose,
      iat: issuedAtSeconds,
      exp: expiresAtSeconds,
      nonce: randomBytes(16).toString("base64url"),
    };
    const encodedPayload = Buffer.from(
      JSON.stringify(payload),
      "utf8",
    ).toString("base64url");
    const signingInput = `${version}.${encodedPayload}`;

    return `${signingInput}.${sign(signingInput, config.CSRF_SECRET)}`;
  }

  function verifyTypedToken({
    token,
    tokenFamilyIdInput,
    version,
    purpose,
    lifetimeSeconds,
    familyBindingRequired,
  }) {
    const expectedTokenFamilyId =
      tokenFamilyIdInput === undefined
        ? null
        : resolveTokenFamilyId(tokenFamilyIdInput);

    if (
      (familyBindingRequired && !expectedTokenFamilyId) ||
      (tokenFamilyIdInput !== undefined && !expectedTokenFamilyId) ||
      typeof token !== "string" ||
      token.length === 0 ||
      token.length > CSRF_TOKEN_MAX_LENGTH
    ) {
      return { valid: false };
    }

    const parts = token.split(".");

    if (parts.length !== 3) {
      return { valid: false };
    }

    const [tokenVersion, encodedPayload, signature] = parts;

    if (tokenVersion !== version) {
      return { valid: false };
    }

    const signingInput = `${tokenVersion}.${encodedPayload}`;

    if (!hasValidSignature(signingInput, signature, verificationSecrets)) {
      return { valid: false };
    }

    const payload = decodePayload(encodedPayload);

    if (
      !payload ||
      payload.typ !== purpose ||
      typeof payload.sid !== "string" ||
      payload.sid.length === 0 ||
      payload.sid.length > 128 ||
      (expectedTokenFamilyId && payload.sid !== expectedTokenFamilyId) ||
      !Number.isInteger(payload.iat) ||
      !Number.isInteger(payload.exp) ||
      payload.exp <= payload.iat ||
      payload.exp - payload.iat > lifetimeSeconds ||
      typeof payload.nonce !== "string" ||
      payload.nonce.length === 0
    ) {
      return { valid: false };
    }

    const currentTimeSeconds = Math.floor(now().getTime() / 1000);

    if (payload.exp <= currentTimeSeconds) {
      return { valid: false };
    }

    return {
      valid: true,
      tokenFamilyId: payload.sid,
      expiresAt: new Date(payload.exp * 1000),
    };
  }

  function generateToken(tokenFamilyIdInput, { expiresAt, issuedAt } = {}) {
    return issueToken({
      tokenFamilyIdInput,
      version: CSRF_TOKEN_VERSION,
      purpose: CSRF_TOKEN_PURPOSE,
      lifetimeSeconds: ttlSeconds,
      familyExpiresAt: expiresAt,
      issuedAt,
    });
  }

  function generateRefreshToken(
    tokenFamilyIdInput,
    { expiresAt, issuedAt } = {},
  ) {
    return issueToken({
      tokenFamilyIdInput,
      version: CSRF_REFRESH_TOKEN_VERSION,
      purpose: CSRF_REFRESH_TOKEN_PURPOSE,
      lifetimeSeconds: refreshTtlSeconds,
      familyExpiresAt: expiresAt,
      issuedAt,
    });
  }

  function verifyToken(token, tokenFamilyIdInput) {
    return verifyTypedToken({
      token,
      tokenFamilyIdInput,
      version: CSRF_TOKEN_VERSION,
      purpose: CSRF_TOKEN_PURPOSE,
      lifetimeSeconds: ttlSeconds,
      familyBindingRequired: true,
    });
  }

  function verifyRefreshToken(token, tokenFamilyIdInput) {
    return verifyTypedToken({
      token,
      tokenFamilyIdInput,
      version: CSRF_REFRESH_TOKEN_VERSION,
      purpose: CSRF_REFRESH_TOKEN_PURPOSE,
      lifetimeSeconds: refreshTtlSeconds,
      familyBindingRequired: false,
    });
  }

  return {
    ttlSeconds,
    refreshTtlSeconds,
    generateToken,
    generateRefreshToken,
    verifyToken,
    verifyRefreshToken,
  };
}
