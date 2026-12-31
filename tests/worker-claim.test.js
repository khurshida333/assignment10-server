// server/tests/worker-claim.test.js
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose from "mongoose";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createHandlerTimeoutError,
  PermanentHandlerError,
} from "../src/background/background-policy.js";
import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import { loadEnv } from "../src/config/env.js";
import { JobRecord } from "../src/models/job-record.model.js";
import { OutboxEvent } from "../src/models/outbox-event.model.js";
import { createJobService } from "../src/services/job.service.js";
import { createOutboxService } from "../src/services/outbox.service.js";

const TEST_DATABASE_NAME = "gb_stage4_claim_test";
const MEMORY_SERVER_BINARY_VERSION = "7.0.14";
const LEASE_MS = 60_000;
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

let replSet;
let clock;
let randomControl;
let outbox;
let jobs;

function enqueueInput(overrides = {}) {
  return {
    eventType: "email.send",
    aggregateType: "order",
    aggregateId: new mongoose.Types.ObjectId(),
    payload: {
      to: "buyer@example.com",
      subject: "Subject",
      text: "Body",
    },
    ...overrides,
  };
}

async function seedOutbox(count, overrides = {}) {
  const docs = [];
  for (let index = 0; index < count; index += 1) {
    docs.push(
      await outbox.enqueueOutboxEvent(enqueueInput(overrides), {
        requireTransaction: false,
      }),
    );
  }
  return docs;
}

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

beforeEach(() => {
  clock = { now: new Date("2026-06-01T00:00:00.000Z") };
  randomControl = { sample: 0.5 };
  outbox = createOutboxService({
    now: () => clock.now,
    random: () => randomControl.sample,
  });
  jobs = createJobService({
    now: () => clock.now,
    random: () => randomControl.sample,
  });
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

describe("atomic claiming and multi-worker exclusivity", () => {
  it("claims each due outbox event and job at most once across concurrent workers", async () => {
    await seedOutbox(40);
    for (let index = 0; index < 40; index += 1) {
      await jobs.scheduleJob({ jobType: "invoice.generate" });
    }

    const seenOutbox = [];
    const seenJobs = [];

    await Promise.all(
      Array.from({ length: 8 }, async (_, workerIndex) => {
        const workerId = `worker_concurrent_${workerIndex}`;

        for (;;) {
          const event = await outbox.claimNextOutboxEvent({
            workerId,
            leaseDurationMs: LEASE_MS,
          });
          if (!event) break;
          seenOutbox.push({ event, workerId });
        }

        for (;;) {
          const job = await jobs.claimNextJob({
            workerId,
            leaseDurationMs: LEASE_MS,
          });
          if (!job) break;
          seenJobs.push({ job, workerId });
        }
      }),
    );

    expect(seenOutbox).toHaveLength(40);
    expect(new Set(seenOutbox.map(({ event }) => String(event._id))).size).toBe(
      40,
    );
    for (const { event, workerId } of seenOutbox) {
      expect(event.status).toBe("processing");
      expect(event.attempts).toBe(1);
      expect(event.lockedBy).toBe(workerId);
      expect(event.leaseToken).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(new Date(event.leaseExpiresAt).getTime()).toBe(
        clock.now.getTime() + LEASE_MS,
      );
      expect(new Date(event.lockedAt).getTime()).toBe(clock.now.getTime());
    }

    expect(seenJobs).toHaveLength(40);
    expect(new Set(seenJobs.map(({ job }) => String(job._id))).size).toBe(40);
    for (const { job, workerId } of seenJobs) {
      expect(job.status).toBe("processing");
      expect(job.attempts).toBe(1);
      expect(job.lockedBy).toBe(workerId);
    }
  });

  it("does not claim future-due records until their due time arrives", async () => {
    const future = new Date(clock.now.getTime() + 60_000);
    await outbox.enqueueOutboxEvent(enqueueInput({ nextAttemptAt: future }), {
      requireTransaction: false,
    });
    await jobs.scheduleJob({ jobType: "report.daily", scheduledAt: future });

    expect(
      await outbox.claimNextOutboxEvent({
        workerId: "w1",
        leaseDurationMs: LEASE_MS,
      }),
    ).toBeNull();
    expect(
      await jobs.claimNextJob({ workerId: "w1", leaseDurationMs: LEASE_MS }),
    ).toBeNull();

    clock.now = new Date(future.getTime());
    expect(
      await outbox.claimNextOutboxEvent({
        workerId: "w1",
        leaseDurationMs: LEASE_MS,
      }),
    ).not.toBeNull();
    expect(
      await jobs.claimNextJob({ workerId: "w1", leaseDurationMs: LEASE_MS }),
    ).not.toBeNull();
  });

  it("reclaims expired leases with attempt increment and fresh fencing tokens", async () => {
    const [seeded] = await seedOutbox(1);
    const first = await outbox.claimNextOutboxEvent({
      workerId: "worker_a",
      leaseDurationMs: LEASE_MS,
    });
    expect(String(first._id)).toBe(String(seeded._id));

    // Unexpired lease is not reclaimable by another worker.
    expect(
      await outbox.claimNextOutboxEvent({
        workerId: "worker_b",
        leaseDurationMs: LEASE_MS,
        preferExpiredLease: true,
      }),
    ).toBeNull();

    clock.now = new Date(clock.now.getTime() + LEASE_MS + 1);
    const second = await outbox.claimNextOutboxEvent({
      workerId: "worker_b",
      leaseDurationMs: LEASE_MS,
    });
    expect(String(second._id)).toBe(String(seeded._id));
    expect(second.attempts).toBe(2);
    expect(second.lockedBy).toBe("worker_b");
    expect(second.leaseToken).not.toBe(first.leaseToken);
  });
});

describe("lease fencing, heartbeats, and completion", () => {
  it("rejects heartbeats, completion, and failure with wrong token or expired lease", async () => {
    const [seeded] = await seedOutbox(1);
    const claim = await outbox.claimNextOutboxEvent({
      workerId: "worker_a",
      leaseDurationMs: LEASE_MS,
    });

    // Wrong token fails immediately even while lease is live.
    expect(
      await outbox.heartbeatOutboxLease({
        id: claim._id,
        leaseToken: "not-the-token",
        leaseDurationMs: LEASE_MS,
      }),
    ).toBeNull();
    expect(
      await outbox.completeOutboxEvent({
        id: claim._id,
        leaseToken: "not-the-token",
      }),
    ).toEqual({ applied: false, outcome: "not_applied", doc: null });

    // Correct token heartbeat extends leaseExpiresAt.
    clock.now = new Date(clock.now.getTime() + 10_000);
    const renewed = await outbox.heartbeatOutboxLease({
      id: claim._id,
      leaseToken: claim.leaseToken,
      leaseDurationMs: LEASE_MS,
    });
    expect(new Date(renewed.leaseExpiresAt).getTime()).toBe(
      clock.now.getTime() + LEASE_MS,
    );

    // Expire the lease without renewing it.
    clock.now = new Date(renewed.leaseExpiresAt.getTime());
    expect(
      await outbox.heartbeatOutboxLease({
        id: claim._id,
        leaseToken: claim.leaseToken,
        leaseDurationMs: LEASE_MS,
      }),
    ).toBeNull();
    expect(
      await outbox.completeOutboxEvent({
        id: claim._id,
        leaseToken: claim.leaseToken,
      }),
    ).toMatchObject({ applied: false });
    expect(
      await outbox.failOrRetryOutboxEvent({
        id: claim._id,
        leaseToken: claim.leaseToken,
        error: new Error("late failure"),
      }),
    ).toMatchObject({ applied: false, outcome: "not_applied" });

    // Another worker reclaims; old worker can never overwrite it.
    const reclaim = await outbox.claimNextOutboxEvent({
      workerId: "worker_b",
      leaseDurationMs: LEASE_MS,
    });
    expect(String(reclaim._id)).toBe(String(seeded._id));

    await outbox.completeOutboxEvent({
      id: claim._id,
      leaseToken: claim.leaseToken,
    });
    const midState = await OutboxEvent.findById(claim._id).lean();
    expect(midState.status).toBe("processing");
    expect(midState.leaseToken).toBe(reclaim.leaseToken);

    const completion = await outbox.completeOutboxEvent({
      id: reclaim._id,
      leaseToken: reclaim.leaseToken,
    });
    expect(completion.applied).toBe(true);
    expect(completion.outcome).toBe("published");
    expect(completion.doc.status).toBe("published");
    expect(new Date(completion.doc.publishedAt).getTime()).toBe(
      clock.now.getTime(),
    );
    expect(completion.doc.lockedBy).toBeNull();
    expect(completion.doc.lockedAt).toBeNull();
    expect(completion.doc.leaseExpiresAt).toBeNull();
    expect(completion.doc.leaseToken).toBeNull();

    // published is terminal and cannot be re-claimed.
    expect(
      await outbox.claimNextOutboxEvent({
        workerId: "worker_c",
        leaseDurationMs: LEASE_MS,
      }),
    ).toBeNull();
  });

  it("completes jobs with completedAt and clears lease metadata", async () => {
    await jobs.scheduleJob({
      jobType: "report.aggregate",
      payload: { days: 7 },
    });
    const claim = await jobs.claimNextJob({
      workerId: "worker_j",
      leaseDurationMs: LEASE_MS,
    });

    const completed = await jobs.completeJob({
      id: claim._id,
      leaseToken: claim.leaseToken,
    });
    expect(completed.applied).toBe(true);
    expect(completed.outcome).toBe("completed");
    expect(completed.doc.status).toBe("completed");
    expect(completed.doc.completedAt).toBeTruthy();
    expect(completed.doc.leaseToken).toBeNull();
  });
});

describe("bounded retries, backoff, terminal failed state, and reaping", () => {
  it("moves transient failures back to pending with equal-jitter due times and moves scheduledAt on jobs", async () => {
    randomControl.sample = 0; // low end of equal jitter: 0.5 * 30s = 15s
    await seedOutbox(1);
    await jobs.scheduleJob({ jobType: "sync.stock" });

    const outboxClaim = await outbox.claimNextOutboxEvent({
      workerId: "w1",
      leaseDurationMs: LEASE_MS,
    });
    const retriedEvent = await outbox.failOrRetryOutboxEvent({
      id: outboxClaim._id,
      leaseToken: outboxClaim.leaseToken,
      error: new Error("SMTP temporary failure for user@example.com"),
    });

    expect(retriedEvent.applied).toBe(true);
    expect(retriedEvent.outcome).toBe("retried");
    expect(retriedEvent.doc.status).toBe("pending");
    expect(retriedEvent.doc.attempts).toBe(1);
    expect(new Date(retriedEvent.doc.nextAttemptAt).getTime()).toBe(
      clock.now.getTime() + 15_000,
    );
    expect(retriedEvent.doc.leaseToken).toBeNull();
    expect(retriedEvent.doc.lastErrorCode).toBe("HANDLER_ERROR");
    expect(retriedEvent.doc.lastError).toContain("[redacted-email]");
    expect(retriedEvent.doc.lastError).not.toContain("user@example.com");

    const jobClaim = await jobs.claimNextJob({
      workerId: "w1",
      leaseDurationMs: LEASE_MS,
    });
    const originalScheduledAt = new Date(jobClaim.scheduledAt).getTime();
    const retriedJob = await jobs.failOrRetryJob({
      id: jobClaim._id,
      leaseToken: jobClaim.leaseToken,
      error: createHandlerTimeoutError(),
    });
    expect(retriedJob.outcome).toBe("retried");
    expect(new Date(retriedJob.doc.scheduledAt).getTime()).toBe(
      originalScheduledAt + 15_000,
    );
    expect(retriedJob.doc.lastErrorCode).toBe("HANDLER_TIMEOUT");

    // Not due yet.
    expect(
      await outbox.claimNextOutboxEvent({
        workerId: "w2",
        leaseDurationMs: LEASE_MS,
      }),
    ).toBeNull();

    clock.now = new Date(clock.now.getTime() + 15_001);
    const secondAttempt = await outbox.claimNextOutboxEvent({
      workerId: "w2",
      leaseDurationMs: LEASE_MS,
    });
    expect(secondAttempt.attempts).toBe(2);
  });

  it("sends non-retryable errors straight to absorbing failed on attempt 1", async () => {
    await seedOutbox(1);
    const claim = await outbox.claimNextOutboxEvent({
      workerId: "w1",
      leaseDurationMs: LEASE_MS,
    });

    const failed = await outbox.failOrRetryOutboxEvent({
      id: claim._id,
      leaseToken: claim.leaseToken,
      error: new PermanentHandlerError("bad template", "INVALID_PAYLOAD"),
    });

    expect(failed.outcome).toBe("failed");
    expect(failed.doc.status).toBe("failed");
    expect(failed.doc.lastErrorCode).toBe("INVALID_PAYLOAD");
    expect(failed.doc.lastError).toBe("bad template");
    expect(new Date(failed.doc.failedAt).getTime()).toBe(clock.now.getTime());

    clock.now = new Date(clock.now.getTime() + 24 * 60 * 60 * 1000);
    expect(
      await outbox.claimNextOutboxEvent({
        workerId: "w2",
        leaseDurationMs: LEASE_MS,
      }),
    ).toBeNull();
    expect(
      await outbox.completeOutboxEvent({
        id: claim._id,
        leaseToken: claim.leaseToken,
      }),
    ).toMatchObject({ applied: false });
    expect(
      await outbox.failOrRetryOutboxEvent({
        id: claim._id,
        leaseToken: claim.leaseToken,
        error: new Error("again"),
      }),
    ).toMatchObject({ applied: false });
  });

  it("stops retrying once attempts reach maxAttempts", async () => {
    await jobs.scheduleJob({ jobType: "payment.sync", maxAttempts: 2 });

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const claim = await jobs.claimNextJob({
        workerId: "w1",
        leaseDurationMs: LEASE_MS,
      });
      expect(claim).not.toBeNull();
      expect(claim.attempts).toBe(attempt);

      const result = await jobs.failOrRetryJob({
        id: claim._id,
        leaseToken: claim.leaseToken,
        error: new Error("transient"),
      });

      if (attempt < 2) {
        expect(result.outcome).toBe("retried");
        clock.now = new Date(clock.now.getTime() + 60_000);
      } else {
        expect(result.outcome).toBe("failed");
        expect(result.doc.status).toBe("failed");
      }
    }

    expect(await jobs.countFailedJobs()).toBe(1);
  });

  it("reaps exhausted expired leases without touching live or retryable leases", async () => {
    const now = clock.now;
    const common = {
      eventType: "email.send",
      aggregateType: "order",
      aggregateId: new mongoose.Types.ObjectId(),
      payload: {},
      maxAttempts: 2,
    };

    const expiredExhausted = await OutboxEvent.create({
      ...common,
      status: "processing",
      attempts: 2,
      lockedBy: "dead-worker",
      lockedAt: new Date(now.getTime() - 120_000),
      leaseExpiresAt: new Date(now.getTime() - 1_000),
      leaseToken: "00000000-0000-4000-8000-000000000001",
    });
    const liveExhausted = await OutboxEvent.create({
      ...common,
      status: "processing",
      attempts: 2,
      lockedBy: "slow-worker",
      lockedAt: now,
      leaseExpiresAt: new Date(now.getTime() + 30_000),
      leaseToken: "00000000-0000-4000-8000-000000000002",
    });
    const expiredRetryable = await OutboxEvent.create({
      ...common,
      status: "processing",
      attempts: 1,
      lockedBy: "recoverable-worker",
      lockedAt: new Date(now.getTime() - 120_000),
      leaseExpiresAt: new Date(now.getTime() - 1_000),
      leaseToken: "00000000-0000-4000-8000-000000000003",
    });

    const result = await outbox.recoverExhaustedOutboxEvents();
    expect(result.recovered).toBe(1);

    const reaped = await OutboxEvent.findById(expiredExhausted._id).lean();
    expect(reaped.status).toBe("failed");
    expect(reaped.lastErrorCode).toBe("MAX_ATTEMPTS_EXHAUSTED");
    expect(reaped.leaseToken).toBeNull();
    expect(reaped.failedAt).toBeTruthy();

    const stillLive = await OutboxEvent.findById(liveExhausted._id).lean();
    expect(stillLive.status).toBe("processing");
    expect(stillLive.leaseToken).toBe("00000000-0000-4000-8000-000000000002");

    const stillRetryable = await OutboxEvent.findById(
      expiredRetryable._id,
    ).lean();
    expect(stillRetryable.status).toBe("processing");
  });

  it("lists and counts failed records with cursor pagination via status index", async () => {
    const inserted = [];
    for (let index = 0; index < 5; index += 1) {
      inserted.push(
        await OutboxEvent.create(
          enqueueInput({
            status: "failed",
            attempts: 1,
            failedAt: clock.now,
            lastErrorCode: "INVALID_PAYLOAD",
          }),
        ),
      );
    }
    await seedOutbox(3);

    expect(await outbox.countFailedOutboxEvents()).toBe(5);

    const page1 = await outbox.listFailedOutboxEvents({ limit: 2 });
    expect(page1).toHaveLength(2);
    expect(page1.every((doc) => doc.status === "failed")).toBe(true);

    const page2 = await outbox.listFailedOutboxEvents({
      limit: 2,
      cursor: page1[1]._id,
    });
    expect(page2).toHaveLength(2);

    const page1Ids = new Set(page1.map((doc) => String(doc._id)));
    expect(page2.some((doc) => page1Ids.has(String(doc._id)))).toBe(false);

    const jobFailed = await JobRecord.create({
      jobType: "report.fail",
      status: "failed",
      attempts: 1,
      failedAt: clock.now,
    });
    expect(await jobs.countFailedJobs()).toBe(1);
    const listedJobs = await jobs.listFailedJobs();
    expect(listedJobs.map((doc) => String(doc._id))).toEqual([
      String(jobFailed._id),
    ]);
    expect(inserted.length).toBe(5);
  });
});
