// server/src/config/env.js
import "dotenv/config";
import { z } from "zod";

const NODE_ENVIRONMENTS = ["development", "test", "production"];
const LOG_LEVELS = [
  "fatal",
  "error",
  "warn",
  "info",
  "debug",
  "trace",
  "silent",
];
const DEFAULT_MONGODB_URI = "mongodb://127.0.0.1:27017";
const DEFAULT_MONGODB_DB_NAMES = Object.freeze({
  development: "greenbasket_dev",
  test: "greenbasket_test",
  production: "greenbasket",
});
const DEFAULT_SERVER_SELECTION_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_POOL_SIZE = 10;
const DEFAULT_MIN_POOL_SIZE = 1;

const DEFAULT_JWT_ISSUER = "greenbasket-api";
const DEFAULT_JWT_AUDIENCE = "greenbasket-web";
const DEFAULT_COOKIE_SAME_SITE = "lax";
const DEFAULT_TRUST_PROXY_HOPS = 0;
const MAX_TRUST_PROXY_HOPS = 10;
const MIN_SECRET_LENGTH = 32;
const APPROVED_ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const APPROVED_REFRESH_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
const RATE_LIMIT_WINDOW_SECONDS_MIN = 1;
const RATE_LIMIT_WINDOW_SECONDS_MAX = 24 * 60 * 60;
const RATE_LIMIT_MAX_MIN = 1;
const RATE_LIMIT_MAX_MAX = 10_000;
const DEFAULT_AUTH_RATE_LIMITS = Object.freeze({
  registration: Object.freeze({ windowSeconds: 3600, max: 5 }),
  login: Object.freeze({ windowSeconds: 900, max: 10 }),
  refresh: Object.freeze({ windowSeconds: 900, max: 60 }),
  logout: Object.freeze({ windowSeconds: 900, max: 30 }),
  logoutAll: Object.freeze({ windowSeconds: 900, max: 10 }),
  me: Object.freeze({ windowSeconds: 60, max: 120 }),
});
const TEST_JWT_ACCESS_SECRET =
  "greenbasket-test-only-jwt-access-signing-secret-0001";
const TEST_CSRF_SECRET = "greenbasket-test-only-csrf-signing-secret-00000002";

function emptyStringToUndefined(value) {
  if (typeof value === "string" && value.trim() === "") {
    return undefined;
  }

  return value;
}

function normalizeOptionalLowerString(value) {
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }

  if (typeof value !== "string") {
    return value;
  }

  const normalized = value.trim().toLowerCase();
  return normalized === "" ? undefined : normalized;
}

const signingSecretSchema = z.string().superRefine((value, context) => {
  if (value.length < MIN_SECRET_LENGTH) {
    context.addIssue({
      code: "custom",
      message: `must be at least ${MIN_SECRET_LENGTH} characters long`,
    });
  }

  if (value !== value.trim()) {
    context.addIssue({
      code: "custom",
      message: "must not have leading or trailing whitespace",
    });
  }

  if (/[\r\n]/.test(value)) {
    context.addIssue({
      code: "custom",
      message: "must not contain line breaks",
    });
  }
});

const optionalSigningSecretSchema = z.preprocess(
  emptyStringToUndefined,
  signingSecretSchema.optional(),
);

const accessTokenTtlSchema = z.preprocess(
  emptyStringToUndefined,
  z.coerce
    .number()
    .int()
    .default(APPROVED_ACCESS_TOKEN_TTL_SECONDS)
    .refine((value) => value === APPROVED_ACCESS_TOKEN_TTL_SECONDS, {
      message: `must remain ${APPROVED_ACCESS_TOKEN_TTL_SECONDS} seconds (15 minutes)`,
    }),
);

const refreshTokenTtlSchema = z.preprocess(
  emptyStringToUndefined,
  z.coerce
    .number()
    .int()
    .default(APPROVED_REFRESH_TOKEN_TTL_SECONDS)
    .refine((value) => value === APPROVED_REFRESH_TOKEN_TTL_SECONDS, {
      message: `must remain ${APPROVED_REFRESH_TOKEN_TTL_SECONDS} seconds (7 days)`,
    }),
);

const cookieSameSiteSchema = z.preprocess(
  normalizeOptionalLowerString,
  z.enum(["lax", "strict", "none"]).default(DEFAULT_COOKIE_SAME_SITE),
);

const cookieSecureSchema = z.preprocess(
  normalizeOptionalLowerString,
  z.enum(["true", "false"]).optional(),
);

const trustProxySchema = z.preprocess(
  emptyStringToUndefined,
  z.coerce
    .number()
    .int()
    .min(0)
    .max(MAX_TRUST_PROXY_HOPS)
    .default(DEFAULT_TRUST_PROXY_HOPS),
);

function rateLimitWindowSchema(defaultValue) {
  return z.preprocess(
    emptyStringToUndefined,
    z.coerce
      .number()
      .int()
      .min(RATE_LIMIT_WINDOW_SECONDS_MIN)
      .max(RATE_LIMIT_WINDOW_SECONDS_MAX)
      .default(defaultValue),
  );
}

function rateLimitMaxSchema(defaultValue) {
  return z.preprocess(
    emptyStringToUndefined,
    z.coerce
      .number()
      .int()
      .min(RATE_LIMIT_MAX_MIN)
      .max(RATE_LIMIT_MAX_MAX)
      .default(defaultValue),
  );
}

const envSchema = z.object({
  NODE_ENV: z.enum(NODE_ENVIRONMENTS).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(LOG_LEVELS).default("info"),
  CLIENT_URL: z.string().trim().min(1).default("http://localhost:5173"),
  CORS_ALLOWED_ORIGINS: z.string().optional(),
  MONGODB_URI: z.string().trim().min(1).optional(),
  MONGODB_DB_NAME: z
    .string()
    .trim()
    .min(1)
    .max(63)
    .regex(
      /^[A-Za-z0-9_-]+$/,
      "MONGODB_DB_NAME may only contain letters, numbers, underscores, and hyphens.",
    )
    .optional(),
  MONGODB_SERVER_SELECTION_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(DEFAULT_SERVER_SELECTION_TIMEOUT_MS),
  MONGODB_MAX_POOL_SIZE: z.coerce
    .number()
    .int()
    .positive()
    .default(DEFAULT_MAX_POOL_SIZE),
  MONGODB_MIN_POOL_SIZE: z.coerce
    .number()
    .int()
    .positive()
    .default(DEFAULT_MIN_POOL_SIZE),
  JWT_ACCESS_SECRET: optionalSigningSecretSchema,
  JWT_ACCESS_PREVIOUS_SECRET: optionalSigningSecretSchema,
  ACCESS_TOKEN_TTL_SECONDS: accessTokenTtlSchema,
  JWT_ISSUER: z.preprocess(
    emptyStringToUndefined,
    z.string().trim().min(1).max(200).default(DEFAULT_JWT_ISSUER),
  ),
  JWT_AUDIENCE: z.preprocess(
    emptyStringToUndefined,
    z.string().trim().min(1).max(200).default(DEFAULT_JWT_AUDIENCE),
  ),
  CSRF_SECRET: optionalSigningSecretSchema,
  CSRF_PREVIOUS_SECRET: optionalSigningSecretSchema,
  REFRESH_TOKEN_TTL_SECONDS: refreshTokenTtlSchema,
  GOOGLE_CLIENT_ID: z.preprocess(
    emptyStringToUndefined,
    z
      .string()
      .trim()
      .max(255)
      .regex(
        /^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/,
        "must be a Google OAuth client ID ending in .apps.googleusercontent.com",
      )
      .optional(),
  ),
  COOKIE_SAME_SITE: cookieSameSiteSchema,
  COOKIE_SECURE: cookieSecureSchema,
  TRUST_PROXY: trustProxySchema,
  AUTH_RATE_LIMIT_REGISTER_WINDOW_SECONDS: rateLimitWindowSchema(
    DEFAULT_AUTH_RATE_LIMITS.registration.windowSeconds,
  ),
  AUTH_RATE_LIMIT_REGISTER_MAX: rateLimitMaxSchema(
    DEFAULT_AUTH_RATE_LIMITS.registration.max,
  ),
  AUTH_RATE_LIMIT_LOGIN_WINDOW_SECONDS: rateLimitWindowSchema(
    DEFAULT_AUTH_RATE_LIMITS.login.windowSeconds,
  ),
  AUTH_RATE_LIMIT_LOGIN_MAX: rateLimitMaxSchema(
    DEFAULT_AUTH_RATE_LIMITS.login.max,
  ),
  AUTH_RATE_LIMIT_REFRESH_WINDOW_SECONDS: rateLimitWindowSchema(
    DEFAULT_AUTH_RATE_LIMITS.refresh.windowSeconds,
  ),
  AUTH_RATE_LIMIT_REFRESH_MAX: rateLimitMaxSchema(
    DEFAULT_AUTH_RATE_LIMITS.refresh.max,
  ),
  AUTH_RATE_LIMIT_LOGOUT_WINDOW_SECONDS: rateLimitWindowSchema(
    DEFAULT_AUTH_RATE_LIMITS.logout.windowSeconds,
  ),
  AUTH_RATE_LIMIT_LOGOUT_MAX: rateLimitMaxSchema(
    DEFAULT_AUTH_RATE_LIMITS.logout.max,
  ),
  AUTH_RATE_LIMIT_LOGOUT_ALL_WINDOW_SECONDS: rateLimitWindowSchema(
    DEFAULT_AUTH_RATE_LIMITS.logoutAll.windowSeconds,
  ),
  AUTH_RATE_LIMIT_LOGOUT_ALL_MAX: rateLimitMaxSchema(
    DEFAULT_AUTH_RATE_LIMITS.logoutAll.max,
  ),
  AUTH_RATE_LIMIT_ME_WINDOW_SECONDS: rateLimitWindowSchema(
    DEFAULT_AUTH_RATE_LIMITS.me.windowSeconds,
  ),
  AUTH_RATE_LIMIT_ME_MAX: rateLimitMaxSchema(DEFAULT_AUTH_RATE_LIMITS.me.max),
  CLOUDINARY_CLOUD_NAME: z.preprocess(
    emptyStringToUndefined,
    z
      .string()
      .trim()
      .regex(
        /^[a-z0-9][a-z0-9-]{1,62}$/,
        "must be a valid Cloudinary cloud name",
      )
      .optional(),
  ),
  CLOUDINARY_API_KEY: z.preprocess(
    emptyStringToUndefined,
    z.string().trim().min(1).max(64).optional(),
  ),
  CLOUDINARY_API_SECRET: z.preprocess(
    emptyStringToUndefined,
    z.string().trim().min(10).max(128).optional(),
  ),

  SSLCOMMERZ_STORE_ID: z.preprocess(
    emptyStringToUndefined,
    z.string().trim().min(1).max(120).optional(),
  ),
  SSLCOMMERZ_STORE_PASSWORD: z.preprocess(
    emptyStringToUndefined,
    z.string().trim().min(1).max(200).optional(),
  ),
  SSLCOMMERZ_SANDBOX: z.preprocess(
    normalizeOptionalLowerString,
    z.enum(["true", "false"]).default("true"),
  ),
  SSLCOMMERZ_API_BASE_URL: z.preprocess(
    emptyStringToUndefined,
    z.string().trim().url().optional(),
  ),
});

function configurationError(message) {
  return new Error(`Invalid environment configuration: ${message}`);
}

function normalizeOrigin(value, name) {
  const candidate = value.trim();

  if (!candidate) {
    throw configurationError(`${name} must not be empty.`);
  }

  if (candidate.includes("*")) {
    throw configurationError(`${name} must not contain a wildcard origin.`);
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw configurationError(`${name} must be a valid URL.`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw configurationError(`${name} must use http or https.`);
  }

  if (parsed.username || parsed.password) {
    throw configurationError(`${name} must not include credentials.`);
  }

  if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
    throw configurationError(
      `${name} must be an origin without a path, query, or fragment.`,
    );
  }

  return parsed.origin;
}

function parseCorsOrigins(rawValue) {
  const entries = rawValue.split(",").map((entry) => entry.trim());

  if (entries.length === 0 || entries.some((entry) => entry.length === 0)) {
    throw configurationError(
      "CORS_ALLOWED_ORIGINS must be a comma-separated list of non-empty origins.",
    );
  }

  const normalized = entries.map((entry) =>
    normalizeOrigin(entry, "CORS_ALLOWED_ORIGINS"),
  );

  return [...new Set(normalized)];
}

function invalidMongoDbUri() {
  return configurationError(
    "MONGODB_URI must be a valid MongoDB connection URI using mongodb:// or mongodb+srv://.",
  );
}

function parseMongoHost(entry, { srv }) {
  if (!entry) {
    throw invalidMongoDbUri();
  }

  let hostname;
  let port;

  if (entry.startsWith("[")) {
    const closingBracket = entry.indexOf("]");
    if (closingBracket === -1) {
      throw invalidMongoDbUri();
    }

    hostname = entry.slice(0, closingBracket + 1);
    const remainder = entry.slice(closingBracket + 1);

    if (remainder) {
      if (!/^:\d+$/.test(remainder)) {
        throw invalidMongoDbUri();
      }
      port = remainder.slice(1);
    }

    if (!/^\[[0-9A-Fa-f:.]+\]$/.test(hostname)) {
      throw invalidMongoDbUri();
    }
  } else {
    const colonIndex = entry.lastIndexOf(":");

    if (entry.indexOf(":") !== colonIndex) {
      throw invalidMongoDbUri();
    }

    hostname = colonIndex === -1 ? entry : entry.slice(0, colonIndex);
    port = colonIndex === -1 ? undefined : entry.slice(colonIndex + 1);

    if (
      !/^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(hostname) ||
      hostname.includes("..")
    ) {
      throw invalidMongoDbUri();
    }
  }

  if (port !== undefined) {
    if (srv || !/^\d+$/.test(port)) {
      throw invalidMongoDbUri();
    }

    const portNumber = Number(port);
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
      throw invalidMongoDbUri();
    }
  }

  return entry;
}

function hasDisallowedUriCharacters(value) {
  for (let index = 0; index < value.length; index += 1) {
    const characterCode = value.charCodeAt(index);
    const character = value[index];

    if (
      characterCode <= 0x20 ||
      characterCode === 0x7f ||
      character === "#" ||
      character === "*"
    ) {
      return true;
    }
  }

  return false;
}

function normalizeMongoDbUri(value) {
  const candidate = value.trim();
  const schemeMatch = /^(mongodb|mongodb\+srv):\/\/(.+)$/.exec(candidate);

  if (!schemeMatch || hasDisallowedUriCharacters(candidate)) {
    throw invalidMongoDbUri();
  }

  const [, scheme, remainder] = schemeMatch;
  const srv = scheme === "mongodb+srv";
  const authorityEnd = remainder.search(/[/?]/);
  const authority =
    authorityEnd === -1 ? remainder : remainder.slice(0, authorityEnd);

  if (!authority) {
    throw invalidMongoDbUri();
  }

  const atIndex = authority.lastIndexOf("@");
  let hostsPart = authority;

  if (atIndex !== -1) {
    const credentials = authority.slice(0, atIndex);
    hostsPart = authority.slice(atIndex + 1);

    if (
      !credentials ||
      !hostsPart ||
      !/^[^:@/?#]+(?::[^@/?#]*)?$/.test(credentials)
    ) {
      throw invalidMongoDbUri();
    }
  }

  if (!hostsPart) {
    throw invalidMongoDbUri();
  }

  const hosts = hostsPart.split(",");

  if (srv && hosts.length !== 1) {
    throw invalidMongoDbUri();
  }

  hosts.forEach((host) => parseMongoHost(host, { srv }));

  return candidate;
}

export function loadEnv(source = process.env) {
  const parsed = envSchema.safeParse({
    NODE_ENV: source.NODE_ENV,
    PORT: source.PORT,
    LOG_LEVEL: source.LOG_LEVEL,
    CLIENT_URL: source.CLIENT_URL,
    CORS_ALLOWED_ORIGINS: source.CORS_ALLOWED_ORIGINS,
    MONGODB_URI: source.MONGODB_URI,
    MONGODB_DB_NAME: source.MONGODB_DB_NAME,
    MONGODB_SERVER_SELECTION_TIMEOUT_MS:
      source.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
    MONGODB_MAX_POOL_SIZE: source.MONGODB_MAX_POOL_SIZE,
    MONGODB_MIN_POOL_SIZE: source.MONGODB_MIN_POOL_SIZE,
    JWT_ACCESS_SECRET: source.JWT_ACCESS_SECRET,
    JWT_ACCESS_PREVIOUS_SECRET: source.JWT_ACCESS_PREVIOUS_SECRET,
    ACCESS_TOKEN_TTL_SECONDS: source.ACCESS_TOKEN_TTL_SECONDS,
    JWT_ISSUER: source.JWT_ISSUER,
    JWT_AUDIENCE: source.JWT_AUDIENCE,
    CSRF_SECRET: source.CSRF_SECRET,
    CSRF_PREVIOUS_SECRET: source.CSRF_PREVIOUS_SECRET,
    REFRESH_TOKEN_TTL_SECONDS: source.REFRESH_TOKEN_TTL_SECONDS,
    GOOGLE_CLIENT_ID: source.GOOGLE_CLIENT_ID,
    COOKIE_SAME_SITE: source.COOKIE_SAME_SITE,
    COOKIE_SECURE: source.COOKIE_SECURE,
    TRUST_PROXY: source.TRUST_PROXY,
    AUTH_RATE_LIMIT_REGISTER_WINDOW_SECONDS:
      source.AUTH_RATE_LIMIT_REGISTER_WINDOW_SECONDS,
    AUTH_RATE_LIMIT_REGISTER_MAX: source.AUTH_RATE_LIMIT_REGISTER_MAX,
    AUTH_RATE_LIMIT_LOGIN_WINDOW_SECONDS:
      source.AUTH_RATE_LIMIT_LOGIN_WINDOW_SECONDS,
    AUTH_RATE_LIMIT_LOGIN_MAX: source.AUTH_RATE_LIMIT_LOGIN_MAX,
    AUTH_RATE_LIMIT_REFRESH_WINDOW_SECONDS:
      source.AUTH_RATE_LIMIT_REFRESH_WINDOW_SECONDS,
    AUTH_RATE_LIMIT_REFRESH_MAX: source.AUTH_RATE_LIMIT_REFRESH_MAX,
    AUTH_RATE_LIMIT_LOGOUT_WINDOW_SECONDS:
      source.AUTH_RATE_LIMIT_LOGOUT_WINDOW_SECONDS,
    AUTH_RATE_LIMIT_LOGOUT_MAX: source.AUTH_RATE_LIMIT_LOGOUT_MAX,
    AUTH_RATE_LIMIT_LOGOUT_ALL_WINDOW_SECONDS:
      source.AUTH_RATE_LIMIT_LOGOUT_ALL_WINDOW_SECONDS,
    AUTH_RATE_LIMIT_LOGOUT_ALL_MAX: source.AUTH_RATE_LIMIT_LOGOUT_ALL_MAX,
    AUTH_RATE_LIMIT_ME_WINDOW_SECONDS: source.AUTH_RATE_LIMIT_ME_WINDOW_SECONDS,
    AUTH_RATE_LIMIT_ME_MAX: source.AUTH_RATE_LIMIT_ME_MAX,
    CLOUDINARY_CLOUD_NAME: source.CLOUDINARY_CLOUD_NAME,
    CLOUDINARY_API_KEY: source.CLOUDINARY_API_KEY,
    CLOUDINARY_API_SECRET: source.CLOUDINARY_API_SECRET,
    SSLCOMMERZ_STORE_ID: source.SSLCOMMERZ_STORE_ID,
    SSLCOMMERZ_STORE_PASSWORD: source.SSLCOMMERZ_STORE_PASSWORD,
    SSLCOMMERZ_SANDBOX: source.SSLCOMMERZ_SANDBOX,
    SSLCOMMERZ_API_BASE_URL: source.SSLCOMMERZ_API_BASE_URL,
  });

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => {
        const field = issue.path.join(".") || "environment";
        return `${field}: ${issue.message}`;
      })
      .join("; ");

    throw configurationError(details);
  }

  const nodeEnv = parsed.data.NODE_ENV;
  const clientUrl = normalizeOrigin(parsed.data.CLIENT_URL, "CLIENT_URL");
  const corsAllowedOrigins = parseCorsOrigins(
    parsed.data.CORS_ALLOWED_ORIGINS ?? clientUrl,
  );

  let rawMongoDbUri = parsed.data.MONGODB_URI;
  if (rawMongoDbUri === undefined) {
    if (nodeEnv === "production") {
      throw configurationError(
        "MONGODB_URI: MONGODB_URI is required in production.",
      );
    }

    rawMongoDbUri = DEFAULT_MONGODB_URI;
  }

  const mongoDbUri = normalizeMongoDbUri(rawMongoDbUri);
  const mongoDbName =
    parsed.data.MONGODB_DB_NAME ?? DEFAULT_MONGODB_DB_NAMES[nodeEnv];

  if (parsed.data.MONGODB_MIN_POOL_SIZE > parsed.data.MONGODB_MAX_POOL_SIZE) {
    throw configurationError(
      "MONGODB_MIN_POOL_SIZE must not exceed MONGODB_MAX_POOL_SIZE.",
    );
  }

  const isTestEnvironment = nodeEnv === "test";
  const jwtAccessSecret =
    parsed.data.JWT_ACCESS_SECRET ??
    (isTestEnvironment ? TEST_JWT_ACCESS_SECRET : undefined);

  if (!jwtAccessSecret) {
    throw configurationError(
      "JWT_ACCESS_SECRET: JWT_ACCESS_SECRET is required outside test.",
    );
  }

  const csrfSecret =
    parsed.data.CSRF_SECRET ??
    (isTestEnvironment ? TEST_CSRF_SECRET : undefined);

  if (!csrfSecret) {
    throw configurationError(
      "CSRF_SECRET: CSRF_SECRET is required outside test.",
    );
  }

  const cookieSecure =
    parsed.data.COOKIE_SECURE === undefined
      ? nodeEnv === "production"
      : parsed.data.COOKIE_SECURE === "true";

  if (nodeEnv === "production" && !cookieSecure) {
    throw configurationError("COOKIE_SECURE must be true in production.");
  }

  if (parsed.data.COOKIE_SAME_SITE === "none" && !cookieSecure) {
    throw configurationError(
      "COOKIE_SAME_SITE: COOKIE_SAME_SITE=none requires COOKIE_SECURE=true.",
    );
  }

  const authRateLimits = Object.freeze({
    registration: Object.freeze({
      windowSeconds: parsed.data.AUTH_RATE_LIMIT_REGISTER_WINDOW_SECONDS,
      max: parsed.data.AUTH_RATE_LIMIT_REGISTER_MAX,
    }),
    login: Object.freeze({
      windowSeconds: parsed.data.AUTH_RATE_LIMIT_LOGIN_WINDOW_SECONDS,
      max: parsed.data.AUTH_RATE_LIMIT_LOGIN_MAX,
    }),
    refresh: Object.freeze({
      windowSeconds: parsed.data.AUTH_RATE_LIMIT_REFRESH_WINDOW_SECONDS,
      max: parsed.data.AUTH_RATE_LIMIT_REFRESH_MAX,
    }),
    logout: Object.freeze({
      windowSeconds: parsed.data.AUTH_RATE_LIMIT_LOGOUT_WINDOW_SECONDS,
      max: parsed.data.AUTH_RATE_LIMIT_LOGOUT_MAX,
    }),
    logoutAll: Object.freeze({
      windowSeconds: parsed.data.AUTH_RATE_LIMIT_LOGOUT_ALL_WINDOW_SECONDS,
      max: parsed.data.AUTH_RATE_LIMIT_LOGOUT_ALL_MAX,
    }),
    me: Object.freeze({
      windowSeconds: parsed.data.AUTH_RATE_LIMIT_ME_WINDOW_SECONDS,
      max: parsed.data.AUTH_RATE_LIMIT_ME_MAX,
    }),
  });

  const cloudinaryCloudName = parsed.data.CLOUDINARY_CLOUD_NAME;
  const cloudinaryApiKey = parsed.data.CLOUDINARY_API_KEY;
  const cloudinaryApiSecret = parsed.data.CLOUDINARY_API_SECRET;

  const cloudinaryProvidedCount = [
    cloudinaryCloudName,
    cloudinaryApiKey,
    cloudinaryApiSecret,
  ].filter(Boolean).length;

  if (cloudinaryProvidedCount > 0 && cloudinaryProvidedCount < 3) {
    throw configurationError(
      "Cloudinary configuration requires all three of CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET when any is provided.",
    );
  }

  const cloudinaryConfig = Object.freeze({
    enabled: cloudinaryProvidedCount === 3,
    cloudName: cloudinaryCloudName,
    apiKey: cloudinaryApiKey,
    apiSecret: cloudinaryApiSecret,
  });

  const sslcommerzStoreId = parsed.data.SSLCOMMERZ_STORE_ID;
  const sslcommerzStorePassword = parsed.data.SSLCOMMERZ_STORE_PASSWORD;
  const sslcommerzSandbox = parsed.data.SSLCOMMERZ_SANDBOX === "true";

  return Object.freeze({
    NODE_ENV: nodeEnv,
    PORT: parsed.data.PORT,
    LOG_LEVEL: parsed.data.LOG_LEVEL,
    CLIENT_URL: clientUrl,
    CORS_ALLOWED_ORIGINS: Object.freeze(corsAllowedOrigins),
    MONGODB_URI: mongoDbUri,
    MONGODB_DB_NAME: mongoDbName,
    MONGODB_SERVER_SELECTION_TIMEOUT_MS:
      parsed.data.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
    MONGODB_MAX_POOL_SIZE: parsed.data.MONGODB_MAX_POOL_SIZE,
    MONGODB_MIN_POOL_SIZE: parsed.data.MONGODB_MIN_POOL_SIZE,
    JWT_ACCESS_SECRET: jwtAccessSecret,
    JWT_ACCESS_PREVIOUS_SECRET: parsed.data.JWT_ACCESS_PREVIOUS_SECRET,
    ACCESS_TOKEN_TTL_SECONDS: parsed.data.ACCESS_TOKEN_TTL_SECONDS,
    JWT_ISSUER: parsed.data.JWT_ISSUER,
    JWT_AUDIENCE: parsed.data.JWT_AUDIENCE,
    CSRF_SECRET: csrfSecret,
    CSRF_PREVIOUS_SECRET: parsed.data.CSRF_PREVIOUS_SECRET,
    REFRESH_TOKEN_TTL_SECONDS: parsed.data.REFRESH_TOKEN_TTL_SECONDS,
    GOOGLE_CLIENT_ID: parsed.data.GOOGLE_CLIENT_ID,
    COOKIE_SAME_SITE: parsed.data.COOKIE_SAME_SITE,
    COOKIE_SECURE: cookieSecure,
    TRUST_PROXY: parsed.data.TRUST_PROXY,
    AUTH_RATE_LIMITS: authRateLimits,
    CLOUDINARY: cloudinaryConfig,
    SSLCOMMERZ: Object.freeze({
      enabled: Boolean(sslcommerzStoreId && sslcommerzStorePassword),
      storeId: sslcommerzStoreId,
      storePassword: sslcommerzStorePassword,
      sandbox: sslcommerzSandbox,
      apiBaseUrl:
        parsed.data.SSLCOMMERZ_API_BASE_URL ??
        (sslcommerzSandbox
          ? "https://sandbox.sslcommerz.com"
          : "https://securepay.sslcommerz.com"),
    }),
  });
}
