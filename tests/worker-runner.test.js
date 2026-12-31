// server/tests/worker-runner.test.js
import { setTimeout as delay } from "node:timers/promises";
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
import { PermanentHandlerError } from "../src/background/background-policy.js";
import {
  EMAIL_SEND_EVENT_TYPE,
  createEmailSendHandler,
} from "../src/background/handlers/email.handler.js";
import { createHandlerRegistry } from "../src/background/handler-registry.js";
import { createWorkerRunner } from "../src/background/worker-runner.js";
import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import { loadEnv } from "../src/config/env.js";
import { createFakeEmailAdapter } from "../src/infrastructure/email/fake-email.adapter.js";
import { JobRecord } from "../src/models/job-record.model.js";
import { OutboxEvent } from "../src/models/outbox-event.model.js";
import { createJobService } from "../src/services/job.service.js";
import { createOutboxService } from "../src/services/outbox.service.js";

const TEST_DATABASE_NAME = "gb_stage4_runner_test";
const MEMORY_SERVER_BINARY_VERSION = "7.0.14";

const FAST_OPTIONS = Object.freeze({
  maxAttempts: 8,
  baseDelayMs: 60,
  maxBackoffMs: 200,
  leaseDurationMs: 5_000,
  heartbeatIntervalMs: 200,
  handlerTimeoutMs: 2_000,
  concurrency: 3,
  pollIntervalMs: 40,
  maxPollBackoffMs: 150,
  shutdownTimeoutMs: 1_500,
  reaperBatchSize: 20,
});

let replSet;
let outboxService;
let jobService;
let runners;

function createCapturingLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function makeRunner(overrides = {}) {
  const registry = overrides.registry ?? createHandlerRegistry();
  const logger = overrides.logger ?? createCapturingLogger();
  const runner = createWorkerRunner({
    workerId: overrides.workerId ?? `worker_test_${runners.length + 1}`,
    outboxService: overrides.outboxService ?? outboxService,
    jobService: overrides.jobService ?? jobService,
    registry,
    logger,
    options: { ...FAST_OPTIONS, ...(overrides.options ?? {}) },
    ...(overrides.random ? { random: overrides.random } : {}),
  });
  runners.push(runner);
  return { runner, registry, logger };
}

async function waitFor(
  condition,
  { timeoutMs = 5_000, intervalMs = 25, label = "condition" } = {},
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await condition();
    if (value) {
      return value;
    }
    await delay(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

function seedOutboxEmail(overrides = {}) {
  return outboxService.enqueueOutboxEvent(
    {
      eventType: EMAIL_SEND_EVENT_TYPE,
      aggregateType: "order",
      aggregateId: new mongoose.Types.ObjectId(),
      payload: {
        to: "buyer@example.com",
        subject: "Order confirmation",
        text: "Your order is confirmed.",
      },
      ...overrides,
    },
    { requireTransaction: false },
  );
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

  await connectDatabase(config, { logger: createCapturingLogger() });
  await Promise.all([OutboxEvent.init(), JobRecord.init()]);
});

beforeEach(() => {
  runners = [];
  outboxService = createOutboxService();
  jobService = createJobService();
});

afterEach(async () => {
  await Promise.allSettled(
    runners.map((runner) => runner.stop("test_cleanup")),
  );
  runners = [];
  await Promise.all([
    OutboxEvent.collection.deleteMany({}),
    JobRecord.collection.deleteMany({}),
  ]);
});

afterAll(async () => {
  await disconnectDatabase({ logger: createCapturingLogger() });
  if (replSet) {
    await replSet.stop();
  }
});

describe("worker runner execution", () => {
  it("processes email.send outbox events and registered jobs via runOnce with safe handler context", async () => {
    const emailAdapter = createFakeEmailAdapter();
    const registry = createHandlerRegistry();
    registry.register(
      EMAIL_SEND_EVENT_TYPE,
      createEmailSendHandler({ emailAdapter }),
    );

    let jobContext = null;
    registry.register("report.generate", async (context) => {
      jobContext = context;
      return { ok: true };
    });

    const outboxDoc = await seedOutboxEmail({
      deduplicationKey: "email:order-1",
    });
    const { job } = await jobService.scheduleJob({
      jobType: "report.generate",
      payload: { reportId: "r-1" },
    });

    const { runner } = makeRunner({ registry });
    const result = await runner.runOnce();

    expect(result.claimed).toBe(2);
    expect(result.results.every((entry) => entry.applied)).toBe(true);

    const storedEvent = await OutboxEvent.findById(outboxDoc._id).lean();
    expect(storedEvent.status).toBe("published");
    expect(storedEvent.attempts).toBe(1);
    expect(storedEvent.publishedAt).toBeTruthy();
    expect(storedEvent.leaseToken).toBeNull();
    expect(storedEvent.lockedBy).toBeNull();

    expect(emailAdapter.getAcceptedMessages()).toHaveLength(1);
    expect(emailAdapter.getAcceptedMessages()[0].message.idempotencyKey).toBe(
      "email:order-1",
    );

    const storedJob = await JobRecord.findById(job._id).lean();
    expect(storedJob.status).toBe("completed");
    expect(storedJob.completedAt).toBeTruthy();
    expect(jobContext.type).toBe("report.generate");
    expect(jobContext.attempt).toBe(1);
    expect(jobContext.maxAttempts).toBe(8);
    expect(jobContext.now).toBeInstanceOf(Date);
    expect(jobContext.signal).toBeInstanceOf(AbortSignal);
    expect("session" in jobContext).toBe(false);
    expect("leaseToken" in jobContext).toBe(false);
  });

  it("fails unregistered types and invalid email payloads permanently on attempt 1", async () => {
    const emailAdapter = createFakeEmailAdapter();
    const registry = createHandlerRegistry();
    registry.register(
      EMAIL_SEND_EVENT_TYPE,
      createEmailSendHandler({ emailAdapter }),
    );

    const unknownEvent = await seedOutboxEmail({ eventType: "unknown.task" });
    const badEmail = await seedOutboxEmail({
      payload: {
        to: "buyer@example.com",
        subject: "Bad\r\nBcc: x@example.com",
        text: "Body",
      },
    });
    const { job: unknownJob } = await jobService.scheduleJob({
      jobType: "unregistered.job",
    });

    const { runner } = makeRunner({ registry });
    await runner.runOnce();

    const unknownDoc = await OutboxEvent.findById(unknownEvent._id).lean();
    expect(unknownDoc.status).toBe("failed");
    expect(unknownDoc.lastErrorCode).toBe("HANDLER_NOT_REGISTERED");
    expect(unknownDoc.attempts).toBe(1);

    const badEmailDoc = await OutboxEvent.findById(badEmail._id).lean();
    expect(badEmailDoc.status).toBe("failed");
    expect(badEmailDoc.lastErrorCode).toBe("INVALID_PAYLOAD");

    const unknownJobDoc = await JobRecord.findById(unknownJob._id).lean();
    expect(unknownJobDoc.status).toBe("failed");
    expect(unknownJobDoc.lastErrorCode).toBe("HANDLER_NOT_REGISTERED");
    expect(emailAdapter.getCalls()).toHaveLength(0);
  });

  it("retries transient failures with backoff and succeeds on a later attempt", async () => {
    const registry = createHandlerRegistry();
    let calls = 0;
    registry.register("flaky.task", async () => {
      calls += 1;
      if (calls === 1) {
        throw new Error("temporary outage contacting bob@example.com");
      }
      return { done: true };
    });

    const { job } = await jobService.scheduleJob({ jobType: "flaky.task" });
    const { runner } = makeRunner({ registry });

    await runner.runOnce();
    let stored = await JobRecord.findById(job._id).lean();
    expect(stored.status).toBe("pending");
    expect(stored.attempts).toBe(1);
    expect(stored.lastErrorCode).toBe("HANDLER_ERROR");
    expect(stored.lastError).toContain("[redacted-email]");
    expect(stored.lastError).not.toContain("bob@example.com");
    expect(new Date(stored.scheduledAt).getTime()).toBeGreaterThan(Date.now());

    await delay(
      Math.max(0, new Date(stored.scheduledAt).getTime() - Date.now()) + 20,
    );
    await runner.runOnce();

    stored = await JobRecord.findById(job._id).lean();
    expect(stored.status).toBe("completed");
    expect(stored.attempts).toBe(2);
    expect(stored.lastError).toBeNull();
    expect(calls).toBe(2);
  });

  it("enforces hard handler timeout, aborts signal, and schedules retry or terminal failure", async () => {
    const registry = createHandlerRegistry();
    let observedSignal = null;
    registry.register("hang.forever", async (context) => {
      observedSignal = context.signal;
      return new Promise(() => {});
    });

    const { job } = await jobService.scheduleJob({
      jobType: "hang.forever",
      maxAttempts: 2,
    });
    const { runner } = makeRunner({
      registry,
      options: { handlerTimeoutMs: 120, baseDelayMs: 50, maxBackoffMs: 100 },
    });

    await runner.runOnce();
    let stored = await JobRecord.findById(job._id).lean();
    expect(stored.lastErrorCode).toBe("HANDLER_TIMEOUT");
    expect(stored.status).toBe("pending");
    expect(observedSignal.aborted).toBe(true);

    // Second attempt also times out and exhausts maxAttempts=2.
    await delay(150);
    await runner.runOnce();
    stored = await JobRecord.findById(job._id).lean();
    expect(stored.status).toBe("failed");
    expect(stored.attempts).toBe(2);
    expect(stored.lastErrorCode).toBe("HANDLER_TIMEOUT");
  });

  it("keeps a live handler lease renewed via heartbeats so long work can complete", async () => {
    const registry = createHandlerRegistry();
    let initialLeaseExpiresAt = null;
    registry.register("slow.task", async (context) => {
      const doc = await JobRecord.findById(context.id).lean();
      initialLeaseExpiresAt = new Date(doc.leaseExpiresAt).getTime();
      await delay(900);
      return { ok: true };
    });

    const { job } = await jobService.scheduleJob({ jobType: "slow.task" });
    const { runner } = makeRunner({
      registry,
      options: {
        leaseDurationMs: 450,
        heartbeatIntervalMs: 100,
        handlerTimeoutMs: 3_000,
      },
    });

    await runner.runOnce();

    const stored = await JobRecord.findById(job._id).lean();
    expect(stored.status).toBe("completed");
    expect(stored.attempts).toBe(1);
    // Completed well after the original 450ms lease lifetime.
    expect(new Date(stored.completedAt).getTime()).toBeGreaterThan(
      initialLeaseExpiresAt,
    );
  });

  it("aborts handler and fences writes when heartbeat discovers lease loss", async () => {
    const registry = createHandlerRegistry();
    let signalAfter = null;
    const handlerStarted = new Promise((resolve) => {
      registry.register("lease.loss", async (context) => {
        resolve(context.id);
        await new Promise((resolveHandler) => {
          context.signal.addEventListener("abort", () => resolveHandler(), {
            once: true,
          });
        });
        signalAfter = context.signal.aborted;
        return { finished: true };
      });
    });

    const seeded = await seedOutboxEmail({
      eventType: "lease.loss",
      payload: { note: "lease loss test" },
    });
    const { runner } = makeRunner({
      registry,
      options: {
        leaseDurationMs: 1_000,
        heartbeatIntervalMs: 100,
        handlerTimeoutMs: 4_000,
      },
    });

    const runPromise = runner.runOnce();
    const id = await handlerStarted;
    await delay(180);

    // Simulate lease expiry/takeover outside this worker's control.
    await OutboxEvent.updateOne(
      { _id: id },
      {
        $set: {
          leaseToken: "11111111-1111-4111-8111-111111111111",
          leaseExpiresAt: new Date(Date.now() - 10_000),
        },
      },
    );

    const outcome = await runPromise;
    expect(outcome.results[0]).toEqual({ outcome: "fenced", applied: false });
    expect(signalAfter).toBe(true);

    const stored = await OutboxEvent.findById(seeded._id).lean();
    expect(stored.status).toBe("processing");
    expect(stored.leaseToken).toBe("11111111-1111-4111-8111-111111111111");
  });

  it("never opens sessions or transactions for handler execution", async () => {
    const startSessionSpy = vi.spyOn(mongoose, "startSession");
    const registry = createHandlerRegistry();
    let hasSession = true;
    registry.register("tx.check", async (context) => {
      hasSession = "session" in context || "leaseToken" in context;
      return {};
    });
    await jobService.scheduleJob({ jobType: "tx.check" });
    const { runner } = makeRunner({ registry });
    await runner.runOnce();
    expect(startSessionSpy).not.toHaveBeenCalled();
    expect(hasSession).toBe(false);
    expect(await jobService.countFailedJobs()).toBe(0);
  });
});

describe("worker runner loop, concurrency, shutdown, and observability", () => {
  it("bounds shared concurrency across outbox and job queues and alternates queues", async () => {
    const registry = createHandlerRegistry();
    let active = 0;
    let maxActive = 0;
    const kindsSeen = new Set();
    let releaseGate;
    const gate = new Promise((resolve) => {
      releaseGate = resolve;
    });

    const handler = async (context) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      kindsSeen.add(context.type);
      await gate;
      active -= 1;
      return {};
    };
    registry.register("work.outbox", handler);
    registry.register("work.job", handler);

    for (let index = 0; index < 6; index += 1) {
      await seedOutboxEmail({
        eventType: "work.outbox",
        payload: { index },
      });
      await jobService.scheduleJob({ jobType: "work.job", payload: { index } });
    }

    const { runner } = makeRunner({
      registry,
      options: { concurrency: 3, pollIntervalMs: 25 },
    });
    runner.start();
    expect(runner.getState().state).toBe("running");

    await waitFor(() => active === 3, { label: "three active handlers" });
    await delay(150);
    expect(maxActive).toBe(3);
    expect(active).toBe(3);
    expect(runner.getState().activeCount).toBe(3);

    releaseGate();
    await runner.stop("test");
    expect(runner.getState().state).toBe("stopped");
    expect(maxActive).toBeLessThanOrEqual(3);

    const completedJobs = await JobRecord.countDocuments({
      status: "completed",
    });
    const publishedOutbox = await OutboxEvent.countDocuments({
      status: "published",
    });
    expect(completedJobs + publishedOutbox).toBeGreaterThanOrEqual(3);
    expect(kindsSeen.size).toBeGreaterThanOrEqual(1);
  });

  it("alternates outbox and job claims deterministically so neither queue starves", async () => {
    const registry = createHandlerRegistry();
    const orderSeen = [];
    registry.register("alt.outbox", async (context) => {
      orderSeen.push(["outbox", context.type]);
    });
    registry.register("alt.job", async (context) => {
      orderSeen.push(["job", context.type]);
    });

    for (let index = 0; index < 5; index += 1) {
      await seedOutboxEmail({ eventType: "alt.outbox", payload: { index } });
      await jobService.scheduleJob({
        jobType: "alt.job",
        payload: { index },
      });
    }

    const { runner } = makeRunner({
      registry,
      options: { concurrency: 10 },
    });
    await runner.runOnce();

    expect(orderSeen).toHaveLength(10);
    for (let index = 0; index < orderSeen.length; index += 2) {
      expect(orderSeen[index][0]).toBe("outbox");
      expect(orderSeen[index + 1][0]).toBe("job");
    }
  });

  it("drains in-flight work gracefully within shutdownTimeoutMs and persists normal completion", async () => {
    const registry = createHandlerRegistry();
    let started = false;
    registry.register("slow.drain", async () => {
      started = true;
      await delay(250);
      return {};
    });

    const { job } = await jobService.scheduleJob({ jobType: "slow.drain" });
    const { runner } = makeRunner({
      registry,
      options: { pollIntervalMs: 20, shutdownTimeoutMs: 2_000 },
    });

    runner.start();
    await waitFor(() => started, { label: "handler started" });

    const firstStop = runner.stop("SIGTERM");
    const secondStop = runner.stop("SIGINT");
    expect(secondStop).toBe(firstStop);
    expect(runner.getState().state).toBe("stopping");

    const stopResult = await firstStop;
    expect(stopResult.drained).toBe(true);
    expect(stopResult.reason).toBe("SIGTERM");
    expect(runner.getState().state).toBe("stopped");

    const stored = await JobRecord.findById(job._id).lean();
    expect(stored.status).toBe("completed");
    expect(() => runner.start()).toThrow();
  });

  it("on drain timeout aborts controllers, stops heartbeats, and leaves DB leases to expire naturally", async () => {
    const registry = createHandlerRegistry();
    let entered = false;
    let signalRef = null;
    let releaseHang;
    const hang = new Promise((resolve) => {
      releaseHang = resolve;
    });

    registry.register("uncooperative", async (context) => {
      entered = true;
      signalRef = context.signal;
      await hang;
      return {};
    });

    const { job } = await jobService.scheduleJob({ jobType: "uncooperative" });
    const { runner } = makeRunner({
      registry,
      options: {
        pollIntervalMs: 20,
        leaseDurationMs: 10_000,
        heartbeatIntervalMs: 500,
        handlerTimeoutMs: 20_000,
        shutdownTimeoutMs: 150,
      },
    });

    runner.start();
    await waitFor(() => entered, { label: "uncooperative handler entered" });
    const beforeStop = await JobRecord.findById(job._id).lean();

    const stopResult = await runner.stop("SIGTERM");
    expect(stopResult.drained).toBe(false);
    expect(runner.getState().state).toBe("stopped");
    expect(signalRef.aborted).toBe(true);

    const afterStop = await JobRecord.findById(job._id).lean();
    expect(afterStop.status).toBe("processing");
    expect(afterStop.leaseToken).toBe(beforeStop.leaseToken);
    expect(new Date(afterStop.leaseExpiresAt).getTime()).toBe(
      new Date(beforeStop.leaseExpiresAt).getTime(),
    );

    releaseHang();
    await delay(80);
  });

  it("survives repeated MongoDB claim errors with backoff and redacts secrets in logs", async () => {
    const logger = createCapturingLogger();
    let failuresRemaining = 4;
    const flakyOutboxService = {
      ...outboxService,
      claimNextOutboxEvent: async (args) => {
        if (failuresRemaining > 0) {
          failuresRemaining -= 1;
          throw new Error(
            "connect failed for mongodb://admin:supersecretpw@127.0.0.1:27017/db password=topsecret",
          );
        }
        return outboxService.claimNextOutboxEvent(args);
      },
    };

    const emailAdapter = createFakeEmailAdapter();
    const registry = createHandlerRegistry();
    registry.register(
      EMAIL_SEND_EVENT_TYPE,
      createEmailSendHandler({ emailAdapter }),
    );

    const outboxDoc = await seedOutboxEmail();
    const { runner } = makeRunner({
      registry,
      logger,
      outboxService: flakyOutboxService,
      options: { pollIntervalMs: 20, maxPollBackoffMs: 60 },
    });

    runner.start();
    await waitFor(
      async () => {
        const doc = await OutboxEvent.findById(outboxDoc._id).lean();
        return doc.status === "published";
      },
      { label: "event published after claim errors" },
    );

    expect(runner.getState().state).toBe("running");
    await runner.stop("test");

    const warnCalls = logger.warn.mock.calls;
    expect(warnCalls.length).toBeGreaterThanOrEqual(4);
    for (const [context] of warnCalls) {
      expect(context.lastError ?? "").not.toContain("supersecretpw");
      expect(context.lastError ?? "").not.toContain("topsecret");
      expect(context.lastError ?? "").not.toContain("mongodb://admin");
    }
  });

  it("never logs payload contents or lease tokens and handles PermanentHandlerError codes", async () => {
    const logger = createCapturingLogger();
    const registry = createHandlerRegistry();
    registry.register("secret.task", async () => {
      throw new PermanentHandlerError(
        "user carol@example.com used password=letmein123 token=tok_secretvalue",
        "PERMANENT_VALIDATION",
      );
    });

    const outboxDoc = await seedOutboxEmail({
      eventType: "secret.task",
      payload: { note: "PAYLOAD_CANARY_VALUE_98765" },
    });

    const { runner } = makeRunner({ registry, logger });
    await runner.runOnce();

    const stored = await OutboxEvent.findById(outboxDoc._id).lean();
    expect(stored.status).toBe("failed");
    expect(stored.lastErrorCode).toBe("PERMANENT_VALIDATION");
    expect(stored.lastError).not.toContain("carol@example.com");
    expect(stored.lastError).not.toContain("letmein123");
    expect(stored.lastError).not.toContain("tok_secretvalue");

    const allLogs = JSON.stringify([
      ...logger.info.mock.calls,
      ...logger.warn.mock.calls,
      ...logger.error.mock.calls,
    ]);
    expect(allLogs).not.toContain("PAYLOAD_CANARY_VALUE_98765");
    expect(allLogs).not.toContain("letmein123");
    expect(allLogs).not.toContain("leaseToken");
  });
});
