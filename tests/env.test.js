// server/tests/env.test.js
import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/config/env.js";

const EXAMPLE_ATLAS_URI =
  "mongodb+srv://demo-user:demo-pass@cluster0.example.net/?retryWrites=true&w=majority";
const VALID_JWT_ACCESS_SECRET = "test-jwt-access-secret-0123456789abcdef";
const VALID_JWT_ACCESS_PREVIOUS_SECRET =
  "test-jwt-previous-secret-0123456789abcdef";
const VALID_CSRF_SECRET = "test-csrf-signing-secret-0123456789abcdef";
const VALID_CSRF_PREVIOUS_SECRET = "test-csrf-previous-secret-0123456789abcdef";
const VALID_GOOGLE_CLIENT_ID = "1234567890-demo.apps.googleusercontent.com";
const VALID_AUTH_SECRETS = Object.freeze({
  JWT_ACCESS_SECRET: VALID_JWT_ACCESS_SECRET,
  CSRF_SECRET: VALID_CSRF_SECRET,
});

function captureError(work) {
  try {
    work();
  } catch (error) {
    return error;
  }

  throw new Error("Expected configuration validation to fail.");
}

describe("environment configuration", () => {
  it("provides safe development defaults with required secrets", () => {
    const config = loadEnv({ ...VALID_AUTH_SECRETS });

    expect(config).toEqual({
      NODE_ENV: "development",
      PORT: 4000,
      LOG_LEVEL: "info",
      CLIENT_URL: "http://localhost:5173",
      CORS_ALLOWED_ORIGINS: ["http://localhost:5173"],
      MONGODB_URI: "mongodb://127.0.0.1:27017",
      MONGODB_DB_NAME: "greenbasket_dev",
      MONGODB_SERVER_SELECTION_TIMEOUT_MS: 10000,
      MONGODB_MAX_POOL_SIZE: 10,
      MONGODB_MIN_POOL_SIZE: 1,
      JWT_ACCESS_SECRET: VALID_JWT_ACCESS_SECRET,
      JWT_ACCESS_PREVIOUS_SECRET: undefined,
      ACCESS_TOKEN_TTL_SECONDS: 900,
      JWT_ISSUER: "greenbasket-api",
      JWT_AUDIENCE: "greenbasket-web",
      CSRF_SECRET: VALID_CSRF_SECRET,
      CSRF_PREVIOUS_SECRET: undefined,
      REFRESH_TOKEN_TTL_SECONDS: 604800,
      GOOGLE_CLIENT_ID: undefined,
      COOKIE_SAME_SITE: "lax",
      COOKIE_SECURE: false,
      TRUST_PROXY: 0,
      AUTH_RATE_LIMITS: {
        registration: { windowSeconds: 3600, max: 5 },
        login: { windowSeconds: 900, max: 10 },
        refresh: { windowSeconds: 900, max: 60 },
        logout: { windowSeconds: 900, max: 30 },
        logoutAll: { windowSeconds: 900, max: 10 },
        me: { windowSeconds: 60, max: 120 },
      },
      CLOUDINARY: {
        enabled: false,
        cloudName: undefined,
        apiKey: undefined,
        apiSecret: undefined,
      },
      SSLCOMMERZ: {
        enabled: false,
        storeId: undefined,
        storePassword: undefined,
        sandbox: true,
        apiBaseUrl: "https://sandbox.sslcommerz.com",
      },
    });
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.CORS_ALLOWED_ORIGINS)).toBe(true);
    expect(Object.isFrozen(config.AUTH_RATE_LIMITS)).toBe(true);
    expect(Object.isFrozen(config.AUTH_RATE_LIMITS.login)).toBe(true);
  });

  it("uses a separate isolated default database name in test mode", () => {
    const config = loadEnv({ NODE_ENV: "test" });

    expect(config.MONGODB_DB_NAME).toBe("greenbasket_test");
    expect(config.MONGODB_URI).toBe("mongodb://127.0.0.1:27017");
  });

  it("parses, normalizes, and deduplicates CORS origins", () => {
    const config = loadEnv({
      ...VALID_AUTH_SECRETS,
      PORT: "5000",
      CLIENT_URL: "https://app.example.com/",
      CORS_ALLOWED_ORIGINS:
        " https://app.example.com , http://localhost:5173/ , https://app.example.com ",
    });

    expect(config.PORT).toBe(5000);
    expect(config.CLIENT_URL).toBe("https://app.example.com");
    expect(config.CORS_ALLOWED_ORIGINS).toEqual([
      "https://app.example.com",
      "http://localhost:5173",
    ]);
  });

  it("parses valid MongoDB connection and pool settings", () => {
    const config = loadEnv({
      ...VALID_AUTH_SECRETS,
      MONGODB_URI: `  ${EXAMPLE_ATLAS_URI}  `,
      MONGODB_DB_NAME: "greenbasket_staging_copy",
      MONGODB_SERVER_SELECTION_TIMEOUT_MS: "7500",
      MONGODB_MAX_POOL_SIZE: "20",
      MONGODB_MIN_POOL_SIZE: "4",
    });

    expect(config.MONGODB_URI).toBe(EXAMPLE_ATLAS_URI);
    expect(config.MONGODB_DB_NAME).toBe("greenbasket_staging_copy");
    expect(config.MONGODB_SERVER_SELECTION_TIMEOUT_MS).toBe(7500);
    expect(config.MONGODB_MAX_POOL_SIZE).toBe(20);
    expect(config.MONGODB_MIN_POOL_SIZE).toBe(4);
  });

  it("accepts standard MongoDB URIs with credentials and multiple hosts", () => {
    const config = loadEnv({
      ...VALID_AUTH_SECRETS,
      MONGODB_URI:
        "mongodb://demo-user:demo-pass@db1.example.net:27017,db2.example.net:27018/greenbasket?replicaSet=rs0",
    });

    expect(config.MONGODB_URI).toContain("db1.example.net:27017");
  });

  it("requires a valid MongoDB URI in production", () => {
    expect(() => loadEnv({ NODE_ENV: "production" })).toThrowError(
      /Invalid environment configuration: MONGODB_URI: MONGODB_URI is required in production\./,
    );

    const config = loadEnv({
      ...VALID_AUTH_SECRETS,
      NODE_ENV: "production",
      MONGODB_URI: EXAMPLE_ATLAS_URI,
    });

    expect(config.NODE_ENV).toBe("production");
    expect(config.MONGODB_URI).toBe(EXAMPLE_ATLAS_URI);
    expect(config.MONGODB_DB_NAME).toBe("greenbasket");
    expect(config.COOKIE_SECURE).toBe(true);
    expect(config.TRUST_PROXY).toBe(0);
  });

  it.each([
    ["NODE_ENV", { NODE_ENV: "staging" }],
    ["PORT", { PORT: "70000" }],
    ["PORT", { PORT: "not-a-port" }],
    ["LOG_LEVEL", { LOG_LEVEL: "verbose" }],
    ["CLIENT_URL", { CLIENT_URL: "not-a-url" }],
    ["CLIENT_URL", { CLIENT_URL: "https://app.example.com/login" }],
    ["CORS_ALLOWED_ORIGINS", { CORS_ALLOWED_ORIGINS: "*" }],
    [
      "CORS_ALLOWED_ORIGINS",
      { CORS_ALLOWED_ORIGINS: "https://a.example,,https://b.example" },
    ],
    [
      "CORS_ALLOWED_ORIGINS",
      { CORS_ALLOWED_ORIGINS: "https://user:pass@app.example.com" },
    ],
    ["CORS_ALLOWED_ORIGINS", { CORS_ALLOWED_ORIGINS: "ftp://app.example.com" }],
  ])("rejects invalid %s values", (field, source) => {
    expect(() => loadEnv(source)).toThrowError(
      /Invalid environment configuration/,
    );
    expect(() => loadEnv(source)).toThrowError(new RegExp(field));
  });

  it.each([
    ["empty", ""],
    ["wrong scheme", "http://localhost:27017"],
    ["missing host", "mongodb://"],
    ["missing host with credentials", "mongodb://user:pass@:27017/db"],
    ["invalid port", "mongodb://localhost:99999"],
    ["non-numeric port", "mongodb://localhost:port"],
    ["whitespace inside URI", "mongodb://localhost:27017/green basket"],
    ["fragment", "mongodb://localhost:27017/db#fragment"],
    [
      "SRV with multiple hosts",
      "mongodb+srv://db1.example.net,db2.example.net",
    ],
    ["SRV with explicit port", "mongodb+srv://cluster.example.net:27017"],
    ["wildcard host", "mongodb://*.example.net"],
    ["unsafe credentials format", "mongodb://user@@host.example.net"],
  ])("rejects an invalid MongoDB URI (%s)", (_label, MONGODB_URI) => {
    expect(() => loadEnv({ MONGODB_URI })).toThrowError(
      /Invalid environment configuration: MONGODB_URI/,
    );
  });

  it("reports a clear format error for malformed non-empty MongoDB URIs", () => {
    expect(() =>
      loadEnv({ MONGODB_URI: "http://localhost:27017" }),
    ).toThrowError(
      /Invalid environment configuration: MONGODB_URI must be a valid MongoDB connection URI/,
    );
  });

  it("does not include URI credentials in validation errors", () => {
    const secretUri = "mongodb://secret-user:super-secret@:27017/greenbasket";

    expect(() => loadEnv({ MONGODB_URI: secretUri })).toThrowError(
      /MONGODB_URI must be a valid MongoDB connection URI/,
    );

    try {
      loadEnv({ MONGODB_URI: secretUri });
    } catch (error) {
      expect(error.message).not.toContain("secret-user");
      expect(error.message).not.toContain("super-secret");
      expect(error.message).not.toContain(secretUri);
    }
  });

  it.each([
    ["MONGODB_DB_NAME", { MONGODB_DB_NAME: "" }],
    ["MONGODB_DB_NAME", { MONGODB_DB_NAME: "bad/name" }],
    ["MONGODB_DB_NAME", { MONGODB_DB_NAME: "bad name" }],
    [
      "MONGODB_SERVER_SELECTION_TIMEOUT_MS",
      { MONGODB_SERVER_SELECTION_TIMEOUT_MS: "0" },
    ],
    [
      "MONGODB_SERVER_SELECTION_TIMEOUT_MS",
      { MONGODB_SERVER_SELECTION_TIMEOUT_MS: "-1" },
    ],
    [
      "MONGODB_SERVER_SELECTION_TIMEOUT_MS",
      { MONGODB_SERVER_SELECTION_TIMEOUT_MS: "1.5" },
    ],
    [
      "MONGODB_SERVER_SELECTION_TIMEOUT_MS",
      { MONGODB_SERVER_SELECTION_TIMEOUT_MS: "abc" },
    ],
    ["MONGODB_MAX_POOL_SIZE", { MONGODB_MAX_POOL_SIZE: "0" }],
    ["MONGODB_MAX_POOL_SIZE", { MONGODB_MAX_POOL_SIZE: "-5" }],
    ["MONGODB_MAX_POOL_SIZE", { MONGODB_MAX_POOL_SIZE: "2.5" }],
    ["MONGODB_MAX_POOL_SIZE", { MONGODB_MAX_POOL_SIZE: "abc" }],
    ["MONGODB_MIN_POOL_SIZE", { MONGODB_MIN_POOL_SIZE: "0" }],
    ["MONGODB_MIN_POOL_SIZE", { MONGODB_MIN_POOL_SIZE: "-1" }],
    ["MONGODB_MIN_POOL_SIZE", { MONGODB_MIN_POOL_SIZE: "1.5" }],
    ["MONGODB_MIN_POOL_SIZE", { MONGODB_MIN_POOL_SIZE: "abc" }],
  ])("rejects invalid %s values", (field, source) => {
    expect(() => loadEnv(source)).toThrowError(
      /Invalid environment configuration/,
    );
    expect(() => loadEnv(source)).toThrowError(new RegExp(field));
  });

  it("rejects a minimum pool size larger than the maximum", () => {
    expect(() =>
      loadEnv({
        MONGODB_MIN_POOL_SIZE: "11",
        MONGODB_MAX_POOL_SIZE: "10",
      }),
    ).toThrowError(
      /Invalid environment configuration: MONGODB_MIN_POOL_SIZE must not exceed MONGODB_MAX_POOL_SIZE\./,
    );
  });
});

describe("authentication environment configuration", () => {
  it("uses deterministic test-only secrets when test secrets are omitted", () => {
    const first = loadEnv({ NODE_ENV: "test" });
    const second = loadEnv({ NODE_ENV: "test" });

    expect(first).toEqual(second);
    expect(first.JWT_ACCESS_SECRET).toHaveLength(52);
    expect(first.CSRF_SECRET).toHaveLength(50);
    expect(first.JWT_ACCESS_SECRET).not.toBe(first.CSRF_SECRET);
    expect(first.COOKIE_SECURE).toBe(false);
    expect(first.TRUST_PROXY).toBe(0);
  });

  it("requires strong access and CSRF secrets outside test mode", () => {
    expect(() => loadEnv({})).toThrowError(
      /JWT_ACCESS_SECRET: JWT_ACCESS_SECRET is required outside test\./,
    );
    expect(() =>
      loadEnv({ JWT_ACCESS_SECRET: VALID_JWT_ACCESS_SECRET }),
    ).toThrowError(/CSRF_SECRET: CSRF_SECRET is required outside test\./);

    const productionBase = {
      NODE_ENV: "production",
      MONGODB_URI: EXAMPLE_ATLAS_URI,
    };

    expect(() => loadEnv(productionBase)).toThrowError(
      /JWT_ACCESS_SECRET: JWT_ACCESS_SECRET is required outside test\./,
    );
    expect(() =>
      loadEnv({
        ...productionBase,
        JWT_ACCESS_SECRET: VALID_JWT_ACCESS_SECRET,
      }),
    ).toThrowError(/CSRF_SECRET: CSRF_SECRET is required outside test\./);
  });

  it("requires all-or-nothing Cloudinary configuration", () => {
    expect(() =>
      loadEnv({
        ...VALID_AUTH_SECRETS,
        CLOUDINARY_CLOUD_NAME: "demo-cloud",
      }),
    ).toThrowError(/Cloudinary configuration requires all three/);

    const config = loadEnv({
      ...VALID_AUTH_SECRETS,
      CLOUDINARY_CLOUD_NAME: "demo-cloud",
      CLOUDINARY_API_KEY: "1234567890",
      CLOUDINARY_API_SECRET: "secret-secret-123",
    });

    expect(config.CLOUDINARY).toEqual({
      enabled: true,
      cloudName: "demo-cloud",
      apiKey: "1234567890",
      apiSecret: "secret-secret-123",
    });
  });
  it("accepts current and previous secrets and omits blank optional values", () => {
    const config = loadEnv({
      ...VALID_AUTH_SECRETS,
      JWT_ACCESS_PREVIOUS_SECRET: VALID_JWT_ACCESS_PREVIOUS_SECRET,
      CSRF_PREVIOUS_SECRET: VALID_CSRF_PREVIOUS_SECRET,
    });

    expect(config.JWT_ACCESS_SECRET).toBe(VALID_JWT_ACCESS_SECRET);
    expect(config.JWT_ACCESS_PREVIOUS_SECRET).toBe(
      VALID_JWT_ACCESS_PREVIOUS_SECRET,
    );
    expect(config.CSRF_SECRET).toBe(VALID_CSRF_SECRET);
    expect(config.CSRF_PREVIOUS_SECRET).toBe(VALID_CSRF_PREVIOUS_SECRET);

    const blankPrevious = loadEnv({
      ...VALID_AUTH_SECRETS,
      JWT_ACCESS_PREVIOUS_SECRET: "   ",
      CSRF_PREVIOUS_SECRET: "",
    });

    expect(blankPrevious.JWT_ACCESS_PREVIOUS_SECRET).toBeUndefined();
    expect(blankPrevious.CSRF_PREVIOUS_SECRET).toBeUndefined();
  });

  it.each([
    ["JWT_ACCESS_SECRET", { JWT_ACCESS_SECRET: "too-short" }],
    [
      "JWT_ACCESS_PREVIOUS_SECRET",
      { JWT_ACCESS_PREVIOUS_SECRET: "x".repeat(31) },
    ],
    ["CSRF_SECRET", { CSRF_SECRET: "too-short-csrf" }],
    ["CSRF_PREVIOUS_SECRET", { CSRF_PREVIOUS_SECRET: "y".repeat(31) }],
  ])("rejects a short %s value", (field, override) => {
    expect(() =>
      loadEnv({
        ...VALID_AUTH_SECRETS,
        ...override,
      }),
    ).toThrowError(
      new RegExp(
        `${field}: .*must be at least 32 characters long|Invalid environment configuration`,
      ),
    );
  });

  it("does not expose secret values in validation errors", () => {
    const weakAccessSecret = "weak-access-secret-value";
    const weakCsrfSecret = "weak-csrf-secret-value";
    const accessError = captureError(() =>
      loadEnv({
        JWT_ACCESS_SECRET: weakAccessSecret,
        CSRF_SECRET: VALID_CSRF_SECRET,
      }),
    );
    const csrfError = captureError(() =>
      loadEnv({
        JWT_ACCESS_SECRET: VALID_JWT_ACCESS_SECRET,
        CSRF_SECRET: weakCsrfSecret,
      }),
    );
    const whitespaceError = captureError(() =>
      loadEnv({
        JWT_ACCESS_SECRET: ` ${VALID_JWT_ACCESS_SECRET}`,
        CSRF_SECRET: VALID_CSRF_SECRET,
      }),
    );

    for (const [error, secret] of [
      [accessError, weakAccessSecret],
      [accessError, VALID_CSRF_SECRET],
      [csrfError, weakCsrfSecret],
      [csrfError, VALID_JWT_ACCESS_SECRET],
      [whitespaceError, VALID_JWT_ACCESS_SECRET],
      [whitespaceError, VALID_CSRF_SECRET],
    ]) {
      expect(error.message).not.toContain(secret);
    }
  });

  it("rejects secrets with surrounding whitespace or line breaks", () => {
    expect(() =>
      loadEnv({
        JWT_ACCESS_SECRET: `${VALID_JWT_ACCESS_SECRET} `,
        CSRF_SECRET: VALID_CSRF_SECRET,
      }),
    ).toThrowError(/must not have leading or trailing whitespace/);

    expect(() =>
      loadEnv({
        JWT_ACCESS_SECRET: `${VALID_JWT_ACCESS_SECRET}\n`,
        CSRF_SECRET: VALID_CSRF_SECRET,
      }),
    ).toThrowError(/must not contain line breaks|must not have leading/);
  });

  it("fixes the approved access and refresh lifetimes", () => {
    const config = loadEnv({
      ...VALID_AUTH_SECRETS,
      ACCESS_TOKEN_TTL_SECONDS: "900",
      REFRESH_TOKEN_TTL_SECONDS: "604800",
    });

    expect(config.ACCESS_TOKEN_TTL_SECONDS).toBe(900);
    expect(config.REFRESH_TOKEN_TTL_SECONDS).toBe(604800);

    expect(() =>
      loadEnv({
        ...VALID_AUTH_SECRETS,
        ACCESS_TOKEN_TTL_SECONDS: "901",
      }),
    ).toThrowError(/ACCESS_TOKEN_TTL_SECONDS: must remain 900 seconds/);

    expect(() =>
      loadEnv({
        ...VALID_AUTH_SECRETS,
        REFRESH_TOKEN_TTL_SECONDS: "604801",
      }),
    ).toThrowError(/REFRESH_TOKEN_TTL_SECONDS: must remain 604800 seconds/);
  });

  it("validates and trims token issuer and audience", () => {
    const config = loadEnv({
      ...VALID_AUTH_SECRETS,
      JWT_ISSUER: "  https://api.greenbasket.example  ",
      JWT_AUDIENCE: "  greenbasket-admin  ",
    });

    expect(config.JWT_ISSUER).toBe("https://api.greenbasket.example");
    expect(config.JWT_AUDIENCE).toBe("greenbasket-admin");

    expect(() =>
      loadEnv({
        ...VALID_AUTH_SECRETS,
        JWT_ISSUER: "x".repeat(201),
      }),
    ).toThrowError(/JWT_ISSUER/);

    expect(() =>
      loadEnv({
        ...VALID_AUTH_SECRETS,
        JWT_AUDIENCE: "x".repeat(201),
      }),
    ).toThrowError(/JWT_AUDIENCE/);
  });

  it("validates the optional Google Identity Services client ID", () => {
    const config = loadEnv({
      ...VALID_AUTH_SECRETS,
      GOOGLE_CLIENT_ID: ` ${VALID_GOOGLE_CLIENT_ID} `,
    });

    expect(config.GOOGLE_CLIENT_ID).toBe(VALID_GOOGLE_CLIENT_ID);

    const blank = loadEnv({
      ...VALID_AUTH_SECRETS,
      GOOGLE_CLIENT_ID: " ",
    });
    expect(blank.GOOGLE_CLIENT_ID).toBeUndefined();

    expect(() =>
      loadEnv({
        ...VALID_AUTH_SECRETS,
        GOOGLE_CLIENT_ID: "not-a-google-client-id",
      }),
    ).toThrowError(
      /GOOGLE_CLIENT_ID: must be a Google OAuth client ID ending in \.apps\.googleusercontent\.com/,
    );
  });

  it("defaults cookie settings safely by environment", () => {
    const development = loadEnv({ ...VALID_AUTH_SECRETS });
    const test = loadEnv({ NODE_ENV: "test" });
    const production = loadEnv({
      ...VALID_AUTH_SECRETS,
      NODE_ENV: "production",
      MONGODB_URI: EXAMPLE_ATLAS_URI,
    });

    expect(development.COOKIE_SAME_SITE).toBe("lax");
    expect(development.COOKIE_SECURE).toBe(false);
    expect(test.COOKIE_SAME_SITE).toBe("lax");
    expect(test.COOKIE_SECURE).toBe(false);
    expect(production.COOKIE_SAME_SITE).toBe("lax");
    expect(production.COOKIE_SECURE).toBe(true);
  });

  it("normalizes cookie SameSite and Secure values", () => {
    const config = loadEnv({
      ...VALID_AUTH_SECRETS,
      COOKIE_SAME_SITE: " Strict ",
      COOKIE_SECURE: "TRUE",
    });

    expect(config.COOKIE_SAME_SITE).toBe("strict");
    expect(config.COOKIE_SECURE).toBe(true);

    const crossSite = loadEnv({
      ...VALID_AUTH_SECRETS,
      COOKIE_SAME_SITE: "None",
      COOKIE_SECURE: "true",
    });

    expect(crossSite.COOKIE_SAME_SITE).toBe("none");
    expect(crossSite.COOKIE_SECURE).toBe(true);
  });

  it("rejects insecure production cookies and SameSite=None without Secure", () => {
    expect(() =>
      loadEnv({
        ...VALID_AUTH_SECRETS,
        NODE_ENV: "production",
        MONGODB_URI: EXAMPLE_ATLAS_URI,
        COOKIE_SECURE: "false",
      }),
    ).toThrowError(
      /Invalid environment configuration: COOKIE_SECURE must be true in production\./,
    );

    expect(() =>
      loadEnv({
        ...VALID_AUTH_SECRETS,
        COOKIE_SAME_SITE: "none",
        COOKIE_SECURE: "false",
      }),
    ).toThrowError(
      /Invalid environment configuration: COOKIE_SAME_SITE: COOKIE_SAME_SITE=none requires COOKIE_SECURE=true\./,
    );

    expect(() =>
      loadEnv({
        ...VALID_AUTH_SECRETS,
        COOKIE_SAME_SITE: "unspecified",
      }),
    ).toThrowError(/COOKIE_SAME_SITE/);

    expect(() =>
      loadEnv({
        ...VALID_AUTH_SECRETS,
        COOKIE_SECURE: "yes",
      }),
    ).toThrowError(/COOKIE_SECURE/);
  });

  it("validates explicit proxy-trust hop counts", () => {
    const defaultConfig = loadEnv({ ...VALID_AUTH_SECRETS });
    const singleProxy = loadEnv({
      ...VALID_AUTH_SECRETS,
      TRUST_PROXY: "1",
    });
    const maximum = loadEnv({
      ...VALID_AUTH_SECRETS,
      TRUST_PROXY: "10",
    });

    expect(defaultConfig.TRUST_PROXY).toBe(0);
    expect(singleProxy.TRUST_PROXY).toBe(1);
    expect(maximum.TRUST_PROXY).toBe(10);

    for (const TRUST_PROXY of ["-1", "1.5", "11", "true", "abc"]) {
      expect(() =>
        loadEnv({
          ...VALID_AUTH_SECRETS,
          TRUST_PROXY,
        }),
      ).toThrowError(/TRUST_PROXY/);
    }
  });
});

describe("authentication rate-limit environment configuration", () => {
  const RATE_LIMIT_VARIABLES = [
    [
      "AUTH_RATE_LIMIT_REGISTER_WINDOW_SECONDS",
      "registration",
      "windowSeconds",
      3600,
    ],
    ["AUTH_RATE_LIMIT_REGISTER_MAX", "registration", "max", 5],
    ["AUTH_RATE_LIMIT_LOGIN_WINDOW_SECONDS", "login", "windowSeconds", 900],
    ["AUTH_RATE_LIMIT_LOGIN_MAX", "login", "max", 10],
    ["AUTH_RATE_LIMIT_REFRESH_WINDOW_SECONDS", "refresh", "windowSeconds", 900],
    ["AUTH_RATE_LIMIT_REFRESH_MAX", "refresh", "max", 60],
    ["AUTH_RATE_LIMIT_LOGOUT_WINDOW_SECONDS", "logout", "windowSeconds", 900],
    ["AUTH_RATE_LIMIT_LOGOUT_MAX", "logout", "max", 30],
    [
      "AUTH_RATE_LIMIT_LOGOUT_ALL_WINDOW_SECONDS",
      "logoutAll",
      "windowSeconds",
      900,
    ],
    ["AUTH_RATE_LIMIT_LOGOUT_ALL_MAX", "logoutAll", "max", 10],
    ["AUTH_RATE_LIMIT_ME_WINDOW_SECONDS", "me", "windowSeconds", 60],
    ["AUTH_RATE_LIMIT_ME_MAX", "me", "max", 120],
  ];

  it.each(RATE_LIMIT_VARIABLES)(
    "uses and validates %s",
    (variable, policy, field, defaultValue) => {
      expect(
        loadEnv({ ...VALID_AUTH_SECRETS }).AUTH_RATE_LIMITS[policy][field],
      ).toBe(defaultValue);

      const customConfig = loadEnv({
        ...VALID_AUTH_SECRETS,
        [variable]: "7",
      });
      expect(customConfig.AUTH_RATE_LIMITS[policy][field]).toBe(7);

      const invalidValues = variable.endsWith("_MAX")
        ? ["0", "-1", "1.5", "10001", "not-a-number"]
        : ["0", "-1", "1.5", "86401", "not-a-number"];
      for (const invalidValue of invalidValues) {
        expect(() =>
          loadEnv({ ...VALID_AUTH_SECRETS, [variable]: invalidValue }),
        ).toThrowError(new RegExp(variable));
      }
    },
  );

  it("accepts the documented upper boundaries", () => {
    const config = loadEnv({
      ...VALID_AUTH_SECRETS,
      AUTH_RATE_LIMIT_REGISTER_WINDOW_SECONDS: "86400",
      AUTH_RATE_LIMIT_REGISTER_MAX: "10000",
    });

    expect(config.AUTH_RATE_LIMITS.registration).toEqual({
      windowSeconds: 86400,
      max: 10000,
    });
  });

  it("uses defaults for omitted or empty values without treating them as secrets", () => {
    const config = loadEnv({
      ...VALID_AUTH_SECRETS,
      AUTH_RATE_LIMIT_LOGIN_WINDOW_SECONDS: "",
      AUTH_RATE_LIMIT_LOGIN_MAX: "   ",
    });

    expect(config.AUTH_RATE_LIMITS.login).toEqual({
      windowSeconds: 900,
      max: 10,
    });
  });
});
