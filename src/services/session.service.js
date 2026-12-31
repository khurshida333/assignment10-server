// server/src/services/session.service.js
import mongoose from "mongoose";
import { runInTransaction } from "../config/transactions.js";
import { AuthSession } from "../models/auth-session.model.js";
import { User } from "../models/user.model.js";
import {
  AuthenticationError,
  ServiceUnavailableError,
} from "../shared/auth-errors.js";
import {
  generateRefreshToken,
  generateTokenFamilyId,
  hashRefreshToken,
} from "../shared/refresh-token.js";
import { ACCOUNT_STATUSES } from "../shared/roles.js";
import { presentUser } from "../shared/user-presenter.js";

export const SESSION_SECURITY_EVENTS = Object.freeze({
  REFRESH_REUSE_DETECTED: "auth.refresh_reuse_detected",
  REFRESH_CONCURRENCY_CONFLICT: "auth.refresh_concurrency_conflict",
  REFRESH_FAILED: "auth.refresh_failed",
});

const REFRESH_TOKEN_MAX_INPUT_LENGTH = 512;
const REVOCABLE_REASONS = Object.freeze([
  "logout",
  "logout_all",
  "account_disabled",
]);
const OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/i;

class SessionRotationConflictError extends Error {
  constructor() {
    super("Session rotation state changed.");
    this.name = "SessionRotationConflictError";
  }
}

function getCurrentTime(now) {
  const value = now();
  const date = value instanceof Date ? value : new Date(value);

  if (Number.isNaN(date.getTime())) {
    throw new Error("The configured clock returned an invalid date.");
  }

  return date;
}

function toObjectId(value, label) {
  if (value instanceof mongoose.Types.ObjectId) {
    return value;
  }

  const candidate =
    typeof value === "string" ? value : value == null ? "" : String(value);

  if (!OBJECT_ID_PATTERN.test(candidate)) {
    throw new TypeError(`${label} must be a valid identifier.`);
  }

  return new mongoose.Types.ObjectId(candidate);
}

function requireTokenFamilyId(value) {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > 128
  ) {
    throw new TypeError("tokenFamilyId is required.");
  }

  return value;
}

function toDate(value) {
  return value instanceof Date ? value : new Date(value);
}

function isExpired(expiresAt, currentTime) {
  return toDate(expiresAt).getTime() <= currentTime.getTime();
}

function isWriteConflictError(error) {
  if (!error || typeof error !== "object") {
    return false;
  }

  if (error.code === 112) {
    return true;
  }

  if (
    Array.isArray(error.errorLabels) &&
    error.errorLabels.includes("TransientTransactionError")
  ) {
    return true;
  }

  if (typeof error.hasErrorLabel === "function") {
    try {
      return error.hasErrorLabel("TransientTransactionError");
    } catch {
      return false;
    }
  }

  return false;
}

function isDuplicateKeyError(error) {
  return Boolean(error && typeof error === "object" && error.code === 11000);
}

function logSafely(logger, level, context, message) {
  const method = logger?.[level];

  if (typeof method === "function") {
    try {
      method.call(logger, context, message);
    } catch {
      // Logging must never change the authentication result.
    }
  }
}

function presentSession(session) {
  return {
    id: String(session._id),
    userId: String(session.userId),
    tokenFamilyId: session.tokenFamilyId,
    expiresAt: toDate(session.expiresAt),
  };
}

export function createSessionService({
  config,
  now = () => new Date(),
  logger,
  generateToken = generateRefreshToken,
  generateFamilyId = generateTokenFamilyId,
  runInTransaction: runTransaction = runInTransaction,
} = {}) {
  if (
    !config ||
    !Number.isInteger(config.REFRESH_TOKEN_TTL_SECONDS) ||
    config.REFRESH_TOKEN_TTL_SECONDS <= 0
  ) {
    throw new TypeError("Session service requires validated configuration.");
  }

  async function findActiveSessionDocument({
    userId,
    tokenFamilyId,
    currentTime,
  }) {
    return AuthSession.findOne({
      userId,
      tokenFamilyId,
      revokedAt: null,
      revokedReason: null,
      expiresAt: { $gt: currentTime },
    })
      .sort({ createdAt: -1, _id: -1 })
      .lean();
  }

  async function createSessionFamily({ userId, userAgent, ipAddress } = {}) {
    const userObjectId = toObjectId(userId, "userId");
    const currentTime = getCurrentTime(now);
    const tokenFamilyId = generateFamilyId();
    const refreshToken = generateToken();
    const refreshTokenHash = hashRefreshToken(refreshToken);
    const expiresAt = new Date(
      currentTime.getTime() + config.REFRESH_TOKEN_TTL_SECONDS * 1000,
    );

    const session = await AuthSession.create({
      userId: userObjectId,
      tokenFamilyId,
      refreshTokenHash,
      expiresAt,
      userAgent,
      ipAddress,
    });

    return {
      refreshToken,
      tokenFamilyId,
      sessionId: session._id.toString(),
      userId: userObjectId.toString(),
      expiresAt: new Date(expiresAt),
    };
  }

  async function getActiveSessionFamily({ userId, tokenFamilyId } = {}) {
    const userObjectId = toObjectId(userId, "userId");
    const family = requireTokenFamilyId(tokenFamilyId);
    const currentTime = getCurrentTime(now);

    try {
      const session = await findActiveSessionDocument({
        userId: userObjectId,
        tokenFamilyId: family,
        currentTime,
      });

      return session ? presentSession(session) : null;
    } catch {
      return null;
    }
  }

  async function authenticateSession({ userId, tokenFamilyId } = {}) {
    try {
      const userObjectId = toObjectId(userId, "userId");
      const family = requireTokenFamilyId(tokenFamilyId);
      const currentTime = getCurrentTime(now);
      const session = await findActiveSessionDocument({
        userId: userObjectId,
        tokenFamilyId: family,
        currentTime,
      });

      if (!session) {
        throw new AuthenticationError();
      }

      const user = await User.findById(userObjectId)
        .select("_id name email photoURL roles status")
        .lean();

      if (!user || user.status !== ACCOUNT_STATUSES.ACTIVE) {
        throw new AuthenticationError();
      }

      return {
        user: presentUser(user),
        session: presentSession(session),
      };
    } catch (error) {
      if (error instanceof AuthenticationError) {
        throw error;
      }

      throw new AuthenticationError();
    }
  }

  async function getRefreshTokenFamily(refreshToken) {
    if (
      typeof refreshToken !== "string" ||
      refreshToken.length === 0 ||
      refreshToken.length > REFRESH_TOKEN_MAX_INPUT_LENGTH
    ) {
      throw new AuthenticationError();
    }

    try {
      const existing = await AuthSession.findOne({
        refreshTokenHash: hashRefreshToken(refreshToken),
      })
        .select("tokenFamilyId")
        .lean();

      if (!existing) {
        throw new AuthenticationError();
      }

      return existing.tokenFamilyId;
    } catch (error) {
      if (error instanceof AuthenticationError) {
        throw error;
      }

      throw new AuthenticationError();
    }
  }

  async function revokeFamilyForReuse(session, currentTime) {
    let revocationFailed = false;

    try {
      await revokeActiveSessions(
        {
          userId: session.userId,
          tokenFamilyId: session.tokenFamilyId,
        },
        "reuse",
        currentTime,
      );
    } catch {
      revocationFailed = true;
    }

    logSafely(
      logger,
      "warn",
      {
        event: SESSION_SECURITY_EVENTS.REFRESH_REUSE_DETECTED,
        userId: String(session.userId),
        revokedReason: "reuse",
        revocationFailed,
      },
      revocationFailed
        ? "Refresh token reuse detected; family revocation failed"
        : "Refresh token reuse detected; remaining active family sessions revoked",
    );

    throw new AuthenticationError();
  }

  async function prepareRefreshRotation(
    refreshToken,
    { userAgent, ipAddress } = {},
  ) {
    if (
      typeof refreshToken !== "string" ||
      refreshToken.length === 0 ||
      refreshToken.length > REFRESH_TOKEN_MAX_INPUT_LENGTH
    ) {
      throw new AuthenticationError();
    }

    const refreshTokenHash = hashRefreshToken(refreshToken);
    const currentTime = getCurrentTime(now);
    let existing;

    try {
      existing = await AuthSession.findOne({ refreshTokenHash }).lean();
    } catch {
      throw new AuthenticationError();
    }

    if (!existing) {
      throw new AuthenticationError();
    }

    if (existing.revokedAt != null || existing.revokedReason != null) {
      await revokeFamilyForReuse(existing, currentTime);
    }

    if (isExpired(existing.expiresAt, currentTime)) {
      throw new AuthenticationError();
    }

    const rotationTime = getCurrentTime(now);
    const replacementToken = generateToken();
    const replacementHash = hashRefreshToken(replacementToken);
    const replacementSessionId = new mongoose.Types.ObjectId();

    return {
      existing,
      replacementToken,
      replacementHash,
      replacementSessionId,
      rotationTime,
      userAgent,
      ipAddress,
    };
  }

  async function commitRefreshRotation(prepared) {
    try {
      return await runTransaction(async (transactionSession) => {
        const updated = await AuthSession.findOneAndUpdate(
          {
            _id: prepared.existing._id,
            userId: prepared.existing.userId,
            tokenFamilyId: prepared.existing.tokenFamilyId,
            refreshTokenHash: prepared.existing.refreshTokenHash,
            revokedAt: null,
            revokedReason: null,
            expiresAt: prepared.existing.expiresAt,
          },
          {
            $set: {
              revokedAt: prepared.rotationTime,
              revokedReason: "rotated",
              replacedBySessionId: prepared.replacementSessionId,
              lastUsedAt: prepared.rotationTime,
            },
          },
          {
            returnDocument: "after",
            session: transactionSession,
          },
        ).lean();

        if (!updated) {
          throw new SessionRotationConflictError();
        }

        await AuthSession.create(
          [
            {
              _id: prepared.replacementSessionId,
              userId: updated.userId,
              tokenFamilyId: updated.tokenFamilyId,
              refreshTokenHash: prepared.replacementHash,
              expiresAt: updated.expiresAt,
              userAgent: prepared.userAgent ?? updated.userAgent,
              ipAddress: prepared.ipAddress ?? updated.ipAddress,
            },
          ],
          { session: transactionSession },
        );

        return {
          refreshToken: prepared.replacementToken,
          tokenFamilyId: updated.tokenFamilyId,
          sessionId: prepared.replacementSessionId.toString(),
          userId: String(updated.userId),
          expiresAt: toDate(updated.expiresAt),
        };
      });
    } catch (error) {
      if (error instanceof AuthenticationError) {
        throw error;
      }

      // Both definite and ambiguous commit failures are service failures.
      // They must never be reported as invalid credentials or token reuse.
      if (
        error &&
        typeof error === "object" &&
        error.name === "TransactionCommitError"
      ) {
        const outcome = error.outcome;

        logSafely(
          logger,
          "error",
          {
            event: SESSION_SECURITY_EVENTS.REFRESH_FAILED,
            reason:
              outcome === "unknown"
                ? "unknown_commit_outcome"
                : "commit_failed",
            userId: String(prepared.existing.userId),
          },
          outcome === "unknown"
            ? "Refresh rotation commit outcome could not be confirmed"
            : "Refresh rotation transaction commit failed",
        );

        throw new ServiceUnavailableError();
      }

      if (
        error instanceof SessionRotationConflictError ||
        isWriteConflictError(error)
      ) {
        logSafely(
          logger,
          "warn",
          {
            event: SESSION_SECURITY_EVENTS.REFRESH_CONCURRENCY_CONFLICT,
            userId: String(prepared.existing.userId),
          },
          "Concurrent refresh rotation conflict; request rejected safely",
        );
        throw new AuthenticationError();
      }

      if (isDuplicateKeyError(error)) {
        logSafely(
          logger,
          "warn",
          {
            event: SESSION_SECURITY_EVENTS.REFRESH_FAILED,
            reason: "duplicate_key",
            userId: String(prepared.existing.userId),
          },
          "Refresh rotation rejected safely after duplicate key conflict",
        );
        throw new AuthenticationError();
      }

      logSafely(
        logger,
        "error",
        {
          event: SESSION_SECURITY_EVENTS.REFRESH_FAILED,
          reason: "transaction_failed",
          userId: String(prepared.existing.userId),
        },
        "Refresh rotation failed safely during transaction processing",
      );
      throw new AuthenticationError();
    }
  }

  async function rotateRefreshToken(
    refreshToken,
    { userAgent, ipAddress } = {},
  ) {
    const prepared = await prepareRefreshRotation(refreshToken, {
      userAgent,
      ipAddress,
    });
    return commitRefreshRotation(prepared);
  }

  async function revokeActiveSessions(filter, reason, currentTime) {
    return runTransaction(async (transactionSession) => {
      const result = await AuthSession.updateMany(
        {
          ...filter,
          revokedAt: null,
          revokedReason: null,
        },
        {
          $set: {
            revokedAt: currentTime,
            revokedReason: reason,
          },
        },
        { session: transactionSession },
      );

      if (result.acknowledged === false) {
        throw new Error("Session revocation was not acknowledged.");
      }

      return {
        revokedCount: result.modifiedCount ?? result.nModified ?? 0,
      };
    });
  }

  async function revokeSessionFamily({
    userId,
    tokenFamilyId,
    reason = "logout",
  } = {}) {
    if (!REVOCABLE_REASONS.includes(reason)) {
      throw new TypeError("Unsupported session revocation reason.");
    }

    const userObjectId = toObjectId(userId, "userId");
    const family = requireTokenFamilyId(tokenFamilyId);
    const currentTime = getCurrentTime(now);

    return revokeActiveSessions(
      {
        userId: userObjectId,
        tokenFamilyId: family,
      },
      reason,
      currentTime,
    );
  }

  async function logoutSession({ userId, tokenFamilyId } = {}) {
    return revokeSessionFamily({
      userId,
      tokenFamilyId,
      reason: "logout",
    });
  }

  async function logoutAllSessions({ userId } = {}) {
    const userObjectId = toObjectId(userId, "userId");
    const currentTime = getCurrentTime(now);

    return revokeActiveSessions(
      { userId: userObjectId },
      "logout_all",
      currentTime,
    );
  }

  async function disableAccountSessions({ userId } = {}) {
    const userObjectId = toObjectId(userId, "userId");
    const currentTime = getCurrentTime(now);

    return revokeActiveSessions(
      { userId: userObjectId },
      "account_disabled",
      currentTime,
    );
  }

  return {
    createSessionFamily,
    getActiveSessionFamily,
    authenticateSession,
    getRefreshTokenFamily,
    prepareRefreshRotation,
    commitRefreshRotation,
    rotateRefreshToken,
    logoutSession,
    logoutAllSessions,
    disableAccountSessions,
    revokeSessionFamily,
  };
}
