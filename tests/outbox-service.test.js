// server/tests/outbox-service.test.js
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
import { OutboxEvent } from "../src/models/outbox-event.model.js";
import {
  OutboxDeduplicationConflictError,
  OutboxTransactionRequiredError,
  createOutboxService,
} from "../src/services/outbox.service.js";

const TEST_DATABASE_NAME = "gb_stage4_outbox_svc_test";
const MEMORY_SERVER_BINARY_VERSION = "7.0.14";
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

const businessSchema = new mongoose.Schema(
  { label: { type: String, required: true } },
  { collection: "stage4OutboxBusinessRows", strict: "throw" },
);
const BusinessRow =
  mongoose.models.Stage4OutboxBusinessRow ??
  mongoose.model("Stage4OutboxBusinessRow", businessSchema);

function baseInput(overrides = {}) {
  return {
    eventType: "email.send",
    aggregateType: "order",
    aggregateId: new mongoose.Types.ObjectId(),
    payload: {
      to: "customer@example.com",
      subject: "Order received",
      text: "We received your order.",
    },
    ...overrides,
  };
}

let replSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({
    binary: { version: MEMORY_SERVER_BINARY_VERSION },
    replSet: { count: 1, storageEngine: "wiredTiger" },
  });

  const config = loadEnv({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    MONGODB_URI: replSet.getUri(),
    MONGODB_DB_NAME: TEST_DATABASE_NAME,
    MONGODB_SERVER_SELECTION_TIMEOUT_MS: "5000",
    MONGODB_MAX_POOL_SIZE: "5",
    MONGODB_MIN_POOL_SIZE: "1",
  });

  await connectDatabase(config, { logger });
  await Promise.all([OutboxEvent.init(), BusinessRow.init()]);
});

afterEach(async () => {
  await Promise.all([
    OutboxEvent.collection.deleteMany({}),
    BusinessRow.collection.deleteMany({}),
  ]);
});

afterAll(async () => {
  await disconnectDatabase({ logger });
  if (replSet) {
    await replSet.stop();
  }
});

describe("outbox.service", () => {
  it("requires an active transaction session by default", async () => {
    const service = createOutboxService();

    await expect(
      service.enqueueOutboxEvent(baseInput()),
    ).rejects.toBeInstanceOf(OutboxTransactionRequiredError);

    const session = await mongoose.startSession();
    try {
      await expect(
        service.enqueueOutboxEvent(baseInput(), { session }),
      ).rejects.toBeInstanceOf(OutboxTransactionRequiredError);
    } finally {
      await session.endSession();
    }

    expect(await OutboxEvent.countDocuments({})).toBe(0);
  });

  it("supports explicit standalone inserts only when requireTransaction is false", async () => {
    const nowDate = new Date("2026-05-01T10:00:00.000Z");
    const service = createOutboxService({ now: () => nowDate });

    const created = await service.enqueueOutboxEvent(baseInput(), {
      requireTransaction: false,
    });

    expect(created.status).toBe("pending");
    expect(created.attempts).toBe(0);
    expect(created.maxAttempts).toBe(8);
    expect(new Date(created.nextAttemptAt).getTime()).toBe(nowDate.getTime());
  });

  it("commits business writes and outbox events atomically and hides uncommitted rows", async () => {
    const service = createOutboxService();

    await runInTransaction(async (session) => {
      const [row] = await BusinessRow.create([{ label: "checkout-1" }], {
        session,
      });
      const event = await service.enqueueOutboxEvent(
        baseInput({
          aggregateId: row._id,
          deduplicationKey: `order.created:${String(row._id)}`,
        }),
        { session },
      );

      expect(event.aggregateId).toBeDefined();
      expect(await OutboxEvent.countDocuments({})).toBe(0);
      expect(await OutboxEvent.countDocuments({}).session(session)).toBe(1);
    });

    expect(await BusinessRow.countDocuments({})).toBe(1);
    expect(await OutboxEvent.countDocuments({})).toBe(1);
  });

  it("rolls back both business and outbox writes when the transaction throws", async () => {
    const service = createOutboxService();

    await expect(
      runInTransaction(async (session) => {
        await BusinessRow.create([{ label: "should-rollback" }], { session });
        await service.enqueueOutboxEvent(baseInput(), { session });
        throw new Error("business rule failed");
      }),
    ).rejects.toThrow("business rule failed");

    expect(await BusinessRow.countDocuments({})).toBe(0);
    expect(await OutboxEvent.countDocuments({})).toBe(0);
  });

  it("propagates 11000 inside a transaction and aborts the whole transaction without partial writes", async () => {
    const service = createOutboxService();

    await service.enqueueOutboxEvent(
      baseInput({ deduplicationKey: "shared-outbox-key" }),
      { requireTransaction: false },
    );

    await expect(
      runInTransaction(async (session) => {
        await BusinessRow.create([{ label: "must-not-survive" }], { session });
        await service.enqueueOutboxEvent(
          baseInput({ deduplicationKey: "shared-outbox-key" }),
          { session },
        );

        // This line must be unreachable because duplicate-key inside a
        // transaction never returns a "deduplicated" success.
        await BusinessRow.create([{ label: "after-duplicate" }], { session });
      }),
    ).rejects.toMatchObject({ code: 11000 });

    expect(await BusinessRow.countDocuments({})).toBe(0);
    expect(await OutboxEvent.countDocuments({})).toBe(1);
  });

  it("handles deduplicationKey outside transactions idempotently and rejects key conflicts", async () => {
    const service = createOutboxService();
    const aggregateId = new mongoose.Types.ObjectId();
    const input = baseInput({
      aggregateId,
      deduplicationKey: "standalone-key-1",
    });

    const first = await service.enqueueOutboxEvent(input, {
      requireTransaction: false,
    });
    const second = await service.enqueueOutboxEvent(
      { ...input, payload: { ...input.payload, text: "different body" } },
      { requireTransaction: false },
    );

    expect(String(second._id)).toBe(String(first._id));
    expect(await OutboxEvent.countDocuments({})).toBe(1);
    expect(second.payload.text).toBe(first.payload.text);

    await expect(
      service.enqueueOutboxEvent(
        baseInput({ deduplicationKey: "standalone-key-1" }),
        { requireTransaction: false },
      ),
    ).rejects.toBeInstanceOf(OutboxDeduplicationConflictError);

    await expect(
      service.enqueueOutboxEvent(
        { ...input, eventType: "order.updated" },
        { requireTransaction: false },
      ),
    ).rejects.toBeInstanceOf(OutboxDeduplicationConflictError);

    const found =
      await service.findOutboxByDeduplicationKey("standalone-key-1");
    expect(String(found._id)).toBe(String(first._id));
    expect(await service.findOutboxByDeduplicationKey(null)).toBeNull();
  });

  it("rejects invalid inputs before touching MongoDB", async () => {
    const service = createOutboxService();

    await expect(
      service.enqueueOutboxEvent(
        baseInput({ payload: { token: "secret-token" } }),
        { requireTransaction: false },
      ),
    ).rejects.toThrow(TypeError);

    await expect(
      service.enqueueOutboxEvent(baseInput({ eventType: "INVALID TYPE" }), {
        requireTransaction: false,
      }),
    ).rejects.toThrow(TypeError);

    await expect(
      service.enqueueOutboxEvent(
        baseInput({ aggregateId: "not-an-object-id" }),
        { requireTransaction: false },
      ),
    ).rejects.toThrow(TypeError);

    await expect(
      service.enqueueOutboxEvent(baseInput({ maxAttempts: 0 }), {
        requireTransaction: false,
      }),
    ).rejects.toThrow(TypeError);

    expect(await OutboxEvent.countDocuments({})).toBe(0);
  });
});
