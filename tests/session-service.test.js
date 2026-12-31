// server/tests/session-service.test.js
import { createHash } from "node:crypto";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose from "mongoose";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import { loadEnv } from "../src/config/env.js";
import { runInTransaction } from "../src/config/transactions.js";
import { AuthSession } from "../src/models/auth-session.model.js";
import { User } from "../src/models/user.model.js";
import {
  SESSION_SECURITY_EVENTS,
  createSessionService,
} from "../src/services/session.service.js";
import {
  AuthenticationError,
  ServiceUnavailableError,
} from "../src/shared/auth-errors.js";
import {
  generateRefreshToken,
  generateTokenFamilyId,
  hashRefreshToken,
} from "../src/shared/refresh-token.js";
import { ROLES } from "../src/shared/roles.js";

const TEST_DATABASE_NAME = "greenbasket_stage33_session_test";
const MEMORY_SERVER_BINARY_VERSION = "7.0.14";
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function newObjectId() {
  return new mongoose.Types.ObjectId();
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function createTestLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function createMutableClock(initial = "2026-12-28T12:00:00.000Z") {
  let current = new Date(initial);

  return {
    now: () => new Date(current),
    current: () => new Date(current),
    advanceSeconds(seconds) {
      current = new Date(current.getTime() + seconds * 1000);
    },
  };
}

function settle(promise) {
  return promise.then(
    (value) => ({ status: "fulfilled", value }),
    (reason) => ({ status: "rejected", reason }),
  );
}

function createServiceConfig(overrides = {}) {
  return loadEnv({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    MONGODB_URI: replSet.getUri(),
    MONGODB_DB_NAME: TEST_DATABASE_NAME,
    MONGODB_SERVER_SELECTION_TIMEOUT_MS: "5000",
    MONGODB_MAX_POOL_SIZE: "5",
    MONGODB_MIN_POOL_SIZE: "1",
    ...overrides,
  });
}

async function expectGenericAuthenticationError(promise) {
  let caughtError;

  try {
    await promise;
  } catch (error) {
    caughtError = error;
  }

  expect(caughtError).toBeInstanceOf(AuthenticationError);
  expect(caughtError).toMatchObject({
    name: "AuthenticationError",
    statusCode: 401,
    code: "UNAUTHENTICATED",
    message: "Authentication is required.",
    expose: true,
  });
  return caughtError;
}

async function createTestUser(overrides = {}) {
  return User.create({
    name: "Rahim Ahmed",
    email: `rahim-${newObjectId().toString()}@example.com`,
    ...overrides,
  });
}

let replSet;
let config;

describe("session service", () => {
  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      binary: {
        version: MEMORY_SERVER_BINARY_VERSION,
      },
      replSet: {
        count: 1,
        storageEngine: "wiredTiger",
      },
    });

    config = createServiceConfig();

    await connectDatabase(config, { logger: createTestLogger() });
    await Promise.all([AuthSession.init(), User.init()]);
  }, 180_000);

  afterEach(async () => {
    await Promise.all([
      AuthSession.collection.deleteMany({}),
      User.collection.deleteMany({}),
    ]);
  });

  afterAll(async () => {
    await disconnectDatabase({ logger: createTestLogger() });
    await replSet?.stop();
  });

  describe("session-family creation", () => {
    it("creates a family with a hashed refresh token, seven-day absolute expiry, and safe return shape", async () => {
      const clock = createMutableClock();
      const service = createSessionService({ config, now: clock.now });
      const userId = newObjectId();

      const created = await service.createSessionFamily({
        userId,
        userAgent: "Vitest Browser",
        ipAddress: "198.51.100.10",
      });

      expect(Object.keys(created).sort()).toEqual(
        [
          "expiresAt",
          "refreshToken",
          "sessionId",
          "tokenFamilyId",
          "userId",
        ].sort(),
      );
      expect(created.userId).toBe(userId.toString());
      expect(created.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(created.expiresAt).toEqual(
        new Date(clock.current().getTime() + SEVEN_DAYS_MS),
      );
      expect(created.tokenFamilyId).toBeTruthy();

      const stored = await AuthSession.findById(created.sessionId).lean();

      expect(stored).toMatchObject({
        userId,
        tokenFamilyId: created.tokenFamilyId,
        refreshTokenHash: sha256(created.refreshToken),
        expiresAt: created.expiresAt,
        revokedAt: null,
        revokedReason: null,
        replacedBySessionId: null,
        lastUsedAt: null,
        userAgent: "Vitest Browser",
        ipAddress: "198.51.100.10",
      });
      expect(stored.createdAt).toBeInstanceOf(Date);
      expect(stored.updatedAt).toBeInstanceOf(Date);
      expect(stored.refreshTokenHash).toBe(
        hashRefreshToken(created.refreshToken),
      );
      expect(JSON.stringify(stored)).not.toContain(created.refreshToken);
      expect(Object.values(stored)).not.toContain(created.refreshToken);
    });

    it("creates unique families and only exposes active session metadata", async () => {
      const clock = createMutableClock();
      const service = createSessionService({ config, now: clock.now });
      const userId = newObjectId();

      const first = await service.createSessionFamily({ userId });
      const second = await service.createSessionFamily({ userId });

      expect(first.tokenFamilyId).not.toBe(second.tokenFamilyId);
      expect(first.refreshToken).not.toBe(second.refreshToken);
      expect(first.sessionId).not.toBe(second.sessionId);

      const active = await service.getActiveSessionFamily({
        userId,
        tokenFamilyId: first.tokenFamilyId,
      });

      expect(active).toEqual({
        id: first.sessionId,
        userId: userId.toString(),
        tokenFamilyId: first.tokenFamilyId,
        expiresAt: first.expiresAt,
      });
      expect(active).not.toHaveProperty("refreshTokenHash");
      expect(
        await service.getActiveSessionFamily({
          userId: newObjectId(),
          tokenFamilyId: first.tokenFamilyId,
        }),
      ).toBeNull();
      expect(
        await service.getActiveSessionFamily({
          userId,
          tokenFamilyId: "unknown-family",
        }),
      ).toBeNull();
    });
  });

  describe("refresh rotation", () => {
    it("rotates atomically in the same family, preserves absolute expiry, and revokes the prior session", async () => {
      const clock = createMutableClock();
      const logger = createTestLogger();
      const service = createSessionService({ config, now: clock.now, logger });
      const userId = newObjectId();
      const created = await service.createSessionFamily({ userId });

      clock.advanceSeconds(2 * 24 * 60 * 60);
      const rotated = await service.rotateRefreshToken(created.refreshToken, {
        userAgent: "Rotated Browser",
        ipAddress: "203.0.113.50",
      });

      expect(rotated.refreshToken).not.toBe(created.refreshToken);
      expect(rotated.tokenFamilyId).toBe(created.tokenFamilyId);
      expect(rotated.userId).toBe(userId.toString());
      expect(rotated.expiresAt).toEqual(created.expiresAt);
      expect(rotated.sessionId).not.toBe(created.sessionId);

      const oldSession = await AuthSession.findById(created.sessionId).lean();
      const newSession = await AuthSession.findById(rotated.sessionId).lean();

      expect(oldSession).toMatchObject({
        tokenFamilyId: created.tokenFamilyId,
        revokedReason: "rotated",
        expiresAt: created.expiresAt,
        replacedBySessionId: new mongoose.Types.ObjectId(rotated.sessionId),
      });
      expect(oldSession.revokedAt).toEqual(clock.current());
      expect(oldSession.lastUsedAt).toEqual(clock.current());

      expect(newSession).toMatchObject({
        userId,
        tokenFamilyId: created.tokenFamilyId,
        refreshTokenHash: sha256(rotated.refreshToken),
        expiresAt: created.expiresAt,
        revokedAt: null,
        revokedReason: null,
        replacedBySessionId: null,
        lastUsedAt: null,
        userAgent: "Rotated Browser",
        ipAddress: "203.0.113.50",
      });
      expect(newSession.refreshTokenHash).not.toBe(oldSession.refreshTokenHash);
      expect(await AuthSession.countDocuments()).toBe(2);

      clock.advanceSeconds(24 * 60 * 60);
      const secondRotation = await service.rotateRefreshToken(
        rotated.refreshToken,
      );

      expect(secondRotation.tokenFamilyId).toBe(created.tokenFamilyId);
      expect(secondRotation.expiresAt).toEqual(created.expiresAt);
      expect(
        await AuthSession.countDocuments({
          tokenFamilyId: created.tokenFamilyId,
        }),
      ).toBe(3);
      expect(
        await AuthSession.findById(rotated.sessionId).lean(),
      ).toMatchObject({
        revokedReason: "rotated",
        expiresAt: created.expiresAt,
      });
    });

    it("rejects expired refresh tokens without creating a replacement", async () => {
      const clock = createMutableClock();
      const service = createSessionService({ config, now: clock.now });
      const created = await service.createSessionFamily({
        userId: newObjectId(),
      });

      clock.advanceSeconds(7 * 24 * 60 * 60);

      const error = await expectGenericAuthenticationError(
        service.rotateRefreshToken(created.refreshToken),
      );

      expect(error.message).not.toContain(created.refreshToken);
      expect(await AuthSession.countDocuments()).toBe(1);
      const stored = await AuthSession.findById(created.sessionId).lean();
      expect(stored).toMatchObject({
        revokedAt: null,
        revokedReason: null,
        replacedBySessionId: null,
      });
    });

    it("rolls back the rotation and returns a generic failure on duplicate-key conflicts", async () => {
      const clock = createMutableClock();
      const service = createSessionService({ config, now: clock.now });
      const familyA = await service.createSessionFamily({
        userId: newObjectId(),
      });
      const familyB = await service.createSessionFamily({
        userId: newObjectId(),
      });

      const collidingService = createSessionService({
        config,
        now: clock.now,
        generateToken: () => familyB.refreshToken,
      });

      const error = await expectGenericAuthenticationError(
        collidingService.rotateRefreshToken(familyA.refreshToken),
      );

      expect(error.message).not.toContain("duplicate");
      expect(error.message).not.toContain("E11000");
      expect(error.message).not.toContain(familyA.refreshToken);
      expect(await AuthSession.countDocuments()).toBe(2);

      const familyADocument = await AuthSession.findById(
        familyA.sessionId,
      ).lean();
      expect(familyADocument).toMatchObject({
        revokedAt: null,
        revokedReason: null,
        replacedBySessionId: null,
        lastUsedAt: null,
      });
      expect(
        await AuthSession.countDocuments({
          tokenFamilyId: familyA.tokenFamilyId,
        }),
      ).toBe(1);

      const retry = await service.rotateRefreshToken(familyA.refreshToken);
      expect(retry.tokenFamilyId).toBe(familyA.tokenFamilyId);
      expect(await AuthSession.countDocuments()).toBe(3);
    });

    it("rolls back all writes and ends the transaction session when a transaction fails", async () => {
      const clock = createMutableClock();
      const service = createSessionService({ config, now: clock.now });
      const created = await service.createSessionFamily({
        userId: newObjectId(),
      });
      let transactionSession;
      const failingRunner = (work) =>
        runInTransaction(async (session) => {
          transactionSession = session;
          await work(session);
          throw new Error("Simulated failure after transactional writes");
        });
      const failingService = createSessionService({
        config,
        now: clock.now,
        runInTransaction: failingRunner,
      });

      const error = await expectGenericAuthenticationError(
        failingService.rotateRefreshToken(created.refreshToken),
      );

      expect(error.message).not.toContain("Simulated failure");
      expect(transactionSession).toBeDefined();
      expect(transactionSession.hasEnded).toBe(true);
      expect(transactionSession.inTransaction()).toBe(false);
      expect(await AuthSession.countDocuments()).toBe(1);

      const stored = await AuthSession.findById(created.sessionId).lean();
      expect(stored).toMatchObject({
        revokedAt: null,
        revokedReason: null,
        replacedBySessionId: null,
        lastUsedAt: null,
      });

      const retry = await service.rotateRefreshToken(created.refreshToken);
      expect(retry.tokenFamilyId).toBe(created.tokenFamilyId);
      expect(await AuthSession.countDocuments()).toBe(2);
    });

    it("allows only one of two concurrent refresh attempts to succeed without classifying the conflict as reuse", async () => {
      const clock = createMutableClock();
      const logger = createTestLogger();
      const setupService = createSessionService({ config, now: clock.now });
      const created = await setupService.createSessionFamily({
        userId: newObjectId(),
      });
      let enteredTransactions = 0;
      let releaseBoth;
      const bothEntered = new Promise((resolve) => {
        releaseBoth = resolve;
      });
      let finishedTransactions = 0;
      const concurrentService = createSessionService({
        config,
        now: clock.now,
        logger,
        runInTransaction: (work) =>
          runInTransaction(async (session) => {
            enteredTransactions += 1;
            if (enteredTransactions === 2) {
              releaseBoth();
            }
            await bothEntered;
            const result = await work(session);
            finishedTransactions += 1;
            return result;
          }),
      });

      const results = await Promise.allSettled([
        concurrentService.rotateRefreshToken(created.refreshToken),
        concurrentService.rotateRefreshToken(created.refreshToken),
      ]);

      expect(enteredTransactions).toBe(2);
      expect(finishedTransactions).toBe(1);
      const fulfilled = results.filter(
        (result) => result.status === "fulfilled",
      );
      const rejected = results.filter((result) => result.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(AuthenticationError);
      expect(rejected[0].reason).toMatchObject({
        statusCode: 401,
        code: "UNAUTHENTICATED",
        message: "Authentication is required.",
      });

      const familySessions = await AuthSession.find({
        tokenFamilyId: created.tokenFamilyId,
      }).lean();
      expect(familySessions).toHaveLength(2);
      const activeSessions = familySessions.filter(
        (session) => session.revokedAt === null,
      );
      const rotatedSessions = familySessions.filter(
        (session) => session.revokedReason === "rotated",
      );

      expect(activeSessions).toHaveLength(1);
      expect(rotatedSessions).toHaveLength(1);
      expect(
        familySessions.some((session) => session.revokedReason === "reuse"),
      ).toBe(false);
      expect(
        logger.warn.mock.calls.some(
          ([context]) =>
            context?.event ===
            SESSION_SECURITY_EVENTS.REFRESH_CONCURRENCY_CONFLICT,
        ),
      ).toBe(true);
      expect(
        logger.warn.mock.calls.some(
          ([context]) =>
            context?.event === SESSION_SECURITY_EVENTS.REFRESH_REUSE_DETECTED,
        ),
      ).toBe(false);

      const winnerToken = fulfilled[0].value.refreshToken;
      const serializedLogs = JSON.stringify(logger.warn.mock.calls);
      expect(serializedLogs).not.toContain(created.refreshToken);
      expect(serializedLogs).not.toContain(winnerToken);

      const nextRotation = await setupService.rotateRefreshToken(winnerToken);
      expect(nextRotation.tokenFamilyId).toBe(created.tokenFamilyId);
      expect(nextRotation.expiresAt).toEqual(created.expiresAt);
      expect(
        await AuthSession.countDocuments({
          tokenFamilyId: created.tokenFamilyId,
          revokedAt: null,
        }),
      ).toBe(1);
    });

    it("handles a transaction write conflict safely without treating it as refresh token reuse", async () => {
      const clock = createMutableClock();
      const logger = createTestLogger();
      const setupService = createSessionService({ config, now: clock.now });
      const created = await setupService.createSessionFamily({
        userId: newObjectId(),
      });
      const conflictService = createSessionService({
        config,
        now: clock.now,
        logger,
        runInTransaction: async () => {
          const error = new Error("WriteConflict during transaction");
          error.code = 112;
          error.errorLabels = ["TransientTransactionError"];
          throw error;
        },
      });

      const error = await expectGenericAuthenticationError(
        conflictService.rotateRefreshToken(created.refreshToken),
      );

      expect(error.message).not.toContain("WriteConflict");
      expect(error.message).not.toContain("transaction");
      expect(
        await AuthSession.countDocuments({
          tokenFamilyId: created.tokenFamilyId,
        }),
      ).toBe(1);
      expect(
        await AuthSession.findById(created.sessionId).lean(),
      ).toMatchObject({
        revokedAt: null,
        revokedReason: null,
        replacedBySessionId: null,
        lastUsedAt: null,
      });
      expect(
        logger.warn.mock.calls.some(
          ([context]) =>
            context?.event ===
            SESSION_SECURITY_EVENTS.REFRESH_CONCURRENCY_CONFLICT,
        ),
      ).toBe(true);
      expect(
        logger.warn.mock.calls.some(
          ([context]) =>
            context?.event === SESSION_SECURITY_EVENTS.REFRESH_REUSE_DETECTED,
        ),
      ).toBe(false);

      const retry = await setupService.rotateRefreshToken(created.refreshToken);
      expect(retry.tokenFamilyId).toBe(created.tokenFamilyId);
      expect(retry.expiresAt).toEqual(created.expiresAt);
    });

    it("returns ServiceUnavailableError for a definite transaction commit failure", async () => {
      const clock = createMutableClock();
      const logger = createTestLogger();
      const setupService = createSessionService({ config, now: clock.now });
      const created = await setupService.createSessionFamily({
        userId: newObjectId(),
      });

      const commitFailure = new Error("Transaction commit failed.");
      commitFailure.name = "TransactionCommitError";
      commitFailure.outcome = "failed";

      const failingService = createSessionService({
        config,
        now: clock.now,
        logger,
        runInTransaction: async () => {
          throw commitFailure;
        },
      });

      const prepared = await failingService.prepareRefreshRotation(
        created.refreshToken,
      );

      await expect(
        failingService.commitRefreshRotation(prepared),
      ).rejects.toBeInstanceOf(ServiceUnavailableError);

      expect(
        logger.error.mock.calls.some(
          ([context]) =>
            context?.event === SESSION_SECURITY_EVENTS.REFRESH_FAILED &&
            context?.reason === "commit_failed",
        ),
      ).toBe(true);

      expect(
        logger.error.mock.calls.some(
          ([context]) => context?.reason === "unknown_commit_outcome",
        ),
      ).toBe(false);

      expect(logger.warn).not.toHaveBeenCalled();

      expect(await AuthSession.countDocuments()).toBe(1);
      expect(
        await AuthSession.findById(created.sessionId).lean(),
      ).toMatchObject({
        revokedAt: null,
        revokedReason: null,
        replacedBySessionId: null,
      });
    });

    it("returns ServiceUnavailableError for an ambiguous transaction commit outcome", async () => {
      const clock = createMutableClock();
      const logger = createTestLogger();
      const setupService = createSessionService({ config, now: clock.now });
      const created = await setupService.createSessionFamily({
        userId: newObjectId(),
      });

      const commitFailure = new Error(
        "Transaction commit outcome could not be confirmed.",
      );
      commitFailure.name = "TransactionCommitError";
      commitFailure.outcome = "unknown";

      const failingService = createSessionService({
        config,
        now: clock.now,
        logger,
        runInTransaction: async () => {
          throw commitFailure;
        },
      });

      const prepared = await failingService.prepareRefreshRotation(
        created.refreshToken,
      );

      await expect(
        failingService.commitRefreshRotation(prepared),
      ).rejects.toBeInstanceOf(ServiceUnavailableError);

      expect(
        logger.error.mock.calls.some(
          ([context]) =>
            context?.event === SESSION_SECURITY_EVENTS.REFRESH_FAILED &&
            context?.reason === "unknown_commit_outcome",
        ),
      ).toBe(true);

      expect(
        logger.error.mock.calls.some(
          ([context]) => context?.reason === "commit_failed",
        ),
      ).toBe(false);

      expect(logger.warn).not.toHaveBeenCalled();

      expect(await AuthSession.countDocuments()).toBe(1);
      expect(
        await AuthSession.findById(created.sessionId).lean(),
      ).toMatchObject({
        revokedAt: null,
        revokedReason: null,
        replacedBySessionId: null,
      });
    });

    it("treats presentation of a previously rotated token as confirmed reuse and revokes every active family session", async () => {
      const clock = createMutableClock();
      const logger = createTestLogger();
      const service = createSessionService({ config, now: clock.now, logger });
      const userId = newObjectId();
      const created = await service.createSessionFamily({ userId });
      const rotated = await service.rotateRefreshToken(created.refreshToken);
      const extraActiveToken = generateRefreshToken();
      const extraActiveSession = await AuthSession.create({
        userId,
        tokenFamilyId: created.tokenFamilyId,
        refreshTokenHash: hashRefreshToken(extraActiveToken),
        expiresAt: created.expiresAt,
      });

      const reuseError = await expectGenericAuthenticationError(
        service.rotateRefreshToken(created.refreshToken),
      );
      const unknownError = await expectGenericAuthenticationError(
        service.rotateRefreshToken(generateRefreshToken()),
      );

      expect(reuseError.message).toBe(unknownError.message);
      expect(reuseError.code).toBe(unknownError.code);
      expect(reuseError.statusCode).toBe(unknownError.statusCode);

      const sessions = await AuthSession.find({
        tokenFamilyId: created.tokenFamilyId,
      }).lean();

      expect(sessions).toHaveLength(3);
      const rotatedOld = sessions.find(
        (session) => String(session._id) === created.sessionId,
      );
      const replacement = sessions.find(
        (session) => String(session._id) === rotated.sessionId,
      );
      const seeded = sessions.find(
        (session) => String(session._id) === extraActiveSession.id,
      );

      expect(rotatedOld.revokedReason).toBe("rotated");
      for (const session of [replacement, seeded]) {
        expect(session.revokedReason).toBe("reuse");
        expect(session.revokedAt).toEqual(clock.current());
        expect(session.expiresAt).toEqual(created.expiresAt);
      }
      expect(
        await AuthSession.countDocuments({
          tokenFamilyId: created.tokenFamilyId,
          revokedAt: null,
        }),
      ).toBe(0);
      expect(await AuthSession.countDocuments({ revokedReason: "reuse" })).toBe(
        2,
      );

      expect(
        logger.warn.mock.calls.some(
          ([context]) =>
            context?.event === SESSION_SECURITY_EVENTS.REFRESH_REUSE_DETECTED &&
            context?.revokedReason === "reuse",
        ),
      ).toBe(true);
      const serializedLogs = JSON.stringify(logger.warn.mock.calls);
      expect(serializedLogs).not.toContain(created.refreshToken);
      expect(serializedLogs).not.toContain(rotated.refreshToken);
      expect(serializedLogs).not.toContain(sha256(created.refreshToken));
      expect(serializedLogs).not.toContain(rotated.refreshToken);

      await expectGenericAuthenticationError(
        service.rotateRefreshToken(rotated.refreshToken),
      );
      expect(await AuthSession.countDocuments()).toBe(3);
    });

    it("treats a revoked token presented after absolute expiry as reuse and revokes remaining family records", async () => {
      const clock = createMutableClock();
      const logger = createTestLogger();
      const service = createSessionService({ config, now: clock.now, logger });
      const created = await service.createSessionFamily({
        userId: newObjectId(),
      });
      const rotated = await service.rotateRefreshToken(created.refreshToken);

      clock.advanceSeconds(7 * 24 * 60 * 60 + 1);
      await expectGenericAuthenticationError(
        service.rotateRefreshToken(created.refreshToken),
      );

      const replacement = await AuthSession.findById(rotated.sessionId).lean();
      expect(replacement).toMatchObject({
        revokedReason: "reuse",
        revokedAt: clock.current(),
        expiresAt: created.expiresAt,
      });
      expect(
        await AuthSession.countDocuments({
          tokenFamilyId: created.tokenFamilyId,
          revokedReason: "reuse",
        }),
      ).toBe(1);
      expect(
        logger.warn.mock.calls.some(
          ([context]) =>
            context?.event === SESSION_SECURITY_EVENTS.REFRESH_REUSE_DETECTED,
        ),
      ).toBe(true);
    });

    it("returns the same generic authentication failure for unknown tokens", async () => {
      const logger = createTestLogger();
      const service = createSessionService({
        config,
        now: createMutableClock().now,
        logger,
      });

      const invalidInputs = [
        generateRefreshToken(),
        "",
        "not-a-token",
        null,
        undefined,
        123,
        "x".repeat(513),
      ];

      for (const input of invalidInputs) {
        await expectGenericAuthenticationError(
          service.rotateRefreshToken(input),
        );
      }

      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    });
  });

  describe("session revocation primitives", () => {
    it("revokes only the current family on logout", async () => {
      const clock = createMutableClock();
      const service = createSessionService({ config, now: clock.now });
      const userId = newObjectId();
      const firstFamily = await service.createSessionFamily({ userId });
      const rotated = await service.rotateRefreshToken(
        firstFamily.refreshToken,
      );
      const secondFamily = await service.createSessionFamily({ userId });
      const otherUserFamily = await service.createSessionFamily({
        userId: newObjectId(),
      });

      const wrongOwnerResult = await service.logoutSession({
        userId: newObjectId(),
        tokenFamilyId: firstFamily.tokenFamilyId,
      });
      expect(wrongOwnerResult).toEqual({ revokedCount: 0 });

      const result = await service.logoutSession({
        userId,
        tokenFamilyId: firstFamily.tokenFamilyId,
      });

      expect(result).toEqual({ revokedCount: 1 });
      expect(
        await service.getActiveSessionFamily({
          userId,
          tokenFamilyId: firstFamily.tokenFamilyId,
        }),
      ).toBeNull();

      const sessions = await AuthSession.find({
        tokenFamilyId: firstFamily.tokenFamilyId,
      }).lean();
      const original = sessions.find(
        (session) => String(session._id) === firstFamily.sessionId,
      );
      const replacement = sessions.find(
        (session) => String(session._id) === rotated.sessionId,
      );
      expect(original.revokedReason).toBe("rotated");
      expect(replacement.revokedReason).toBe("logout");
      expect(replacement.revokedAt).toEqual(clock.current());
      expect(replacement.expiresAt).toEqual(firstFamily.expiresAt);

      const secondSession = await AuthSession.findById(
        secondFamily.sessionId,
      ).lean();
      const otherSession = await AuthSession.findById(
        otherUserFamily.sessionId,
      ).lean();
      expect(secondSession.revokedAt).toBeNull();
      expect(otherSession.revokedAt).toBeNull();

      await expectGenericAuthenticationError(
        service.rotateRefreshToken(rotated.refreshToken),
      );
    });

    it("revokes every active session for logout-all without affecting other users", async () => {
      const clock = createMutableClock();
      const service = createSessionService({ config, now: clock.now });
      const userId = newObjectId();
      const otherUserId = newObjectId();
      const first = await service.createSessionFamily({ userId });
      const rotated = await service.rotateRefreshToken(first.refreshToken);
      const second = await service.createSessionFamily({ userId });
      const other = await service.createSessionFamily({
        userId: otherUserId,
      });
      clock.advanceSeconds(5);

      const result = await service.logoutAllSessions({ userId });

      expect(result).toEqual({ revokedCount: 2 });
      const firstFamilySessions = await AuthSession.find({
        tokenFamilyId: first.tokenFamilyId,
      }).lean();
      expect(
        firstFamilySessions.find(
          (session) => String(session._id) === first.sessionId,
        ).revokedReason,
      ).toBe("rotated");
      expect(
        firstFamilySessions.find(
          (session) => String(session._id) === rotated.sessionId,
        ).revokedReason,
      ).toBe("logout_all");
      expect(await AuthSession.findById(second.sessionId).lean()).toMatchObject(
        {
          revokedReason: "logout_all",
          revokedAt: clock.current(),
        },
      );
      expect(await AuthSession.findById(other.sessionId).lean()).toMatchObject({
        revokedAt: null,
        revokedReason: null,
      });
      expect(
        await AuthSession.countDocuments({
          userId,
          revokedAt: null,
        }),
      ).toBe(0);
      expect(
        await AuthSession.countDocuments({
          userId: otherUserId,
          revokedAt: null,
        }),
      ).toBe(1);
    });

    it("revokes every active session with account_disabled for disabled accounts", async () => {
      const clock = createMutableClock();
      const service = createSessionService({ config, now: clock.now });
      const userId = newObjectId();
      const otherUserId = newObjectId();
      const first = await service.createSessionFamily({ userId });
      const second = await service.createSessionFamily({ userId });
      const other = await service.createSessionFamily({
        userId: otherUserId,
      });
      clock.advanceSeconds(30);

      const result = await service.disableAccountSessions({ userId });

      expect(result).toEqual({ revokedCount: 2 });
      const userSessions = await AuthSession.find({ userId }).lean();
      for (const session of userSessions) {
        expect(session.revokedReason).toBe("account_disabled");
        expect(session.revokedAt).toEqual(clock.current());
        expect(session.expiresAt).toEqual(
          String(session._id) === first.sessionId
            ? first.expiresAt
            : second.expiresAt,
        );
      }
      expect(await AuthSession.findById(other.sessionId).lean()).toMatchObject({
        revokedAt: null,
        revokedReason: null,
      });
      expect(
        await service.getActiveSessionFamily({
          userId,
          tokenFamilyId: first.tokenFamilyId,
        }),
      ).toBeNull();
      await expectGenericAuthenticationError(
        service.rotateRefreshToken(first.refreshToken),
      );
    });

    it("rejects unsupported revocation reasons and invalid identifiers", async () => {
      const service = createSessionService({
        config,
        now: createMutableClock().now,
      });

      await expect(
        service.revokeSessionFamily({
          userId: newObjectId(),
          tokenFamilyId: "family-1",
          reason: "rotated",
        }),
      ).rejects.toBeInstanceOf(TypeError);
      await expect(
        service.logoutSession({
          userId: "not-an-object-id",
          tokenFamilyId: "family-1",
        }),
      ).rejects.toBeInstanceOf(TypeError);
      await expect(
        service.logoutSession({ userId: newObjectId(), tokenFamilyId: "" }),
      ).rejects.toBeInstanceOf(TypeError);
    });
  });

  describe("transactional revocation and refresh concurrency", () => {
    it("propagates transaction and commit failures without revoking sessions", async () => {
      const clock = createMutableClock();
      const userId = newObjectId();
      const setupService = createSessionService({ config, now: clock.now });
      const firstFamily = await setupService.createSessionFamily({ userId });
      const secondFamily = await setupService.createSessionFamily({ userId });
      const failingService = createSessionService({
        config,
        now: clock.now,
        runInTransaction: (work) =>
          runInTransaction(async (transactionSession) => {
            await work(transactionSession);
            throw new Error("Simulated commit failure");
          }),
      });

      await expect(
        failingService.logoutSession({
          userId,
          tokenFamilyId: firstFamily.tokenFamilyId,
        }),
      ).rejects.toThrow("Simulated commit failure");
      await expect(
        failingService.logoutAllSessions({ userId }),
      ).rejects.toThrow("Simulated commit failure");

      expect(
        await AuthSession.countDocuments({
          userId,
          revokedAt: null,
          revokedReason: null,
        }),
      ).toBe(2);
      expect(
        await AuthSession.findById(firstFamily.sessionId).lean(),
      ).toMatchObject({ revokedAt: null, revokedReason: null });
      expect(
        await AuthSession.findById(secondFamily.sessionId).lean(),
      ).toMatchObject({ revokedAt: null, revokedReason: null });

      const result = await setupService.logoutAllSessions({ userId });
      expect(result).toEqual({ revokedCount: 2 });
      expect(
        await AuthSession.countDocuments({
          userId,
          revokedAt: null,
        }),
      ).toBe(0);
    });

    it("prevents a concurrent refresh from surviving a confirmed family logout", async () => {
      const clock = createMutableClock();
      const logger = createTestLogger();
      const setupService = createSessionService({ config, now: clock.now });
      const userId = newObjectId();
      const created = await setupService.createSessionFamily({ userId });

      let releaseLogoutCommit;
      const logoutCanCommit = new Promise((resolve) => {
        releaseLogoutCommit = resolve;
      });
      let signalLogoutWrites;
      const logoutWritesFinished = new Promise((resolve) => {
        signalLogoutWrites = resolve;
      });
      const logoutService = createSessionService({
        config,
        now: clock.now,
        logger,
        runInTransaction: (work) =>
          runInTransaction(async (transactionSession) => {
            const result = await work(transactionSession);
            signalLogoutWrites();
            await logoutCanCommit;
            return result;
          }),
      });
      const refreshService = createSessionService({
        config,
        now: clock.now,
        logger,
      });

      const logoutPromise = settle(
        logoutService.logoutSession({
          userId,
          tokenFamilyId: created.tokenFamilyId,
        }),
      );
      await logoutWritesFinished;

      const refreshPromise = settle(
        refreshService.rotateRefreshToken(created.refreshToken),
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      releaseLogoutCommit();

      const [logoutResult, refreshResult] = await Promise.all([
        logoutPromise,
        refreshPromise,
      ]);

      expect(logoutResult.status).toBe("fulfilled");
      expect(logoutResult.value).toEqual({ revokedCount: 1 });
      expect(refreshResult.status).toBe("rejected");
      expect(refreshResult.reason).toBeInstanceOf(AuthenticationError);

      const sessions = await AuthSession.find({
        tokenFamilyId: created.tokenFamilyId,
      }).lean();
      expect(sessions).toHaveLength(1);
      expect(sessions[0]).toMatchObject({
        _id: new mongoose.Types.ObjectId(created.sessionId),
        revokedReason: "logout",
      });
      expect(
        await AuthSession.countDocuments({
          tokenFamilyId: created.tokenFamilyId,
          revokedAt: null,
        }),
      ).toBe(0);
    });

    it("prevents a concurrent refresh from surviving logout-all", async () => {
      const clock = createMutableClock();
      const logger = createTestLogger();
      const setupService = createSessionService({ config, now: clock.now });
      const userId = newObjectId();
      const firstFamily = await setupService.createSessionFamily({ userId });
      const otherDeviceFamily = await setupService.createSessionFamily({
        userId,
      });
      const otherUserFamily = await setupService.createSessionFamily({
        userId: newObjectId(),
      });

      let releaseLogoutAllCommit;
      const logoutAllCanCommit = new Promise((resolve) => {
        releaseLogoutAllCommit = resolve;
      });
      let signalLogoutAllWrites;
      const logoutAllWritesFinished = new Promise((resolve) => {
        signalLogoutAllWrites = resolve;
      });
      const logoutAllService = createSessionService({
        config,
        now: clock.now,
        logger,
        runInTransaction: (work) =>
          runInTransaction(async (transactionSession) => {
            const result = await work(transactionSession);
            signalLogoutAllWrites();
            await logoutAllCanCommit;
            return result;
          }),
      });
      const refreshService = createSessionService({
        config,
        now: clock.now,
        logger,
      });

      const logoutAllPromise = settle(
        logoutAllService.logoutAllSessions({ userId }),
      );
      await logoutAllWritesFinished;

      const refreshPromise = settle(
        refreshService.rotateRefreshToken(firstFamily.refreshToken),
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      releaseLogoutAllCommit();

      const [logoutAllResult, refreshResult] = await Promise.all([
        logoutAllPromise,
        refreshPromise,
      ]);

      expect(logoutAllResult.status).toBe("fulfilled");
      expect(logoutAllResult.value).toEqual({ revokedCount: 2 });
      expect(refreshResult.status).toBe("rejected");
      expect(refreshResult.reason).toBeInstanceOf(AuthenticationError);

      const userSessions = await AuthSession.find({ userId }).lean();
      expect(userSessions).toHaveLength(2);
      expect(
        userSessions.every((session) => session.revokedReason === "logout_all"),
      ).toBe(true);
      expect(
        await AuthSession.countDocuments({
          userId,
          revokedAt: null,
        }),
      ).toBe(0);
      expect(
        await AuthSession.countDocuments({
          userId: otherUserFamily.userId,
          revokedAt: null,
        }),
      ).toBe(1);
      expect(
        await AuthSession.countDocuments({
          tokenFamilyId: otherDeviceFamily.tokenFamilyId,
          revokedAt: null,
        }),
      ).toBe(0);
    });

    it("makes logout fail safely when a refresh commits first, and allows a retry", async () => {
      const clock = createMutableClock();
      const logger = createTestLogger();
      const setupService = createSessionService({ config, now: clock.now });
      const userId = newObjectId();
      const secondFamily = await setupService.createSessionFamily({ userId });
      const firstFamily = await setupService.createSessionFamily({ userId });

      let releaseRefreshCommit;
      const refreshCanCommit = new Promise((resolve) => {
        releaseRefreshCommit = resolve;
      });
      let signalRefreshWrites;
      const refreshWritesFinished = new Promise((resolve) => {
        signalRefreshWrites = resolve;
      });
      const refreshService = createSessionService({
        config,
        now: clock.now,
        logger,
        runInTransaction: (work) =>
          runInTransaction(async (transactionSession) => {
            const result = await work(transactionSession);
            signalRefreshWrites();
            await refreshCanCommit;
            return result;
          }),
      });
      const logoutService = createSessionService({
        config,
        now: clock.now,
        logger,
      });

      const refreshPromise = settle(
        refreshService.rotateRefreshToken(firstFamily.refreshToken),
      );
      await refreshWritesFinished;

      const logoutPromise = settle(
        logoutService.logoutSession({
          userId,
          tokenFamilyId: firstFamily.tokenFamilyId,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      releaseRefreshCommit();

      const [refreshResult, logoutResult] = await Promise.all([
        refreshPromise,
        logoutPromise,
      ]);

      expect(refreshResult.status).toBe("fulfilled");
      expect(refreshResult.value.tokenFamilyId).toBe(firstFamily.tokenFamilyId);
      expect(logoutResult.status).toBe("rejected");
      expect(logoutResult.reason).not.toBeInstanceOf(AuthenticationError);

      expect(
        await AuthSession.countDocuments({
          tokenFamilyId: firstFamily.tokenFamilyId,
          revokedAt: null,
        }),
      ).toBe(1);
      expect(
        await AuthSession.findById(secondFamily.sessionId).lean(),
      ).toMatchObject({ revokedAt: null });

      const retryResult = await setupService.logoutSession({
        userId,
        tokenFamilyId: firstFamily.tokenFamilyId,
      });
      expect(retryResult).toEqual({ revokedCount: 1 });
      expect(
        await AuthSession.countDocuments({
          tokenFamilyId: firstFamily.tokenFamilyId,
          revokedAt: null,
        }),
      ).toBe(0);
    });

    it("makes logout-all fail safely when a refresh commits first, and allows a retry", async () => {
      const clock = createMutableClock();
      const logger = createTestLogger();
      const setupService = createSessionService({ config, now: clock.now });
      const userId = newObjectId();
      const firstFamily = await setupService.createSessionFamily({ userId });
      const secondFamily = await setupService.createSessionFamily({ userId });

      let releaseRefreshCommit;
      const refreshCanCommit = new Promise((resolve) => {
        releaseRefreshCommit = resolve;
      });
      let signalRefreshWrites;
      const refreshWritesFinished = new Promise((resolve) => {
        signalRefreshWrites = resolve;
      });
      const refreshService = createSessionService({
        config,
        now: clock.now,
        logger,
        runInTransaction: (work) =>
          runInTransaction(async (transactionSession) => {
            const result = await work(transactionSession);
            signalRefreshWrites();
            await refreshCanCommit;
            return result;
          }),
      });
      const logoutAllService = createSessionService({
        config,
        now: clock.now,
        logger,
      });

      const refreshPromise = settle(
        refreshService.rotateRefreshToken(firstFamily.refreshToken),
      );
      await refreshWritesFinished;

      const logoutAllPromise = settle(
        logoutAllService.logoutAllSessions({ userId }),
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      releaseRefreshCommit();

      const [refreshResult, logoutAllResult] = await Promise.all([
        refreshPromise,
        logoutAllPromise,
      ]);

      expect(refreshResult.status).toBe("fulfilled");
      expect(logoutAllResult.status).toBe("rejected");
      expect(logoutAllResult.reason).not.toBeInstanceOf(AuthenticationError);

      expect(
        await AuthSession.countDocuments({
          userId,
          revokedAt: null,
        }),
      ).toBe(2);

      const retryResult = await setupService.logoutAllSessions({ userId });
      expect(retryResult).toEqual({ revokedCount: 2 });
      expect(
        await AuthSession.countDocuments({
          userId,
          revokedAt: null,
        }),
      ).toBe(0);
      expect(
        await AuthSession.countDocuments({
          tokenFamilyId: secondFamily.tokenFamilyId,
          revokedReason: "logout_all",
        }),
      ).toBe(1);
    });
  });

  describe("authenticated session resolution", () => {
    it("returns current database roles and safe presented user context", async () => {
      const clock = createMutableClock();
      const service = createSessionService({ config, now: clock.now });
      const user = await createTestUser({
        passwordHash: "stored-password-hash",
        roles: [ROLES.CUSTOMER],
      });
      const created = await service.createSessionFamily({
        userId: user._id,
      });

      const context = await service.authenticateSession({
        userId: user._id.toString(),
        tokenFamilyId: created.tokenFamilyId,
      });

      expect(context).toEqual({
        user: {
          id: user._id.toString(),
          name: user.name,
          email: user.email,
          photoURL: null,
          roles: ["customer"],
          status: "active",
        },
        session: {
          id: created.sessionId,
          userId: user._id.toString(),
          tokenFamilyId: created.tokenFamilyId,
          expiresAt: created.expiresAt,
        },
      });
      expect(context.user).not.toHaveProperty("passwordHash");

      await User.updateOne(
        { _id: user._id },
        { $set: { roles: [ROLES.CUSTOMER, ROLES.STORE_MANAGER] } },
      );
      const refreshedContext = await service.authenticateSession({
        userId: user._id.toString(),
        tokenFamilyId: created.tokenFamilyId,
      });
      expect(refreshedContext.user.roles).toEqual([
        "customer",
        "store_manager",
      ]);
    });

    it("rejects mismatched ownership, revoked or expired families, and inactive or suspended users", async () => {
      const clock = createMutableClock();
      const service = createSessionService({ config, now: clock.now });
      const user = await createTestUser();
      const created = await service.createSessionFamily({
        userId: user._id,
      });

      await expectGenericAuthenticationError(
        service.authenticateSession({
          userId: newObjectId(),
          tokenFamilyId: created.tokenFamilyId,
        }),
      );
      await expectGenericAuthenticationError(
        service.authenticateSession({
          userId: user._id,
          tokenFamilyId: "unknown-family",
        }),
      );

      await User.updateOne({ _id: user._id }, { $set: { status: "inactive" } });
      await expectGenericAuthenticationError(
        service.authenticateSession({
          userId: user._id,
          tokenFamilyId: created.tokenFamilyId,
        }),
      );

      await User.updateOne(
        { _id: user._id },
        { $set: { status: "suspended" } },
      );
      await expectGenericAuthenticationError(
        service.authenticateSession({
          userId: user._id,
          tokenFamilyId: created.tokenFamilyId,
        }),
      );

      await User.updateOne({ _id: user._id }, { $set: { status: "active" } });
      await AuthSession.updateOne(
        { _id: created.sessionId },
        { $set: { expiresAt: new Date(clock.current().getTime() - 1) } },
      );
      await expectGenericAuthenticationError(
        service.authenticateSession({
          userId: user._id,
          tokenFamilyId: created.tokenFamilyId,
        }),
      );

      const secondFamily = await service.createSessionFamily({
        userId: user._id,
      });
      await service.logoutSession({
        userId: user._id,
        tokenFamilyId: secondFamily.tokenFamilyId,
      });
      await expectGenericAuthenticationError(
        service.authenticateSession({
          userId: user._id,
          tokenFamilyId: secondFamily.tokenFamilyId,
        }),
      );
    });

    it("generates a secure family id and uses the injected token generator", async () => {
      const fixedToken = generateRefreshToken();
      const fixedFamily = generateTokenFamilyId();
      const service = createSessionService({
        config,
        now: createMutableClock().now,
        generateToken: () => fixedToken,
        generateFamilyId: () => fixedFamily,
      });

      const created = await service.createSessionFamily({
        userId: newObjectId(),
      });

      expect(created.refreshToken).toBe(fixedToken);
      expect(created.tokenFamilyId).toBe(fixedFamily);
      expect(await AuthSession.countDocuments()).toBe(1);
    });
  });
});
