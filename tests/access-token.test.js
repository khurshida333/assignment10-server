// server/tests/access-token.test.js
import { SignJWT, decodeJwt } from "jose";
import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/config/env.js";
import { createAccessTokenService } from "../src/services/access-token.service.js";
import { AuthenticationError } from "../src/shared/auth-errors.js";

const CURRENT_SECRET = "current-access-token-signing-secret-0000000001";
const PREVIOUS_SECRET = "previous-access-token-signing-secret-000000002";
const OTHER_SECRET = "other-access-token-signing-secret-000000000003";

function createConfig(overrides = {}) {
  return loadEnv({
    NODE_ENV: "test",
    JWT_ACCESS_SECRET: CURRENT_SECRET,
    CSRF_SECRET: "csrf-signing-secret-0000000000000000000000001",
    JWT_ISSUER: "greenbasket-api",
    JWT_AUDIENCE: "greenbasket-web",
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

function encodeSegment(value) {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

async function expectAuthenticationError(promise) {
  let caughtError;

  try {
    await promise;
  } catch (error) {
    caughtError = error;
  }

  expect(caughtError).toBeInstanceOf(AuthenticationError);
  expect(caughtError).toMatchObject({
    statusCode: 401,
    code: "UNAUTHENTICATED",
    message: "Authentication is required.",
    expose: true,
  });
  return caughtError;
}

describe("access token service", () => {
  it("signs HS256 tokens with exactly the approved claims and 15-minute lifetime", async () => {
    const config = createConfig();
    const clock = createMutableClock();
    const service = createAccessTokenService({ config, now: clock.now });
    const issuedAtSeconds = Math.floor(clock.now().getTime() / 1000);

    const result = await service.signAccessToken({
      userId: "507f1f77bcf86cd799439011",
      tokenFamilyId: "session-family-1",
    });

    expect(result.expiresIn).toBe(900);
    expect(result.expiresAt).toEqual(new Date((issuedAtSeconds + 900) * 1000));

    const header = JSON.parse(
      Buffer.from(result.token.split(".")[0], "base64url").toString("utf8"),
    );
    const payload = decodeJwt(result.token);

    expect(header).toMatchObject({ alg: "HS256", typ: "JWT" });
    expect(Object.keys(payload).sort()).toEqual(
      ["aud", "exp", "iat", "iss", "sid", "sub"].sort(),
    );
    expect(payload).toEqual({
      sub: "507f1f77bcf86cd799439011",
      sid: "session-family-1",
      iss: "greenbasket-api",
      aud: "greenbasket-web",
      iat: issuedAtSeconds,
      exp: issuedAtSeconds + 900,
    });

    await expect(service.verifyAccessToken(result.token)).resolves.toEqual({
      userId: "507f1f77bcf86cd799439011",
      tokenFamilyId: "session-family-1",
      issuer: "greenbasket-api",
      audience: "greenbasket-web",
      issuedAt: new Date(issuedAtSeconds * 1000),
      expiresAt: new Date((issuedAtSeconds + 900) * 1000),
    });
  });

  it("rejects expired tokens and accepts tokens up to the lifetime boundary", async () => {
    const config = createConfig();
    const clock = createMutableClock();
    const service = createAccessTokenService({ config, now: clock.now });
    const { token } = await service.signAccessToken({
      userId: "user-1",
      tokenFamilyId: "family-1",
    });

    clock.advanceSeconds(899);
    await expect(service.verifyAccessToken(token)).resolves.toMatchObject({
      userId: "user-1",
      tokenFamilyId: "family-1",
    });

    clock.advanceSeconds(1);
    await expectAuthenticationError(service.verifyAccessToken(token));
  });

  it("rejects an invalid signature and malformed tokens without leaking details", async () => {
    const config = createConfig();
    const clock = createMutableClock();
    const service = createAccessTokenService({ config, now: clock.now });
    const { token } = await service.signAccessToken({
      userId: "user-1",
      tokenFamilyId: "family-1",
    });
    const parts = token.split(".");
    const tamperedPayload = {
      ...decodeJwt(token),
      sub: "attacker-user",
    };
    const tamperedToken = `${parts[0]}.${encodeSegment(tamperedPayload)}.${parts[2]}`;

    const tamperedError = await expectAuthenticationError(
      service.verifyAccessToken(tamperedToken),
    );
    expect(tamperedError.message).not.toContain(token);
    expect(tamperedError.message).not.toContain(CURRENT_SECRET);

    const otherService = createAccessTokenService({
      config: createConfig({ JWT_ACCESS_SECRET: OTHER_SECRET }),
      now: clock.now,
    });
    const otherToken = await otherService.signAccessToken({
      userId: "user-1",
      tokenFamilyId: "family-1",
    });

    await expectAuthenticationError(service.verifyAccessToken(otherToken));

    for (const malformed of [
      "",
      "not-a-jwt",
      "a.b",
      "a.b.c",
      null,
      undefined,
      123,
      `${"a".repeat(5000)}`,
    ]) {
      await expectAuthenticationError(service.verifyAccessToken(malformed));
    }
  });

  it("rejects tokens with the wrong issuer or audience", async () => {
    const clock = createMutableClock();
    const verifier = createAccessTokenService({
      config: createConfig(),
      now: clock.now,
    });
    const wrongIssuer = createAccessTokenService({
      config: createConfig({ JWT_ISSUER: "other-issuer" }),
      now: clock.now,
    });
    const wrongAudience = createAccessTokenService({
      config: createConfig({ JWT_AUDIENCE: "other-audience" }),
      now: clock.now,
    });

    const issuerToken = await wrongIssuer.signAccessToken({
      userId: "user-1",
      tokenFamilyId: "family-1",
    });
    const audienceToken = await wrongAudience.signAccessToken({
      userId: "user-1",
      tokenFamilyId: "family-1",
    });

    await expectAuthenticationError(verifier.verifyAccessToken(issuerToken));
    await expectAuthenticationError(verifier.verifyAccessToken(audienceToken));
  });

  it("verifies tokens signed with the previous secret during key rotation", async () => {
    const clock = createMutableClock();
    const oldSigner = createAccessTokenService({
      config: createConfig({ JWT_ACCESS_SECRET: PREVIOUS_SECRET }),
      now: clock.now,
    });
    const rotatedVerifier = createAccessTokenService({
      config: createConfig({
        JWT_ACCESS_SECRET: CURRENT_SECRET,
        JWT_ACCESS_PREVIOUS_SECRET: PREVIOUS_SECRET,
      }),
      now: clock.now,
    });
    const verifierWithoutPrevious = createAccessTokenService({
      config: createConfig({ JWT_ACCESS_SECRET: CURRENT_SECRET }),
      now: clock.now,
    });

    const { token } = await oldSigner.signAccessToken({
      userId: "user-1",
      tokenFamilyId: "family-1",
    });

    await expect(
      rotatedVerifier.verifyAccessToken(token),
    ).resolves.toMatchObject({
      userId: "user-1",
      tokenFamilyId: "family-1",
    });
    await expectAuthenticationError(
      verifierWithoutPrevious.verifyAccessToken(token),
    );
  });

  it("rejects unsupported algorithms even when signed with the configured secret", async () => {
    const config = createConfig();
    const clock = createMutableClock();
    const service = createAccessTokenService({ config, now: clock.now });
    const issuedAt = Math.floor(clock.now().getTime() / 1000);
    const secret = new TextEncoder().encode(config.JWT_ACCESS_SECRET);

    const hs384Token = await new SignJWT({ sid: "family-1" })
      .setProtectedHeader({ alg: "HS384", typ: "JWT" })
      .setSubject("user-1")
      .setIssuer(config.JWT_ISSUER)
      .setAudience(config.JWT_AUDIENCE)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + 900)
      .sign(secret);

    const hs512Token = await new SignJWT({ sid: "family-1" })
      .setProtectedHeader({ alg: "HS512", typ: "JWT" })
      .setSubject("user-1")
      .setIssuer(config.JWT_ISSUER)
      .setAudience(config.JWT_AUDIENCE)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + 900)
      .sign(secret);

    const unsignedToken = `${encodeSegment({ alg: "none", typ: "JWT" })}.${encodeSegment(
      {
        sub: "user-1",
        sid: "family-1",
        iss: config.JWT_ISSUER,
        aud: config.JWT_AUDIENCE,
        iat: issuedAt,
        exp: issuedAt + 900,
      },
    )}.`;

    for (const token of [hs384Token, hs512Token, unsignedToken]) {
      await expectAuthenticationError(service.verifyAccessToken(token));
    }
  });

  it("ignores extra claims such as roles and never returns them as trusted context", async () => {
    const config = createConfig();
    const clock = createMutableClock();
    const service = createAccessTokenService({ config, now: clock.now });
    const issuedAt = Math.floor(clock.now().getTime() / 1000);
    const secret = new TextEncoder().encode(config.JWT_ACCESS_SECRET);

    const tokenWithRoles = await new SignJWT({
      sid: "family-1",
      roles: ["admin"],
      permissions: ["*"],
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setSubject("user-1")
      .setIssuer(config.JWT_ISSUER)
      .setAudience(config.JWT_AUDIENCE)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + 900)
      .sign(secret);

    const verified = await service.verifyAccessToken(tokenWithRoles);

    expect(verified).toEqual({
      userId: "user-1",
      tokenFamilyId: "family-1",
      issuer: "greenbasket-api",
      audience: "greenbasket-web",
      issuedAt: new Date(issuedAt * 1000),
      expiresAt: new Date((issuedAt + 900) * 1000),
    });
    expect(verified).not.toHaveProperty("roles");
    expect(verified).not.toHaveProperty("permissions");
  });

  it("rejects tokens whose declared lifetime exceeds the approved 15 minutes", async () => {
    const config = createConfig();
    const clock = createMutableClock();
    const service = createAccessTokenService({ config, now: clock.now });
    const issuedAt = Math.floor(clock.now().getTime() / 1000);
    const secret = new TextEncoder().encode(config.JWT_ACCESS_SECRET);

    const longLivedToken = await new SignJWT({ sid: "family-1" })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setSubject("user-1")
      .setIssuer(config.JWT_ISSUER)
      .setAudience(config.JWT_AUDIENCE)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + 901)
      .sign(secret);

    await expectAuthenticationError(service.verifyAccessToken(longLivedToken));
  });

  it("requires non-empty subject and session identifiers when signing", async () => {
    const service = createAccessTokenService({ config: createConfig() });

    await expect(
      service.signAccessToken({ userId: "", tokenFamilyId: "family-1" }),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      service.signAccessToken({ userId: "user-1", tokenFamilyId: "" }),
    ).rejects.toBeInstanceOf(TypeError);
  });
});
