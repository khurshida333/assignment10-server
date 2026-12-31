// server/tests/models.test.js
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
import {
  AUDIT_ACTOR_TYPES,
  AUDIT_METADATA_ALLOWED_KEYS,
  AuditLog,
  AuditLogAppendOnlyError,
  isValidAuditMetadata,
} from "../src/models/audit-log.model.js";
import {
  AUTH_SESSION_REVOCATION_REASONS,
  AuthSession,
} from "../src/models/auth-session.model.js";
import { OAuthAccount } from "../src/models/oauth-account.model.js";
import { User } from "../src/models/user.model.js";

const TEST_DATABASE_NAME = "greenbasket_stage32_models_test";
const MEMORY_SERVER_BINARY_VERSION = "7.0.14";

function createTestLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function newObjectId() {
  return new mongoose.Types.ObjectId();
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function futureDate(days = 7) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

async function expectDuplicateKey(operation) {
  let caughtError;

  try {
    await operation();
  } catch (error) {
    caughtError = error;
  }

  expect(caughtError).toBeDefined();
  expect(caughtError.code).toBe(11000);
}

function createAuditPayload(overrides = {}) {
  return {
    actorType: AUDIT_ACTOR_TYPES.SYSTEM,
    action: "seller_application.approved",
    targetType: "sellerApplication",
    targetId: newObjectId(),
    metadata: {
      previousStatus: "under_review",
      newStatus: "approved",
      reason: "Documents verified",
      changedFields: ["status"],
    },
    requestId: "req_audit_test",
    ipAddress: "203.0.113.10",
    ...overrides,
  };
}

function createUserPayload(overrides = {}) {
  return {
    name: "Rahim Ahmed",
    email: "rahim@example.com",
    ...overrides,
  };
}

let replSet;
let testConfig;
const logger = createTestLogger();

describe("Stage 3.2 identity persistence models", () => {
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

    testConfig = loadEnv({
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      MONGODB_URI: replSet.getUri(),
      MONGODB_DB_NAME: TEST_DATABASE_NAME,
      MONGODB_SERVER_SELECTION_TIMEOUT_MS: "5000",
      MONGODB_MAX_POOL_SIZE: "5",
      MONGODB_MIN_POOL_SIZE: "1",
    });

    await connectDatabase(testConfig, { logger });
    await Promise.all([
      User.init(),
      AuthSession.init(),
      OAuthAccount.init(),
      AuditLog.init(),
    ]);
  }, 180_000);

  afterEach(async () => {
    await Promise.all([
      User.collection.deleteMany({}),
      AuthSession.collection.deleteMany({}),
      OAuthAccount.collection.deleteMany({}),
      AuditLog.collection.deleteMany({}),
    ]);
  });

  afterAll(async () => {
    await disconnectDatabase({ logger });
    await replSet?.stop();
  });

  describe("User model", () => {
    it("normalizes email and applies public customer defaults", async () => {
      const user = await User.create(
        createUserPayload({
          name: "  Rahim Ahmed  ",
          email: "  Rahim@Example.COM  ",
        }),
      );

      expect(user.name).toBe("Rahim Ahmed");
      expect(user.email).toBe("rahim@example.com");
      expect(user.passwordHash).toBeUndefined();
      expect(user.photoURL).toBeNull();
      expect(user.phone).toBeNull();
      expect(user.roles).toEqual(["customer"]);
      expect(user.status).toBe("active");
      expect(user.emailVerifiedAt).toBeNull();
      expect(user.createdAt).toBeInstanceOf(Date);
      expect(user.updatedAt).toBeInstanceOf(Date);
    });

    it("supports optional password hashes and hides them from normal queries", async () => {
      const passwordHash = "stored-argon2id-hash-value";
      const emailUser = await User.create(
        createUserPayload({
          email: "email-user@example.com",
          passwordHash,
        }),
      );
      await User.create(
        createUserPayload({ email: "google-only@example.com" }),
      );

      expect(emailUser.passwordHash).toBe(passwordHash);

      const normalQuery = await User.findById(emailUser._id);
      expect(normalQuery.passwordHash).toBeUndefined();
      expect(normalQuery.toObject().passwordHash).toBeUndefined();

      const passwordQuery = await User.findById(emailUser._id).select(
        "+passwordHash",
      );
      expect(passwordQuery.passwordHash).toBe(passwordHash);

      const googleOnly = await User.findOne({
        email: "google-only@example.com",
      });
      expect(googleOnly.passwordHash).toBeUndefined();
    });

    it("enforces unique normalized email addresses in MongoDB", async () => {
      await User.create(
        createUserPayload({ email: "Unique.User@Example.com" }),
      );

      await expectDuplicateKey(() =>
        User.create(
          createUserPayload({
            email: "  unique.user@example.COM ",
          }),
        ),
      );
    });

    it("normalizes emails on document updates", async () => {
      const user = await User.create(
        createUserPayload({ email: "first@example.com" }),
      );

      user.email = " Updated@Example.COM ";
      await user.save();

      expect(user.email).toBe("updated@example.com");
    });

    it("rejects missing required profile fields and invalid emails", async () => {
      await expect(
        User.create({ email: "missing-name@example.com" }),
      ).rejects.toThrow(/name/i);
      await expect(User.create({ name: "Missing Email" })).rejects.toThrow(
        /email/i,
      );
      await expect(
        User.create(createUserPayload({ email: "not-an-email" })),
      ).rejects.toThrow(/email must be a valid email address/);
    });

    it("accepts valid role combinations and defaults to customer only", async () => {
      const cases = [
        { roles: undefined, expected: ["customer"] },
        { roles: ["customer"], expected: ["customer"] },
        {
          roles: ["customer", "store_manager"],
          expected: ["customer", "store_manager"],
        },
        { roles: ["admin"], expected: ["admin"] },
      ];

      for (const [index, testCase] of cases.entries()) {
        const payload = createUserPayload({
          email: `role-case-${index}@example.com`,
        });

        if (testCase.roles !== undefined) {
          payload.roles = testCase.roles;
        }

        const user = new User(payload);
        await user.validate();
        expect(user.roles).toEqual(testCase.expected);
      }
    });

    it("rejects invalid, duplicate, empty, and store_manager-only role sets", async () => {
      const invalidRoleSets = [
        [],
        ["customer", "customer"],
        ["store_manager"],
        ["customer", "owner"],
        ["customer", "store_manager", "store_manager"],
      ];

      for (const [index, roles] of invalidRoleSets.entries()) {
        const user = new User(
          createUserPayload({
            email: `invalid-role-${index}@example.com`,
            roles,
          }),
        );

        await expect(user.validate()).rejects.toHaveProperty(
          "name",
          "ValidationError",
        );
      }
    });

    it("validates account status values", async () => {
      for (const [index, status] of [
        "active",
        "inactive",
        "suspended",
      ].entries()) {
        const user = new User(
          createUserPayload({
            email: `status-${index}@example.com`,
            status,
          }),
        );
        await user.validate();
        expect(user.status).toBe(status);
      }

      const invalid = new User(
        createUserPayload({
          email: "status-invalid@example.com",
          status: "pending",
        }),
      );
      await expect(invalid.validate()).rejects.toHaveProperty(
        "name",
        "ValidationError",
      );
    });

    it("defines the required email, roles, and status indexes", async () => {
      const indexes = await User.collection.indexes();
      const emailIndex = indexes.find(
        (index) => index.name === "users_email_unique",
      );
      const rolesIndex = indexes.find((index) => index.name === "users_roles");
      const statusIndex = indexes.find(
        (index) => index.name === "users_status",
      );

      expect(emailIndex).toMatchObject({ key: { email: 1 }, unique: true });
      expect(rolesIndex).toMatchObject({ key: { roles: 1 } });
      expect(statusIndex).toMatchObject({ key: { status: 1 } });
    });
  });

  describe("AuthSession model", () => {
    it("creates a session record with hash, family, expiry, and null revocation fields", async () => {
      const userId = newObjectId();
      const refreshTokenHash = sha256("refresh-token-one");
      const expiresAt = futureDate();

      const session = await AuthSession.create({
        userId,
        tokenFamilyId: " family-one ",
        refreshTokenHash,
        expiresAt,
        userAgent: "Vitest browser",
        ipAddress: "198.51.100.20",
      });

      expect(session.userId.toString()).toBe(userId.toString());
      expect(session.tokenFamilyId).toBe("family-one");
      expect(session.refreshTokenHash).toBe(refreshTokenHash);
      expect(session.expiresAt).toEqual(expiresAt);
      expect(session.revokedAt).toBeNull();
      expect(session.revokedReason).toBeNull();
      expect(session.replacedBySessionId).toBeNull();
      expect(session.lastUsedAt).toBeNull();
      expect(session.userAgent).toBe("Vitest browser");
      expect(session.ipAddress).toBe("198.51.100.20");
      expect(session.createdAt).toBeInstanceOf(Date);
      expect(session.updatedAt).toBeInstanceOf(Date);
    });

    it("rejects raw tokens and non-SHA-256 refresh token hash values", async () => {
      const base = {
        userId: newObjectId(),
        tokenFamilyId: "family-validation",
        expiresAt: futureDate(),
      };

      const rawTokenSession = new AuthSession({
        ...base,
        refreshTokenHash: "raw-refresh-token-value",
      });
      await expect(rawTokenSession.validate()).rejects.toHaveProperty(
        "name",
        "ValidationError",
      );

      const shortHashSession = new AuthSession({
        ...base,
        refreshTokenHash: "a".repeat(63),
      });
      await expect(shortHashSession.validate()).rejects.toHaveProperty(
        "name",
        "ValidationError",
      );

      const uppercaseHashSession = new AuthSession({
        ...base,
        refreshTokenHash: "A".repeat(64),
      });
      await expect(uppercaseHashSession.validate()).rejects.toHaveProperty(
        "name",
        "ValidationError",
      );
    });

    it("requires a SHA-256 hash, user, family, and expiry", async () => {
      const missingHash = new AuthSession({
        userId: newObjectId(),
        tokenFamilyId: "family-missing-hash",
        expiresAt: futureDate(),
      });
      await expect(missingHash.validate()).rejects.toHaveProperty(
        "name",
        "ValidationError",
      );

      const missingExpiry = new AuthSession({
        userId: newObjectId(),
        tokenFamilyId: "family-missing-expiry",
        refreshTokenHash: sha256("missing-expiry"),
      });
      await expect(missingExpiry.validate()).rejects.toHaveProperty(
        "name",
        "ValidationError",
      );

      const missingFamily = new AuthSession({
        userId: newObjectId(),
        refreshTokenHash: sha256("missing-family"),
        expiresAt: futureDate(),
      });
      await expect(missingFamily.validate()).rejects.toHaveProperty(
        "name",
        "ValidationError",
      );

      const missingUser = new AuthSession({
        tokenFamilyId: "family-missing-user",
        refreshTokenHash: sha256("missing-user"),
        expiresAt: futureDate(),
      });
      await expect(missingUser.validate()).rejects.toHaveProperty(
        "name",
        "ValidationError",
      );
    });

    it("enforces unique refresh token hashes in MongoDB", async () => {
      const refreshTokenHash = sha256("shared-refresh-token");

      await AuthSession.create({
        userId: newObjectId(),
        tokenFamilyId: "family-a",
        refreshTokenHash,
        expiresAt: futureDate(),
      });

      await expectDuplicateKey(() =>
        AuthSession.create({
          userId: newObjectId(),
          tokenFamilyId: "family-b",
          refreshTokenHash,
          expiresAt: futureDate(),
        }),
      );
    });

    it("accepts every approved revocation reason when revokedAt is set", async () => {
      for (const [
        index,
        revokedReason,
      ] of AUTH_SESSION_REVOCATION_REASONS.entries()) {
        const session = await AuthSession.create({
          userId: newObjectId(),
          tokenFamilyId: `family-revoked-${index}`,
          refreshTokenHash: sha256(`revoked-${index}`),
          expiresAt: futureDate(),
          revokedAt: new Date(),
          revokedReason,
        });

        expect(session.revokedReason).toBe(revokedReason);
        expect(session.revokedAt).toBeInstanceOf(Date);
      }
    });

    it("rejects unknown revocation reasons", async () => {
      const session = new AuthSession({
        userId: newObjectId(),
        tokenFamilyId: "family-invalid-reason",
        refreshTokenHash: sha256("invalid-reason"),
        expiresAt: futureDate(),
        revokedAt: new Date(),
        revokedReason: "password_changed",
      });

      await expect(session.validate()).rejects.toHaveProperty(
        "name",
        "ValidationError",
      );
    });

    it("requires revocation timestamp and reason to be set together", async () => {
      const reasonWithoutTimestamp = new AuthSession({
        userId: newObjectId(),
        tokenFamilyId: "family-reason-only",
        refreshTokenHash: sha256("reason-only"),
        expiresAt: futureDate(),
        revokedReason: "logout",
      });
      await expect(reasonWithoutTimestamp.validate()).rejects.toHaveProperty(
        "name",
        "ValidationError",
      );

      const timestampWithoutReason = new AuthSession({
        userId: newObjectId(),
        tokenFamilyId: "family-time-only",
        refreshTokenHash: sha256("time-only"),
        expiresAt: futureDate(),
        revokedAt: new Date(),
      });
      await expect(timestampWithoutReason.validate()).rejects.toHaveProperty(
        "name",
        "ValidationError",
      );
    });

    it("defines the required family, revocation, expiry, and TTL indexes", async () => {
      const indexes = await AuthSession.collection.indexes();
      const hashIndex = indexes.find(
        (index) => index.name === "auth_sessions_refresh_token_hash_unique",
      );
      const userIndex = indexes.find(
        (index) => index.name === "auth_sessions_user_id",
      );
      const familyIndex = indexes.find(
        (index) => index.name === "auth_sessions_token_family_id",
      );
      const lookupIndex = indexes.find(
        (index) => index.name === "auth_sessions_family_revocation_expiry",
      );
      const ttlIndex = indexes.find(
        (index) => index.name === "auth_sessions_expires_at_ttl",
      );

      expect(hashIndex).toMatchObject({
        key: { refreshTokenHash: 1 },
        unique: true,
      });
      expect(userIndex).toMatchObject({ key: { userId: 1 } });
      expect(familyIndex).toMatchObject({ key: { tokenFamilyId: 1 } });
      expect(lookupIndex).toMatchObject({
        key: { tokenFamilyId: 1, revokedAt: 1, expiresAt: 1 },
      });
      expect(ttlIndex).toMatchObject({
        key: { expiresAt: 1 },
        expireAfterSeconds: 0,
      });
    });
  });

  describe("OAuthAccount model", () => {
    it("creates a Google identity link with timestamps", async () => {
      const userId = newObjectId();
      const account = await OAuthAccount.create({
        userId,
        provider: "google",
        providerAccountId: "google-subject-123",
      });

      expect(account.userId.toString()).toBe(userId.toString());
      expect(account.provider).toBe("google");
      expect(account.providerAccountId).toBe("google-subject-123");
      expect(account.createdAt).toBeInstanceOf(Date);
      expect(account.updatedAt).toBeInstanceOf(Date);
    });

    it("validates provider and required identity fields", async () => {
      const invalidProvider = new OAuthAccount({
        userId: newObjectId(),
        provider: "github",
        providerAccountId: "github-id",
      });
      await expect(invalidProvider.validate()).rejects.toHaveProperty(
        "name",
        "ValidationError",
      );

      for (const payload of [
        { provider: "google", providerAccountId: "missing-user" },
        { userId: newObjectId(), provider: "google" },
        { userId: newObjectId(), providerAccountId: "missing-provider" },
      ]) {
        const account = new OAuthAccount(payload);
        await expect(account.validate()).rejects.toHaveProperty(
          "name",
          "ValidationError",
        );
      }
    });

    it("prevents one Google identity from linking to multiple users", async () => {
      await OAuthAccount.create({
        userId: newObjectId(),
        provider: "google",
        providerAccountId: "shared-google-subject",
      });

      await expectDuplicateKey(() =>
        OAuthAccount.create({
          userId: newObjectId(),
          provider: "google",
          providerAccountId: "shared-google-subject",
        }),
      );
    });

    it("prevents one user from linking multiple Google accounts", async () => {
      const userId = newObjectId();
      await OAuthAccount.create({
        userId,
        provider: "google",
        providerAccountId: "google-subject-a",
      });

      await expectDuplicateKey(() =>
        OAuthAccount.create({
          userId,
          provider: "google",
          providerAccountId: "google-subject-b",
        }),
      );
    });

    it("defines both unique compound indexes and the user lookup index", async () => {
      const indexes = await OAuthAccount.collection.indexes();
      const providerAccountIndex = indexes.find(
        (index) => index.name === "oauth_accounts_provider_account_unique",
      );
      const providerUserIndex = indexes.find(
        (index) => index.name === "oauth_accounts_provider_user_unique",
      );
      const userIndex = indexes.find(
        (index) => index.name === "oauth_accounts_user_id",
      );

      expect(providerAccountIndex).toMatchObject({
        key: { provider: 1, providerAccountId: 1 },
        unique: true,
      });
      expect(providerUserIndex).toMatchObject({
        key: { provider: 1, userId: 1 },
        unique: true,
      });
      expect(userIndex).toMatchObject({ key: { userId: 1 } });
    });
  });

  describe("AuditLog model", () => {
    it("creates system and user actor records with only createdAt", async () => {
      const targetId = newObjectId();
      const systemLog = await AuditLog.create(
        createAuditPayload({
          actorType: AUDIT_ACTOR_TYPES.SYSTEM,
          targetId,
        }),
      );

      expect(systemLog.actorType).toBe("system");
      expect(systemLog.actorId).toBeNull();
      expect(systemLog.action).toBe("seller_application.approved");
      expect(systemLog.targetType).toBe("sellerApplication");
      expect(systemLog.targetId.toString()).toBe(targetId.toString());
      expect(systemLog.metadata).toEqual({
        previousStatus: "under_review",
        newStatus: "approved",
        reason: "Documents verified",
        changedFields: ["status"],
      });
      expect(systemLog.requestId).toBe("req_audit_test");
      expect(systemLog.ipAddress).toBe("203.0.113.10");
      expect(systemLog.createdAt).toBeInstanceOf(Date);
      expect(systemLog.updatedAt).toBeUndefined();
      expect(systemLog.toObject()).not.toHaveProperty("updatedAt");

      const adminId = newObjectId();
      const userLog = await AuditLog.create(
        createAuditPayload({
          actorType: AUDIT_ACTOR_TYPES.USER,
          actorId: adminId,
          action: "user.role_changed",
          targetType: "user",
          targetId,
          metadata: {
            previousRole: "customer",
            newRole: "store_manager",
            roles: ["customer", "store_manager"],
          },
        }),
      );

      expect(userLog.actorId.toString()).toBe(adminId.toString());
    });

    it("requires valid actor combinations and required target/action fields", async () => {
      const invalidPayloads = [
        createAuditPayload({ actorType: "service" }),
        createAuditPayload({
          actorType: AUDIT_ACTOR_TYPES.USER,
          actorId: undefined,
        }),
        createAuditPayload({
          actorType: AUDIT_ACTOR_TYPES.SYSTEM,
          actorId: newObjectId(),
        }),
        createAuditPayload({ action: "" }),
        createAuditPayload({ targetType: "" }),
        createAuditPayload({ targetId: undefined }),
      ];

      for (const payload of invalidPayloads) {
        const log = new AuditLog(payload);
        await expect(log.validate()).rejects.toHaveProperty(
          "name",
          "ValidationError",
        );
      }
    });

    it("validates metadata against the explicit allowlist", () => {
      expect(isValidAuditMetadata({})).toBe(true);
      expect(
        isValidAuditMetadata({
          previousStatus: "pending",
          newStatus: "approved",
          reason: "Verified",
          roles: ["customer", "store_manager"],
          onboardingFeeAmount: 50000,
          changedFields: ["status", "roles"],
          provider: "google",
        }),
      ).toBe(true);

      const invalidMetadata = [
        null,
        [],
        "not-an-object",
        { arbitrary: "value" },
        { password: "secret-password" },
        { passwordHash: "stored-hash" },
        { refreshToken: "raw-token" },
        { accessToken: "token" },
        { secret: "secret-value" },
        { note: { nested: "value" } },
        { note: ["valid", { nested: "value" }] },
        { note: "x".repeat(501) },
        { roles: Array.from({ length: 26 }, () => "customer") },
        { previousStatus: undefined },
        { newAmount: Number.NaN },
        { note: "$argon2id$v=19$m=65536,t=3,p=1$salt$hash" },
        { note: sha256("looks-like-a-hash") },
        { note: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature" },
        { note: "Bearer raw-token-value" },
      ];

      for (const metadata of invalidMetadata) {
        expect(isValidAuditMetadata(metadata)).toBe(false);
      }

      expect(AUDIT_METADATA_ALLOWED_KEYS).toContain("reason");
      expect(AUDIT_METADATA_ALLOWED_KEYS).not.toContain("password");
      expect(AUDIT_METADATA_ALLOWED_KEYS).not.toContain("token");
    });

    it("rejects invalid metadata on create and insertMany without exposing supplied values", async () => {
      const suppliedSecret = "super-secret-password-value";

      let caughtError;
      try {
        await AuditLog.create(
          createAuditPayload({
            metadata: { password: suppliedSecret },
          }),
        );
      } catch (error) {
        caughtError = error;
      }

      expect(caughtError).toHaveProperty("name", "ValidationError");
      expect(caughtError.message).not.toContain(suppliedSecret);
      expect(caughtError.message).toContain("metadata");

      await expect(
        AuditLog.insertMany([
          createAuditPayload({
            metadata: { refreshToken: "raw-refresh-token" },
          }),
        ]),
      ).rejects.toHaveProperty("name", "ValidationError");
      expect(await AuditLog.countDocuments()).toBe(0);
    });

    it("rejects updates and deletes while preserving stored records", async () => {
      const log = await AuditLog.create(createAuditPayload());
      const logId = log._id;
      const mutationAssertion = {
        name: "AuditLogAppendOnlyError",
        code: "AUDIT_LOG_APPEND_ONLY",
      };

      await expect(
        AuditLog.updateOne({ _id: logId }, { $set: { action: "tampered" } }),
      ).rejects.toMatchObject(mutationAssertion);
      await expect(
        AuditLog.updateMany({ _id: logId }, { $set: { action: "tampered" } }),
      ).rejects.toMatchObject(mutationAssertion);
      await expect(
        AuditLog.findOneAndUpdate(
          { _id: logId },
          { $set: { action: "tampered" } },
        ),
      ).rejects.toMatchObject(mutationAssertion);
      await expect(
        AuditLog.replaceOne({ _id: logId }, createAuditPayload()),
      ).rejects.toMatchObject(mutationAssertion);
      await expect(AuditLog.deleteOne({ _id: logId })).rejects.toMatchObject(
        mutationAssertion,
      );
      await expect(AuditLog.deleteMany({ _id: logId })).rejects.toMatchObject(
        mutationAssertion,
      );
      await expect(
        AuditLog.findOneAndDelete({ _id: logId }),
      ).rejects.toMatchObject(mutationAssertion);
      await expect(
        AuditLog.bulkWrite([
          {
            updateOne: {
              filter: { _id: logId },
              update: { $set: { action: "tampered" } },
            },
          },
        ]),
      ).rejects.toMatchObject(mutationAssertion);
      await expect(
        AuditLog.bulkWrite([
          {
            deleteOne: {
              filter: { _id: logId },
            },
          },
        ]),
      ).rejects.toMatchObject(mutationAssertion);

      log.action = "tampered";
      await expect(log.save()).rejects.toMatchObject(mutationAssertion);

      const reloadedForUpdate = await AuditLog.findById(logId);
      await expect(
        reloadedForUpdate.updateOne({ $set: { action: "tampered" } }),
      ).rejects.toMatchObject(mutationAssertion);

      const reloadedForDelete = await AuditLog.findById(logId);
      await expect(reloadedForDelete.deleteOne()).rejects.toMatchObject(
        mutationAssertion,
      );

      const stored = await AuditLog.findById(logId);
      expect(stored).not.toBeNull();
      expect(stored.action).toBe("seller_application.approved");
      expect(stored.metadata).toEqual(log.metadata);
      expect(await AuditLog.countDocuments()).toBe(1);

      await expect(
        AuditLog.bulkWrite([
          {
            insertOne: {
              document: createAuditPayload({
                action: "user.status_changed",
                actorType: AUDIT_ACTOR_TYPES.SYSTEM,
              }),
            },
          },
        ]),
      ).rejects.toMatchObject(mutationAssertion);
      expect(await AuditLog.countDocuments()).toBe(1);
    });

    it("allows append-style inserts and exposes no TTL index", async () => {
      await AuditLog.insertMany([
        createAuditPayload({ action: "user.disabled" }),
        createAuditPayload({ action: "user.enabled" }),
      ]);

      expect(await AuditLog.countDocuments()).toBe(2);

      const indexes = await AuditLog.collection.indexes();
      const actorIndex = indexes.find(
        (index) => index.name === "audit_logs_actor_time",
      );
      const targetIndex = indexes.find(
        (index) => index.name === "audit_logs_target_time",
      );
      const actionIndex = indexes.find(
        (index) => index.name === "audit_logs_action_time",
      );

      expect(actorIndex).toMatchObject({
        key: { actorType: 1, actorId: 1, createdAt: -1 },
      });
      expect(targetIndex).toMatchObject({
        key: { targetType: 1, targetId: 1, createdAt: -1 },
      });
      expect(actionIndex).toMatchObject({
        key: { action: 1, createdAt: -1 },
      });
      expect(indexes.some((index) => "expireAfterSeconds" in index)).toBe(
        false,
      );
    });

    it("raises the dedicated append-only error type", () => {
      const error = new AuditLogAppendOnlyError();

      expect(error).toBeInstanceOf(Error);
      expect(error.code).toBe("AUDIT_LOG_APPEND_ONLY");
    });
  });
});
