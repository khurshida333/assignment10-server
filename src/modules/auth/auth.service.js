// server/src/modules/auth/auth.service.js
import { OAuth2Client } from "google-auth-library";
import { User, normalizeEmail } from "../../models/user.model.js";
import { loadEnv } from "../../config/env.js";
import { AUTH_AUDIT_EVENTS, AUTH_AUDIT_LEVELS } from "./auth.constants.js";
import { emitAuthAudit } from "../../services/auth-audit.service.js";
import {
  AuthenticationConflictError,
  AuthenticationError,
  InvalidCredentialsError,
  ServiceUnavailableError,
} from "../../shared/auth-errors.js";
import { hashPassword, verifyPassword } from "../../shared/password.js";
import { ACCOUNT_STATUSES, DEFAULT_PUBLIC_ROLES } from "../../shared/roles.js";
import { presentUser } from "../../shared/user-presenter.js";
import {
  serializeAccessCookie,
  serializeRefreshCookie,
} from "../../shared/cookies.js";

const DUMMY_PASSWORD_HASH =
  "$argon2id$v=19$m=65536,t=3,p=1$KMsZpGqib7n/6L9KxKIBJA$I7nVPzt43NJ+6FuzLYH6BWE20O+lKrcqpZPPQBSKYC0";
const USER_SAFE_SELECTION = "_id name email photoURL roles status";

function isDuplicateKeyError(error) {
  return Boolean(error && typeof error === "object" && error.code === 11000);
}

function remainingCookieLifetimeMs(expiresAt, currentTime) {
  const remainingMs = Math.max(
    0,
    new Date(expiresAt).getTime() - currentTime.getTime(),
  );

  return Math.ceil(remainingMs / 1000) * 1000;
}

function getCurrentTime(now) {
  const value = now();
  const date = value instanceof Date ? value : new Date(value);

  if (Number.isNaN(date.getTime())) {
    throw new TypeError("The configured clock returned an invalid date.");
  }

  return date;
}

function normalizeSessionMetadata(userAgent, ipAddress) {
  return {
    userAgent:
      typeof userAgent === "string" && userAgent.length > 0
        ? userAgent.slice(0, 1024)
        : undefined,
    ipAddress:
      typeof ipAddress === "string" && ipAddress.length > 0
        ? ipAddress.slice(0, 64)
        : undefined,
  };
}

export function createAuthService({
  config,
  sessionService,
  accessTokenService,
  csrfService,
  verifyGoogleIdToken,
  now = () => new Date(),
} = {}) {
  const resolvedConfig = config ?? loadEnv();
  if (!sessionService || !accessTokenService || !csrfService) {
    throw new TypeError(
      "Auth service requires session, access-token, and CSRF services.",
    );
  }

  const defaultOAuthClient = new OAuth2Client();

  async function defaultVerifyGoogleIdToken(idToken, audience) {
    if (!audience) {
      throw new ServiceUnavailableError();
    }
    const ticket = await defaultOAuthClient.verifyIdToken({
      idToken,
      audience,
    });
    const payload = ticket.getPayload();
    if (!payload || !payload.email || payload.email_verified !== true) {
      throw new InvalidCredentialsError();
    }
    return {
      email: payload.email,
      name: payload.name || payload.email.split("@")[0],
      photoURL: payload.picture || null,
    };
  }

  const verifyGoogle = verifyGoogleIdToken ?? defaultVerifyGoogleIdToken;

  async function buildSessionTokens(user, session) {
    const accessToken = await accessTokenService.signAccessToken({
      userId: user.id,
      tokenFamilyId: session.tokenFamilyId,
    });
    const csrfToken = csrfService.generateToken(session.tokenFamilyId, {
      expiresAt: session.expiresAt,
    });
    const refreshCsrfToken = csrfService.generateRefreshToken(
      session.tokenFamilyId,
      {
        expiresAt: session.expiresAt,
      },
    );

    return {
      user: presentUser(user),
      accessToken: accessToken.token,
      accessExpiresAt: accessToken.expiresAt,
      refreshToken: session.refreshToken,
      refreshExpiresAt: session.expiresAt,
      csrfToken,
      refreshCsrfToken,
    };
  }

  async function issueNewSession(user, context = {}) {
    const metadata = normalizeSessionMetadata(
      context.userAgent,
      context.ipAddress,
    );
    const session = await sessionService.createSessionFamily({
      userId: user.id,
      ...metadata,
    });

    return buildSessionTokens(user, session);
  }

  async function register(input, context = {}) {
    const passwordHash = await hashPassword(input.password);
    let userDocument;

    try {
      userDocument = await User.create({
        name: input.name,
        email: normalizeEmail(input.email),
        passwordHash,
        photoURL: input.photoURL ?? null,
        roles: [...DEFAULT_PUBLIC_ROLES],
        status: ACCOUNT_STATUSES.ACTIVE,
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AuthenticationConflictError();
      }

      emitAuthAudit({
        logger: context.logger,
        level: AUTH_AUDIT_LEVELS.ERROR,
        event: AUTH_AUDIT_EVENTS.REGISTER_FAILED,
        context: {
          requestId: context.requestId,
          reason: "account_creation_failed",
        },
        message: "Registration account creation failed",
      });
      throw new ServiceUnavailableError();
    }

    const user = presentUser(userDocument);

    try {
      return await issueNewSession(user, context);
    } catch {
      emitAuthAudit({
        logger: context.logger,
        level: AUTH_AUDIT_LEVELS.ERROR,
        event: AUTH_AUDIT_EVENTS.SESSION_ISSUANCE_FAILED,
        context: {
          requestId: context.requestId,
          userId: user.id,
          reason: "registration_session_issuance_failed",
        },
        message:
          "Account created but registration session issuance failed; login may recover",
      });
      throw new ServiceUnavailableError();
    }
  }

  async function login(input, context = {}) {
    const email = normalizeEmail(input.email);
    let userDocument;

    try {
      userDocument = await User.findOne({ email })
        .select(`${USER_SAFE_SELECTION} +passwordHash`)
        .lean();
    } catch {
      throw new ServiceUnavailableError();
    }

    const passwordHash =
      typeof userDocument?.passwordHash === "string" &&
      userDocument.passwordHash.length > 0
        ? userDocument.passwordHash
        : DUMMY_PASSWORD_HASH;
    const passwordResult = await verifyPassword(input.password, passwordHash);

    if (
      !userDocument ||
      !passwordResult.valid ||
      userDocument.status !== ACCOUNT_STATUSES.ACTIVE
    ) {
      throw new InvalidCredentialsError();
    }

    if (passwordResult.needsRehash) {
      try {
        const rehashedPassword = await hashPassword(input.password);
        await User.updateOne(
          { _id: userDocument._id },
          { $set: { passwordHash: rehashedPassword } },
        );
      } catch {
        throw new ServiceUnavailableError();
      }
    }

    let tokens;

    try {
      tokens = await issueNewSession(presentUser(userDocument), context);
    } catch {
      throw new ServiceUnavailableError();
    }

    return tokens;
  }

  async function loginWithGoogle(input, context = {}) {
    let profile;
    try {
      profile = await verifyGoogle(
        input.idToken,
        resolvedConfig.GOOGLE_CLIENT_ID,
      );
    } catch (error) {
      if (
        error instanceof InvalidCredentialsError ||
        error instanceof ServiceUnavailableError
      ) {
        throw error;
      }
      throw new InvalidCredentialsError();
    }

    const email = normalizeEmail(profile.email);
    let userDocument;

    try {
      userDocument = await User.findOne({ email })
        .select(USER_SAFE_SELECTION)
        .lean();
    } catch {
      throw new ServiceUnavailableError();
    }

    if (userDocument) {
      if (userDocument.status !== ACCOUNT_STATUSES.ACTIVE) {
        throw new InvalidCredentialsError();
      }

      if (!userDocument.photoURL && profile.photoURL) {
        try {
          await User.updateOne(
            { _id: userDocument._id },
            { $set: { photoURL: profile.photoURL } },
          );
          userDocument = { ...userDocument, photoURL: profile.photoURL };
        } catch {
          // Non-fatal profile avatar enrichment
        }
      }
    } else {
      try {
        const created = await User.create({
          name: String(profile.name).trim().slice(0, 120) || "GreenBasket User",
          email,
          passwordHash: null,
          photoURL: profile.photoURL ?? null,
          roles: [...DEFAULT_PUBLIC_ROLES],
          status: ACCOUNT_STATUSES.ACTIVE,
          emailVerifiedAt: new Date(),
        });
        userDocument = created.toObject();
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          userDocument = await User.findOne({ email })
            .select(USER_SAFE_SELECTION)
            .lean();
          if (
            !userDocument ||
            userDocument.status !== ACCOUNT_STATUSES.ACTIVE
          ) {
            throw new InvalidCredentialsError();
          }
        } else {
          throw new ServiceUnavailableError();
        }
      }
    }

    try {
      return await issueNewSession(presentUser(userDocument), context);
    } catch {
      throw new ServiceUnavailableError();
    }
  }

  async function prepareRefresh(refreshToken, context = {}) {
    let preparedRotation;
    try {
      preparedRotation = await sessionService.prepareRefreshRotation(
        refreshToken,
        {
          userAgent: context.userAgent,
          ipAddress: context.ipAddress,
        },
      );
    } catch (error) {
      if (error instanceof AuthenticationError) {
        throw error;
      }
      throw new ServiceUnavailableError();
    }

    let userDocument;
    try {
      userDocument = await User.findById(preparedRotation.existing.userId)
        .select(USER_SAFE_SELECTION)
        .lean();
    } catch {
      throw new ServiceUnavailableError();
    }

    if (!userDocument || userDocument.status !== ACCOUNT_STATUSES.ACTIVE) {
      try {
        await sessionService.disableAccountSessions({
          userId: preparedRotation.existing.userId,
        });
      } catch {
        emitAuthAudit({
          logger: context.logger,
          level: AUTH_AUDIT_LEVELS.WARN,
          event: AUTH_AUDIT_EVENTS.REFRESH_FAILED,
          context: {
            requestId: context.requestId,
            userId: preparedRotation.existing.userId,
            reason: "inactive_account_revocation_failed",
          },
          message: "Inactive account session revocation failed",
        });

        throw new ServiceUnavailableError();
      }

      throw new AuthenticationError();
    }

    const user = presentUser(userDocument);
    const issuedAt = getCurrentTime(now);

    let tokenResult;
    try {
      tokenResult = await accessTokenService.signAccessToken({
        userId: user.id,
        tokenFamilyId: preparedRotation.existing.tokenFamilyId,
        issuedAt,
      });
    } catch {
      throw new ServiceUnavailableError();
    }

    let csrfToken, refreshCsrfToken;
    try {
      csrfToken = csrfService.generateToken(
        preparedRotation.existing.tokenFamilyId,
        {
          expiresAt: preparedRotation.existing.expiresAt,
          issuedAt,
        },
      );
      refreshCsrfToken = csrfService.generateRefreshToken(
        preparedRotation.existing.tokenFamilyId,
        {
          expiresAt: preparedRotation.existing.expiresAt,
          issuedAt,
        },
      );
    } catch {
      throw new ServiceUnavailableError();
    }

    let accessCookieHeader, refreshCookieHeader, responseBody;
    try {
      const refreshMaxAgeMs = remainingCookieLifetimeMs(
        preparedRotation.existing.expiresAt,
        issuedAt,
      );
      const accessMaxAgeMs = Math.min(
        remainingCookieLifetimeMs(tokenResult.expiresAt, issuedAt),
        refreshMaxAgeMs,
      );

      accessCookieHeader = serializeAccessCookie(
        tokenResult.token,
        resolvedConfig,
        { maxAgeMs: accessMaxAgeMs, issuedAt },
      );
      refreshCookieHeader = serializeRefreshCookie(
        preparedRotation.replacementToken,
        resolvedConfig,
        { maxAgeMs: refreshMaxAgeMs, issuedAt },
      );
      responseBody = JSON.stringify({
        success: true,
        data: {
          user,
          csrfToken,
          refreshCsrfToken,
        },
      });
    } catch {
      throw new ServiceUnavailableError();
    }

    return {
      preparedRotation,
      user,
      accessToken: tokenResult.token,
      accessExpiresAt: tokenResult.expiresAt,
      refreshToken: preparedRotation.replacementToken,
      refreshExpiresAt: preparedRotation.existing.expiresAt,
      csrfToken,
      refreshCsrfToken,
      issuedAt,
      accessCookieHeader,
      refreshCookieHeader,
      responseBody,
      rawRefreshToken: refreshToken,
      rotationContext: {
        userAgent: context.userAgent,
        ipAddress: context.ipAddress,
      },
    };
  }

  async function commitRefresh(prepared) {
    try {
      await sessionService.commitRefreshRotation(prepared.preparedRotation);
    } catch (error) {
      if (error instanceof AuthenticationError) {
        throw error;
      }

      throw new ServiceUnavailableError();
    }

    // All tokens, cookies, and response data were prepared before the
    // transaction. Do not perform fallible serialization after commit.
    return prepared;
  }

  async function refresh(refreshToken, context = {}) {
    const prepared = await prepareRefresh(refreshToken, context);
    await commitRefresh(prepared);

    return {
      user: prepared.user,
      accessToken: prepared.accessToken,
      accessExpiresAt: prepared.accessExpiresAt,
      refreshToken: prepared.refreshToken,
      refreshExpiresAt: prepared.refreshExpiresAt,
      csrfToken: prepared.csrfToken,
      refreshCsrfToken: prepared.refreshCsrfToken,
    };
  }

  async function logout({ userId, tokenFamilyId } = {}) {
    return sessionService.logoutSession({ userId, tokenFamilyId });
  }

  async function logoutAll({ userId } = {}) {
    return sessionService.logoutAllSessions({ userId });
  }

  return {
    register,
    login,
    loginWithGoogle,
    prepareRefresh,
    commitRefresh,
    refresh,
    logout,
    logoutAll,
  };
}
