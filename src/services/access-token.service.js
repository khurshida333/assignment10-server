// server/src/services/access-token.service.js
import { SignJWT, jwtVerify } from "jose";
import { AuthenticationError } from "../shared/auth-errors.js";

export const ACCESS_TOKEN_ALGORITHM = "HS256";
export const ACCESS_TOKEN_CLAIM_NAMES = Object.freeze([
  "sub",
  "sid",
  "iss",
  "aud",
  "iat",
  "exp",
]);
export const ACCESS_TOKEN_REQUIRED_CLAIMS = Object.freeze([
  "sub",
  "iss",
  "aud",
  "iat",
  "exp",
]);

const MAX_TOKEN_LENGTH = 4096;
const textEncoder = new TextEncoder();

function toSecretKey(secret) {
  return textEncoder.encode(secret);
}

function resolveIssuedAt(issuedAt, now) {
  const value = issuedAt === undefined ? now() : issuedAt;
  const date =
    value instanceof Date ? new Date(value.getTime()) : new Date(value);

  if (Number.isNaN(date.getTime())) {
    throw new TypeError("A valid token issuance time is required.");
  }

  return date;
}

function normalizeClaimValue(value) {
  if (typeof value === "string") {
    return value;
  }

  if (value !== undefined && value !== null && typeof value === "object") {
    return String(value);
  }

  return "";
}

export function createAccessTokenService({
  config,
  now = () => new Date(),
} = {}) {
  if (
    !config ||
    typeof config.JWT_ACCESS_SECRET !== "string" ||
    config.JWT_ACCESS_SECRET.length === 0 ||
    typeof config.JWT_ISSUER !== "string" ||
    typeof config.JWT_AUDIENCE !== "string" ||
    !Number.isInteger(config.ACCESS_TOKEN_TTL_SECONDS) ||
    config.ACCESS_TOKEN_TTL_SECONDS <= 0
  ) {
    throw new TypeError(
      "Access token service requires validated authentication configuration.",
    );
  }

  const currentKey = toSecretKey(config.JWT_ACCESS_SECRET);
  const verificationKeys = [currentKey];

  if (
    typeof config.JWT_ACCESS_PREVIOUS_SECRET === "string" &&
    config.JWT_ACCESS_PREVIOUS_SECRET.length > 0
  ) {
    verificationKeys.push(toSecretKey(config.JWT_ACCESS_PREVIOUS_SECRET));
  }

  async function signAccessToken({ userId, tokenFamilyId, issuedAt } = {}) {
    const subject = normalizeClaimValue(userId);
    const family = normalizeClaimValue(tokenFamilyId);

    if (subject.length === 0 || family.length === 0) {
      throw new TypeError("userId and tokenFamilyId are required.");
    }

    const issuedAtSeconds = Math.floor(
      resolveIssuedAt(issuedAt, now).getTime() / 1000,
    );
    const expiresAtSeconds = issuedAtSeconds + config.ACCESS_TOKEN_TTL_SECONDS;

    const token = await new SignJWT({ sid: family })
      .setProtectedHeader({ alg: ACCESS_TOKEN_ALGORITHM, typ: "JWT" })
      .setSubject(subject)
      .setIssuer(config.JWT_ISSUER)
      .setAudience(config.JWT_AUDIENCE)
      .setIssuedAt(issuedAtSeconds)
      .setExpirationTime(expiresAtSeconds)
      .sign(currentKey);

    return {
      token,
      expiresAt: new Date(expiresAtSeconds * 1000),
      expiresIn: config.ACCESS_TOKEN_TTL_SECONDS,
    };
  }

  async function verifyWithKey(token, key) {
    const { payload } = await jwtVerify(token, key, {
      algorithms: [ACCESS_TOKEN_ALGORITHM],
      issuer: config.JWT_ISSUER,
      audience: config.JWT_AUDIENCE,
      currentDate: now(),
      clockTolerance: 0,
      requiredClaims: ACCESS_TOKEN_REQUIRED_CLAIMS,
    });

    return payload;
  }

  async function verifyAccessToken(token) {
    if (
      typeof token !== "string" ||
      token.length === 0 ||
      token.length > MAX_TOKEN_LENGTH
    ) {
      throw new AuthenticationError();
    }

    let payload = null;

    for (const key of verificationKeys) {
      try {
        payload = await verifyWithKey(token, key);
        break;
      } catch {
        payload = null;
      }
    }

    if (!payload) {
      throw new AuthenticationError();
    }

    if (
      typeof payload.sub !== "string" ||
      payload.sub.length === 0 ||
      typeof payload.sid !== "string" ||
      payload.sid.length === 0 ||
      typeof payload.iss !== "string" ||
      payload.iss !== config.JWT_ISSUER ||
      typeof payload.aud !== "string" ||
      payload.aud !== config.JWT_AUDIENCE ||
      typeof payload.iat !== "number" ||
      !Number.isFinite(payload.iat) ||
      typeof payload.exp !== "number" ||
      !Number.isFinite(payload.exp) ||
      payload.exp <= payload.iat ||
      payload.exp - payload.iat > config.ACCESS_TOKEN_TTL_SECONDS
    ) {
      throw new AuthenticationError();
    }

    return {
      userId: payload.sub,
      tokenFamilyId: payload.sid,
      issuer: payload.iss,
      audience: payload.aud,
      issuedAt: new Date(payload.iat * 1000),
      expiresAt: new Date(payload.exp * 1000),
    };
  }

  return {
    signAccessToken,
    verifyAccessToken,
  };
}
