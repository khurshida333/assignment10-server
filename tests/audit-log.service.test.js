// server/tests/audit-log.service.test.js
import mongoose from "mongoose";
import {
  describe,
  expect,
  it,
  beforeAll,
  afterEach,
  afterAll,
  vi,
} from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import { runInTransaction } from "../src/config/transactions.js";
import {
  AUDIT_ACTOR_TYPES,
  AuditLog,
  AuditLogAppendOnlyError,
} from "../src/models/audit-log.model.js";
import { recordAuditLog } from "../src/services/audit-log.service.js";

function newObjectId() {
  return new mongoose.Types.ObjectId();
}

describe("Audit Log Service", () => {
  let replSet;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      binary: { version: "7.0.14" },
    });
    await connectDatabase({
      NODE_ENV: "test",
      MONGODB_URI: replSet.getUri(),
      MONGODB_DB_NAME: "greenbasket_audit_service_test",
    });
    await AuditLog.init();
  });

  afterEach(async () => {
    await AuditLog.collection.deleteMany({});
  });

  afterAll(async () => {
    await disconnectDatabase();
    await replSet.stop();
  });

  it("defaults actorType to user and persists a trimmed append-only record", async () => {
    const actorId = newObjectId();
    const targetId = newObjectId();

    const record = await recordAuditLog({
      actorId,
      action: "  store.status_changed  ",
      targetType: "  store  ",
      targetId,
      metadata: {
        previousStatus: "pending",
        newStatus: "active",
        changedFields: ["status"],
      },
      requestId: "req_123",
      ipAddress: "203.0.113.10",
    });

    expect(record.actorType).toBe(AUDIT_ACTOR_TYPES.USER);
    expect(record.actorId.toString()).toBe(actorId.toString());
    expect(record.action).toBe("store.status_changed");
    expect(record.targetType).toBe("store");
    expect(record.targetId.toString()).toBe(targetId.toString());
    expect(record.metadata).toEqual({
      previousStatus: "pending",
      newStatus: "active",
      changedFields: ["status"],
    });

    record.action = "tampered";
    await expect(record.save()).rejects.toBeInstanceOf(AuditLogAppendOnlyError);
  });

  it("supports system actorType with null or omitted actorId", async () => {
    const targetId = newObjectId();

    const omittedActor = await recordAuditLog({
      actorType: AUDIT_ACTOR_TYPES.SYSTEM,
      action: "onboarding.activated",
      targetType: "sellerApplication",
      targetId,
    });
    expect(omittedActor.actorType).toBe("system");
    expect(omittedActor.actorId).toBeNull();

    const nullActor = await recordAuditLog({
      actorType: AUDIT_ACTOR_TYPES.SYSTEM,
      actorId: null,
      action: "onboarding.expired",
      targetType: "sellerApplication",
      targetId,
    });
    expect(nullActor.actorType).toBe("system");
    expect(nullActor.actorId).toBeNull();
  });

  it("rejects invalid actorType, actorId, targetId, action, and targetType", async () => {
    const validId = newObjectId();

    await expect(
      recordAuditLog({
        actorType: "admin",
        actorId: validId,
        action: "test.action",
        targetType: "store",
        targetId: validId,
      }),
    ).rejects.toThrow(TypeError);

    await expect(
      recordAuditLog({
        actorType: "user",
        actorId: null,
        action: "test.action",
        targetType: "store",
        targetId: validId,
      }),
    ).rejects.toThrow(TypeError);

    await expect(
      recordAuditLog({
        actorType: "user",
        actorId: "not-an-object-id",
        action: "test.action",
        targetType: "store",
        targetId: validId,
      }),
    ).rejects.toThrow(TypeError);

    await expect(
      recordAuditLog({
        actorType: "system",
        actorId: validId,
        action: "test.action",
        targetType: "store",
        targetId: validId,
      }),
    ).rejects.toThrow(TypeError);

    await expect(
      recordAuditLog({
        actorId: validId,
        action: "   ",
        targetType: "store",
        targetId: validId,
      }),
    ).rejects.toThrow(TypeError);

    await expect(
      recordAuditLog({
        actorId: validId,
        action: "test.action",
        targetType: "\t\n",
        targetId: validId,
      }),
    ).rejects.toThrow(TypeError);

    await expect(
      recordAuditLog({
        actorId: validId,
        action: "test.action",
        targetType: "store",
        targetId: "invalid-id",
      }),
    ).rejects.toThrow(TypeError);
  });

  it("preserves the existing metadata allowlist without echoing secret values", async () => {
    const validId = newObjectId();
    const secretValue = "ultra-secret-password-value";

    await expect(
      recordAuditLog({
        actorId: validId,
        action: "catalog.updated",
        targetType: "product",
        targetId: validId,
        metadata: { productId: validId.toString() },
      }),
    ).rejects.toHaveProperty("name", "ValidationError");

    let caughtError;
    try {
      await recordAuditLog({
        actorId: validId,
        action: "auth.failed",
        targetType: "user",
        targetId: validId,
        metadata: { password: secretValue },
      });
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toHaveProperty("name", "ValidationError");
    expect(caughtError.message).not.toContain(secretValue);
    expect(await AuditLog.countDocuments()).toBe(0);
  });

  it("commits and rolls back with MongoDB transactions and propagates persistence failures", async () => {
    const actorId = newObjectId();
    const targetId = newObjectId();

    await runInTransaction(async (session) => {
      await recordAuditLog({
        actorId,
        action: "store.created",
        targetType: "store",
        targetId,
        session,
      });
    });
    expect(await AuditLog.countDocuments()).toBe(1);

    await expect(
      runInTransaction(async (session) => {
        await recordAuditLog({
          actorId,
          action: "store.deactivated",
          targetType: "store",
          targetId,
          session,
        });
        throw new Error("Simulated business failure");
      }),
    ).rejects.toThrow("Simulated business failure");
    expect(await AuditLog.countDocuments()).toBe(1);
  });

  it("supports injected auditModel, passes session to save, and does not swallow save errors", async () => {
    const actorId = newObjectId();
    const targetId = newObjectId();
    const fakeSession = { id: "fake-session" };
    const saveMock = vi.fn().mockResolvedValue(undefined);
    let constructedPayload = null;

    class FakeAuditModel {
      constructor(payload) {
        constructedPayload = payload;
        this.payload = payload;
      }

      save(options) {
        return saveMock(options);
      }
    }

    const result = await recordAuditLog(
      {
        actorId,
        action: "  store.updated  ",
        targetType: "  store  ",
        targetId,
        session: fakeSession,
      },
      { auditModel: FakeAuditModel },
    );

    expect(constructedPayload).toMatchObject({
      actorType: "user",
      actorId,
      action: "store.updated",
      targetType: "store",
      targetId,
      metadata: {},
    });
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(saveMock).toHaveBeenCalledWith({ session: fakeSession });
    expect(result).toBeInstanceOf(FakeAuditModel);

    const persistenceError = new Error("DB write failed");
    saveMock.mockRejectedValueOnce(persistenceError);

    await expect(
      recordAuditLog(
        {
          actorType: "system",
          action: "job.failed",
          targetType: "jobRecord",
          targetId,
        },
        { auditModel: FakeAuditModel },
      ),
    ).rejects.toBe(persistenceError);
  });
});
