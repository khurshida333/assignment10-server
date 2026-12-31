// server/src/shared/cookies.js

export const ACCESS_COOKIE_NAME = "__Host-gb_access";
export const REFRESH_COOKIE_NAME = "__Secure-gb_refresh";
export const ACCESS_COOKIE_PATH = "/";
export const REFRESH_COOKIE_PATH = "/api/v1/auth";

const COOKIE_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const COOKIE_VALUE_PATTERN =
  /^[\u0021\u0023-\u002B\u002D-\u003A\u003C-\u005B\u005D-\u007E]*$/;
const COOKIE_PATH_PATTERN = /^[\u0020-\u003A\u003D-\u007E]*$/;

function resolveMaxAgeMs(defaultMaxAgeMs, overrideMaxAgeMs) {
  if (overrideMaxAgeMs === undefined) {
    return defaultMaxAgeMs;
  }

  if (!Number.isInteger(overrideMaxAgeMs) || overrideMaxAgeMs < 0) {
    throw new TypeError("Cookie maxAgeMs must be a non-negative integer.");
  }

  return overrideMaxAgeMs;
}

function createBaseCookieOptions(config, path) {
  return {
    httpOnly: true,
    secure: config.COOKIE_SECURE === true,
    sameSite: config.COOKIE_SAME_SITE,
    path,
  };
}

function assertCookieToken(token, name) {
  if (typeof token !== "string" || token.length === 0) {
    throw new TypeError(`${name} requires a non-empty token string.`);
  }
}

function serializeSameSite(sameSite) {
  const normalized =
    typeof sameSite === "string" ? sameSite.toLowerCase() : sameSite;

  switch (normalized) {
    case true:
      return "Strict";
    case "lax":
      return "Lax";
    case "strict":
      return "Strict";
    case "none":
      return "None";
    default:
      throw new TypeError("Cookie sameSite is invalid.");
  }
}

function serializeCookieHeader(name, token, options, issuedAt) {
  if (!COOKIE_NAME_PATTERN.test(name)) {
    throw new TypeError("Cookie name is invalid.");
  }

  const encodedValue = encodeURIComponent(token);

  if (!COOKIE_VALUE_PATTERN.test(encodedValue)) {
    throw new TypeError("Cookie value is invalid.");
  }

  const maxAgeMs = options.maxAge;
  const maxAgeSeconds = Math.floor(maxAgeMs / 1000);

  if (!Number.isFinite(maxAgeSeconds)) {
    throw new TypeError("Cookie maxAge is invalid.");
  }

  if (
    typeof options.path !== "string" ||
    !COOKIE_PATH_PATTERN.test(options.path)
  ) {
    throw new TypeError("Cookie path is invalid.");
  }

  if (!(issuedAt instanceof Date) || Number.isNaN(issuedAt.getTime())) {
    throw new TypeError("A valid cookie issuance time is required.");
  }

  const expiresAt = new Date(issuedAt.getTime() + maxAgeMs);

  if (Number.isNaN(expiresAt.getTime())) {
    throw new TypeError("Cookie expiration is invalid.");
  }

  let header = `${name}=${encodedValue}; Max-Age=${maxAgeSeconds}; Path=${options.path}; Expires=${expiresAt.toUTCString()}`;

  if (options.httpOnly) {
    header += "; HttpOnly";
  }

  if (options.secure) {
    header += "; Secure";
  }

  if (options.sameSite) {
    header += `; SameSite=${serializeSameSite(options.sameSite)}`;
  }

  return header;
}

export function serializeAccessCookie(
  token,
  config,
  { maxAgeMs, issuedAt } = {},
) {
  assertCookieToken(token, "serializeAccessCookie");

  return serializeCookieHeader(
    ACCESS_COOKIE_NAME,
    token,
    getAccessCookieOptions(config, { maxAgeMs }),
    issuedAt,
  );
}

export function serializeRefreshCookie(
  token,
  config,
  { maxAgeMs, issuedAt } = {},
) {
  assertCookieToken(token, "serializeRefreshCookie");

  return serializeCookieHeader(
    REFRESH_COOKIE_NAME,
    token,
    getRefreshCookieOptions(config, { maxAgeMs }),
    issuedAt,
  );
}

export function setAuthCookieHeaders(res, cookieHeaders) {
  if (
    !res ||
    typeof res.setHeader !== "function" ||
    !Array.isArray(cookieHeaders) ||
    cookieHeaders.length !== 2 ||
    typeof cookieHeaders[0] !== "string" ||
    typeof cookieHeaders[1] !== "string" ||
    !cookieHeaders[0].startsWith(`${ACCESS_COOKIE_NAME}=`) ||
    !cookieHeaders[1].startsWith(`${REFRESH_COOKIE_NAME}=`)
  ) {
    throw new TypeError(
      "Two serialized authentication cookie headers are required.",
    );
  }

  res.setHeader("Set-Cookie", [cookieHeaders[0], cookieHeaders[1]]);
}

export function getAccessCookieOptions(config, { maxAgeMs } = {}) {
  return {
    ...createBaseCookieOptions(config, ACCESS_COOKIE_PATH),
    maxAge: resolveMaxAgeMs(config.ACCESS_TOKEN_TTL_SECONDS * 1000, maxAgeMs),
  };
}

export function getRefreshCookieOptions(config, { maxAgeMs } = {}) {
  return {
    ...createBaseCookieOptions(config, REFRESH_COOKIE_PATH),
    maxAge: resolveMaxAgeMs(config.REFRESH_TOKEN_TTL_SECONDS * 1000, maxAgeMs),
  };
}

export function getClearAccessCookieOptions(config) {
  return createBaseCookieOptions(config, ACCESS_COOKIE_PATH);
}

export function getClearRefreshCookieOptions(config) {
  return createBaseCookieOptions(config, REFRESH_COOKIE_PATH);
}

export function setAccessCookie(res, token, config, options = {}) {
  assertCookieToken(token, "setAccessCookie");
  res.cookie(
    ACCESS_COOKIE_NAME,
    token,
    getAccessCookieOptions(config, options),
  );
}

export function setRefreshCookie(res, token, config, options = {}) {
  assertCookieToken(token, "setRefreshCookie");
  res.cookie(
    REFRESH_COOKIE_NAME,
    token,
    getRefreshCookieOptions(config, options),
  );
}

export function clearAccessCookie(res, config) {
  res.clearCookie(ACCESS_COOKIE_NAME, getClearAccessCookieOptions(config));
}

export function clearRefreshCookie(res, config) {
  res.clearCookie(REFRESH_COOKIE_NAME, getClearRefreshCookieOptions(config));
}

export function clearAuthCookies(res, config) {
  clearAccessCookie(res, config);
  clearRefreshCookie(res, config);
}

export function readCookie(req, name) {
  if (!req || typeof name !== "string" || name.length === 0) {
    return null;
  }

  if (
    req.cookies &&
    Object.prototype.hasOwnProperty.call(req.cookies, name) &&
    typeof req.cookies[name] === "string"
  ) {
    return req.cookies[name].length > 0 ? req.cookies[name] : null;
  }

  const header = req.headers?.cookie;

  if (typeof header !== "string" || header.length === 0) {
    return null;
  }

  for (const part of header.split(";")) {
    const separator = part.indexOf("=");

    if (separator === -1) {
      continue;
    }

    if (part.slice(0, separator).trim() !== name) {
      continue;
    }

    const rawValue = part.slice(separator + 1).trim();

    if (rawValue.length === 0) {
      return null;
    }

    try {
      return decodeURIComponent(rawValue);
    } catch {
      return null;
    }
  }

  return null;
}
