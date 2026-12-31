// server/tests/job-service.test.js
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
import { JobRecord } from "../src/models/job-record.model.js";
import {
  JobDeduplicationConflictError,
  JobTransactionRequiredError,
  createJobService,
} from "../src/services/job.service.js";

const TEST_DATABASE_NAME = "gb_stage4_job_svc_test";
const MEMORY_SERVER_BINARY_VERSION = "7.0.14";
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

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
  await JobRecord.init();
});

afterEach(async () => {
  await JobRecord.collection.deleteMany({});
});

afterAll(async () => {
  await disconnectDatabase({ logger });
  if (replSet) {
    await replSet.stop();
  }
});

describe("job.service scheduleJob", () => {
  it("schedules standalone jobs atomically with due time and nullable referenceId", async () => {
    const nowDate = new Date("2026-05-02T12:00:00.000Z");
    const future = new Date("2026-05-02T12:05:00.000Z");
    const service = createJobService({ now: () => nowDate });

    const globalSweep = await service.scheduleJob({
      jobType: "reservation.sweep",
      payload: { batchSize: 25 },
    });
    expect(globalSweep.created).toBe(true);
    expect(globalSweep.job.referenceId).toBeNull();
    expect(globalSweep.job.status).toBe("pending");
    expect(globalSweep.job.attempts).toBe(0);
    expect(globalSweep.job.maxAttempts).toBe(8);
    expect(new Date(globalSweep.job.scheduledAt).getTime()).toBe(
      nowDate.getTime(),
    );
    expect("nextAttemptAt" in globalSweep.job).toBe(false);

    const referenceId = new mongoose.Types.ObjectId();
    const scheduled = await service.scheduleJob({
      jobType: "reservation.expire",
      referenceId,
      scheduledAt: future,
      payload: { checkoutId: String(referenceId) },
    });
    expect(new Date(scheduled.job.scheduledAt).getTime()).toBe(
      future.getTime(),
    );

    // Non-unique (jobType, referenceId): multiple distinct jobs for one reference.
    await service.scheduleJob({
      jobType: "reservation.expire",
      referenceId,
      scheduledAt: future,
    });
    expect(
      await JobRecord.countDocuments({ jobType: "reservation.expire" }),
    ).toBe(2);
  });

  it("returns existing job for matching deduplicationKey and rejects mismatched reuse", async () => {
    const service = createJobService();
    const referenceId = new mongoose.Types.ObjectId();

    const first = await service.scheduleJob({
      jobType: "payment.reconcile",
      referenceId,
      deduplicationKey: "reconcile:2026-05-02",
      payload: { window: "10m" },
    });
    const duplicate = await service.scheduleJob({
      jobType: "payment.reconcile",
      referenceId,
      deduplicationKey: "reconcile:2026-05-02",
      payload: { window: "20m" },
    });

    expect(first.created).toBe(true);
    expect(duplicate.created).toBe(false);
    expect(String(duplicate.job._id)).toBe(String(first.job._id));
    expect(duplicate.job.payload).toEqual({ window: "10m" });
    expect(await JobRecord.countDocuments({})).toBe(1);

    await expect(
      service.scheduleJob({
        jobType: "payment.reconcile",
        referenceId: new mongoose.Types.ObjectId(),
        deduplicationKey: "reconcile:2026-05-02",
      }),
    ).rejects.toBeInstanceOf(JobDeduplicationConflictError);

    await expect(
      service.scheduleJob({
        jobType: "other.job",
        referenceId,
        deduplicationKey: "reconcile:2026-05-02",
      }),
    ).rejects.toBeInstanceOf(JobDeduplicationConflictError);

    const found = await service.findJobByDeduplicationKey(
      "reconcile:2026-05-02",
    );
    expect(String(found._id)).toBe(String(first.job._id));
  });

  it("handles concurrent standalone scheduling with the same key without duplicates", async () => {
    const service = createJobService();

    const results = await Promise.all(
      Array.from({ length: 12 }, () =>
        service.scheduleJob({
          jobType: "newsletter.batch",
          deduplicationKey: "newsletter:2026-05-02",
          payload: { issue: 42 },
        }),
      ),
    );

    expect(results.filter((result) => result.created)).toHaveLength(1);
    const ids = new Set(results.map((result) => String(result.job._id)));
    expect(ids.size).toBe(1);
    expect(await JobRecord.countDocuments({})).toBe(1);
  });

  it("participates in an active transaction session and rolls back with business work", async () => {
    const service = createJobService();
    const session = await mongoose.startSession();

    try {
      // Non-transactional session must be rejected rather than used unsafely.
      await expect(
        service.scheduleJob({ jobType: "reservation.expire" }, { session }),
      ).rejects.toBeInstanceOf(JobTransactionRequiredError);
    } finally {
      await session.endSession();
    }

    await runInTransaction(async (txSession) => {
      await JobRecord.create(
        [
          {
            jobType: "report.run",
            status: "pending",
            attempts: 0,
            maxAttempts: 8,
          },
        ],
        { session: txSession },
      );
      await service.scheduleJob(
        { jobType: "report.run" },
        { session: txSession },
      );
    });
    expect(await JobRecord.countDocuments({})).toBe(2);

    await expect(
      runInTransaction(async (txSession) => {
        await service.scheduleJob(
          { jobType: "order.cleanup", deduplicationKey: "dup-tx-job" },
          { session: txSession },
        );
        // Enqueue duplicate inside same tx -> 11000 must abort whole tx.
        await service.scheduleJob(
          { jobType: "order.cleanup", deduplicationKey: "dup-tx-job" },
          { session: txSession },
        );
      }),
    ).rejects.toMatchObject({ code: 11000 });

    expect(await JobRecord.countDocuments({ jobType: "order.cleanup" })).toBe(
      0,
    );
  });

  it("rejects invalid jobType, referenceId, payload, and maxAttempts before insert", async () => {
    const service = createJobService();

    await expect(
      service.scheduleJob({ jobType: "Bad Job Type" }),
    ).rejects.toThrow(TypeError);
    await expect(
      service.scheduleJob({ jobType: "ok.job", referenceId: "bad-id" }),
    ).rejects.toThrow(TypeError);
    await expect(
      service.scheduleJob({
        jobType: "ok.job",
        payload: { secret: "nope" },
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      service.scheduleJob({ jobType: "ok.job", maxAttempts: 0 }),
    ).rejects.toThrow(TypeError);

    expect(await JobRecord.countDocuments({})).toBe(0);
  });
});
