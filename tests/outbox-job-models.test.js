// server/tests/outbox-job-models.test.js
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
  JobRecord,
  JobRecord as JobRecordNamed,
  JOB_RECORD_COLLECTION_NAME,
  JOB_RECORD_STATUSES,
} from "../src/models/job-record.model.js";
import {
  OUTBOX_EVENT_COLLECTION_NAME,
  OUTBOX_EVENT_STATUSES,
  OutboxEvent,
} from "../src/models/outbox-event.model.js";

const TEST_DATABASE_NAME = "gb_stage4_models_test";
const MEMORY_SERVER_BINARY_VERSION = "7.0.14";

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function validOutbox(overrides = {}) {
  return {
    eventType: "email.send",
    aggregateType: "checkout",
    aggregateId: new mongoose.Types.ObjectId(),
    payload: { to: "buyer@example.com", subject: "Hi", text: "Hello" },
    ...overrides,
  };
}

async function expectFailure(operation) {
  let error = null;
  try {
    await operation();
  } catch (caught) {
    error = caught;
  }
  expect(error).not.toBeNull();
  return error;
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
  await Promise.all([OutboxEvent.init(), JobRecord.init()]);
});

afterEach(async () => {
  await Promise.all([
    OutboxEvent.collection.deleteMany({}),
    JobRecord.collection.deleteMany({}),
  ]);
});

afterAll(async () => {
  await disconnectDatabase({ logger });
  if (replSet) {
    await replSet.stop();
  }
});

describe("OutboxEvent and JobRecord models", () => {
  it("uses the approved existing collection names and exported constants", () => {
    expect(OUTBOX_EVENT_COLLECTION_NAME).toBe("outboxEvents");
    expect(JOB_RECORD_COLLECTION_NAME).toBe("jobRecords");
    expect(OutboxEvent.collection.name).toBe("outboxEvents");
    expect(JobRecord.collection.name).toBe("jobRecords");
    expect(JobRecordNamed).toBe(JobRecord);
    expect(OUTBOX_EVENT_STATUSES).toEqual([
      "pending",
      "processing",
      "published",
      "failed",
    ]);
    expect(JOB_RECORD_STATUSES).toEqual([
      "pending",
      "processing",
      "completed",
      "failed",
    ]);
  });

  it("applies documented defaults and omits deduplicationKey when unset", async () => {
    const event = await OutboxEvent.create(validOutbox());
    const job = await JobRecord.create({ jobType: "reservation.expire" });

    expect(event.status).toBe("pending");
    expect(event.attempts).toBe(0);
    expect(event.maxAttempts).toBe(8);
    expect(event.nextAttemptAt).toBeInstanceOf(Date);
    expect(event.publishedAt).toBeNull();
    expect(event.failedAt).toBeNull();
    expect(event.lastError).toBeNull();
    expect(event.lastErrorCode).toBeNull();
    expect(event.lockedBy).toBeNull();
    expect(event.lockedAt).toBeNull();
    expect(event.leaseExpiresAt).toBeNull();
    expect(event.leaseToken).toBeNull();
    expect(event.deduplicationKey).toBeUndefined();
    expect(event.createdAt).toBeInstanceOf(Date);
    expect(event.updatedAt).toBeInstanceOf(Date);

    const rawEvent = await mongoose.connection.db
      .collection("outboxEvents")
      .findOne({ _id: event._id });
    expect("deduplicationKey" in rawEvent).toBe(false);

    expect(job.status).toBe("pending");
    expect(job.referenceId).toBeNull();
    expect(job.scheduledAt).toBeInstanceOf(Date);
    expect(job.completedAt).toBeNull();
    expect(job.maxAttempts).toBe(8);
    expect(job.payload).toEqual({});
  });

  it("creates all approved named indexes and no TTL indexes", async () => {
    const outboxIndexes = await OutboxEvent.listIndexes();
    const jobIndexes = await JobRecord.listIndexes();

    const byName = (indexes, name) =>
      indexes.find((index) => index.name === name);

    const outboxDue = byName(
      outboxIndexes,
      "outbox_events_status_next_attempt",
    );
    expect(outboxDue?.key).toEqual({ status: 1, nextAttemptAt: 1 });
    expect(byName(outboxIndexes, "outbox_events_aggregate")?.key).toEqual({
      aggregateType: 1,
      aggregateId: 1,
    });
    expect(
      byName(outboxIndexes, "outbox_events_status_lease_expiry")?.key,
    ).toEqual({ status: 1, leaseExpiresAt: 1 });

    const outboxDedup = byName(
      outboxIndexes,
      "outbox_events_deduplication_key_unique",
    );
    expect(outboxDedup?.key).toEqual({ deduplicationKey: 1 });
    expect(outboxDedup?.unique).toBe(true);
    expect(outboxDedup?.sparse).toBe(true);

    expect(byName(jobIndexes, "job_records_status_scheduled")?.key).toEqual({
      status: 1,
      scheduledAt: 1,
    });
    const jobRef = byName(jobIndexes, "job_records_type_reference");
    expect(jobRef?.key).toEqual({ jobType: 1, referenceId: 1 });
    expect(jobRef?.unique).toBeUndefined();
    expect(byName(jobIndexes, "job_records_status_lease_expiry")?.key).toEqual({
      status: 1,
      leaseExpiresAt: 1,
    });
    expect(
      byName(jobIndexes, "job_records_deduplication_key_unique")?.sparse,
    ).toBe(true);
    expect(
      byName(jobIndexes, "job_records_deduplication_key_unique")?.unique,
    ).toBe(true);

    for (const index of [...outboxIndexes, ...jobIndexes]) {
      expect(index.expireAfterSeconds).toBeUndefined();
    }
  });

  it("enforces unique sparse deduplicationKey and normalizes values", async () => {
    await OutboxEvent.create(validOutbox({ deduplicationKey: "  key-a  " }));
    const stored = await OutboxEvent.findOne({
      deduplicationKey: "key-a",
    }).lean();
    expect(stored.deduplicationKey).toBe("key-a");

    const duplicate = await expectFailure(() =>
      OutboxEvent.create(validOutbox({ deduplicationKey: "key-a" })),
    );
    expect(duplicate.code).toBe(11000);

    // Multiple documents with null/omitted keys are allowed by sparse index.
    await OutboxEvent.create(validOutbox({ deduplicationKey: null }));
    await OutboxEvent.create(validOutbox());
    await expectFailure(() =>
      OutboxEvent.create(validOutbox({ deduplicationKey: "   " })),
    );

    await JobRecord.create({
      jobType: "report.run",
      deduplicationKey: "job-1",
    });
    const jobDuplicate = await expectFailure(() =>
      JobRecord.create({ jobType: "report.run", deduplicationKey: "job-1" }),
    );
    expect(jobDuplicate.code).toBe(11000);
    await JobRecord.create({ jobType: "report.run", deduplicationKey: null });
    await JobRecord.create({ jobType: "report.run" });
  });

  it("rejects unknown fields, invalid types, bad status enums, and unsafe payloads", async () => {
    await expectFailure(() =>
      OutboxEvent.create(validOutbox({ eventType: "Email.Send" })),
    );
    await expectFailure(() =>
      OutboxEvent.create(validOutbox({ status: "dead_letter" })),
    );
    await expectFailure(() =>
      JobRecord.create({ jobType: "report.run", status: "retrying" }),
    );
    await expectFailure(() =>
      OutboxEvent.create(validOutbox({ maxAttempts: 0 })),
    );
    await expectFailure(() =>
      OutboxEvent.create(validOutbox({ maxAttempts: 101 })),
    );
    await expectFailure(() =>
      OutboxEvent.create(validOutbox({ attempts: 1.5 })),
    );
    await expectFailure(() =>
      OutboxEvent.create(validOutbox({ unknownField: "nope" })),
    );
    await expectFailure(() =>
      OutboxEvent.create(validOutbox({ payload: { password: "secret" } })),
    );
    await expectFailure(() =>
      JobRecord.create({ jobType: "report.run", payload: { $where: "x" } }),
    );
  });

  it("enforces lease/status cross-field invariants on document validation", async () => {
    const now = new Date();
    const leaseFields = {
      lockedBy: "worker_test_1",
      lockedAt: now,
      leaseExpiresAt: new Date(now.getTime() + 60_000),
      leaseToken: "00000000-0000-4000-8000-000000000001",
    };

    await expectFailure(() =>
      OutboxEvent.create(validOutbox({ status: "processing" })),
    );
    await expectFailure(() =>
      OutboxEvent.create(validOutbox({ status: "pending", ...leaseFields })),
    );
    await OutboxEvent.create(
      validOutbox({ status: "processing", ...leaseFields }),
    );

    await expectFailure(() =>
      OutboxEvent.create(validOutbox({ status: "published" })),
    );
    await OutboxEvent.create(
      validOutbox({ status: "published", publishedAt: now }),
    );
    await expectFailure(() =>
      OutboxEvent.create(validOutbox({ status: "failed" })),
    );
    await OutboxEvent.create(validOutbox({ status: "failed", failedAt: now }));

    await expectFailure(() =>
      JobRecord.create({ jobType: "report.run", status: "processing" }),
    );
    await JobRecord.create({
      jobType: "report.run",
      status: "completed",
      completedAt: now,
    });
  });
});
