// server/tests/worker-process.test.js
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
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
import { createWorkerRunner } from "../src/background/worker-runner.js";
import { createHandlerRegistry } from "../src/background/handler-registry.js";
import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import { loadEnv } from "../src/config/env.js";
import { createFakeEmailAdapter } from "../src/infrastructure/email/fake-email.adapter.js";
import { JobRecord } from "../src/models/job-record.model.js";
import { OutboxEvent } from "../src/models/outbox-event.model.js";
import { createJobService } from "../src/services/job.service.js";
import { createOutboxService } from "../src/services/outbox.service.js";
import {
  WorkerConfigurationError,
  createWorkerComposition,
  createWorkerLogger,
  startWorkerProcess,
} from "../src/worker.js";

const TEST_DATABASE_NAME = "gb_stage4_worker_proc_test";
const MEMORY_SERVER_BINARY_VERSION = "7.0.14";
const WORKER_ENTRY_PATH = fileURLToPath(
  new URL("../src/worker.js", import.meta.url),
);
const SERVER_DIR = fileURLToPath(new URL("..", import.meta.url));

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

let replSet;
let testConfig;

function makeProductionConfig() {
  return loadEnv({
    NODE_ENV: "production",
    LOG_LEVEL: "silent",
    MONGODB_URI: replSet.getUri(),
    MONGODB_DB_NAME: TEST_DATABASE_NAME,
    MONGODB_SERVER_SELECTION_TIMEOUT_MS: "5000",
    MONGODB_MAX_POOL_SIZE: "5",
    MONGODB_MIN_POOL_SIZE: "1",
    JWT_ACCESS_SECRET: "test-production-jwt-secret-at-least-32-chars",
    CSRF_SECRET: "test-production-csrf-secret-at-least-32-chars",
    COOKIE_SECURE: "true",
  });
}

async function seedEmailEvent(overrides = {}) {
  return OutboxEvent.create({
    eventType: "email.send",
    aggregateType: "order",
    aggregateId: new mongoose.Types.ObjectId(),
    payload: {
      to: "buyer@example.com",
      subject: "Welcome",
      text: "Welcome to GreenBasket",
    },
    nextAttemptAt: new Date(Date.now() - 1_000),
    ...overrides,
  });
}

async function waitFor(
  condition,
  { timeoutMs = 10_000, intervalMs = 50, label = "condition" } = {},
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

function spawnNode(args, extraEnv = {}) {
  const child = spawn(process.execPath, args, {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      MONGODB_URI: replSet.getUri(),
      MONGODB_DB_NAME: TEST_DATABASE_NAME,
      MONGODB_SERVER_SELECTION_TIMEOUT_MS: "5000",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout = (stdout + chunk.toString("utf8")).slice(-64_000);
  });
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-64_000);
  });

  const exited = new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      resolve({ code, signal });
    });
  });

  return {
    child,
    exited,
    getOutput: () => ({ stdout, stderr }),
    async forceKill() {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await Promise.race([exited, delay(5_000)]);
      }
    },
  };
}

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({
    binary: { version: MEMORY_SERVER_BINARY_VERSION },
    replSet: { count: 1, storageEngine: "wiredTiger" },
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
});

beforeEach(async () => {
  if (mongoose.connection.readyState !== 1) {
    await connectDatabase(testConfig, { logger });
  }
});

afterEach(async () => {
  if (mongoose.connection.readyState !== 1) {
    await connectDatabase(testConfig, { logger });
  }
  await Promise.all([
    OutboxEvent.collection.deleteMany({}),
    JobRecord.collection.deleteMany({}),
  ]);
  await disconnectDatabase({ logger });
});

afterAll(async () => {
  await disconnectDatabase({ logger });
  if (replSet) {
    await replSet.stop();
  }
});

describe("worker composition and process entry", () => {
  it("is a standalone entry point that never imports the HTTP app or listens on a port", async () => {
    const source = await readFile(WORKER_ENTRY_PATH, "utf8");
    expect(source).not.toMatch(/(?:from|import)\s*\(?\s*["'][^"']*app\.js["']/);
    expect(source).not.toContain(".listen(");
  });

  it("registers default email.send in non-production with fake adapter and supports custom handlers", async () => {
    const config = loadEnv({
      NODE_ENV: "development",
      LOG_LEVEL: "silent",
      MONGODB_URI: replSet.getUri(),
      MONGODB_DB_NAME: TEST_DATABASE_NAME,
      JWT_ACCESS_SECRET: "dev-worker-jwt-secret-at-least-32-chars-long",
      CSRF_SECRET: "dev-worker-csrf-secret-at-least-32-chars-long",
    });

    const composition = createWorkerComposition({ config });
    expect(composition.emailAdapter.getAcceptedMessages).toBeTypeOf("function");
    expect(composition.registry.has("email.send")).toBe(true);
    expect(composition.registry.listTypes()).toEqual([
      "email.send",
      "inventory.reservation.expire",
    ]);

    const custom = createWorkerComposition({
      config,
      emailAdapter: createFakeEmailAdapter(),
      registerHandlers: (registry, { emailAdapter }) => {
        registry.register("email.send", async (context) =>
          emailAdapter.send({
            ...context.payload,
            idempotencyKey: String(context.id),
          }),
        );
        registry.register("custom.task", async () => ({ ok: true }));
      },
    });
    expect(custom.registry.listTypes()).toEqual(["email.send", "custom.task"]);
  });

  it("builds a worker logger tagged with greenbasket-worker metadata", () => {
    const workerLogger = createWorkerLogger(
      { NODE_ENV: "test", LOG_LEVEL: "silent" },
      "worker_unit_test",
    );
    expect(workerLogger.bindings()).toMatchObject({
      service: "greenbasket-worker",
      environment: "test",
      workerId: "worker_unit_test",
    });
  });

  it("fails fast in production composition without an explicit email adapter", () => {
    const prodConfig = makeProductionConfig();
    expect(() => createWorkerComposition({ config: prodConfig })).toThrow(
      WorkerConfigurationError,
    );

    try {
      createWorkerComposition({ config: prodConfig });
    } catch (error) {
      expect(error.code).toBe("WORKER_EMAIL_PROVIDER_NOT_CONFIGURED");
    }

    // An explicitly supplied adapter is allowed (wiring decision of the caller).
    const explicit = createWorkerComposition({
      config: prodConfig,
      emailAdapter: createFakeEmailAdapter(),
    });
    expect(explicit.registry.has("email.send")).toBe(true);
  });

  it("startWorkerProcess in production without an adapter rejects and disconnects MongoDB cleanly", async () => {
    const prodConfig = makeProductionConfig();

    await expect(
      startWorkerProcess({ config: prodConfig, logger }),
    ).rejects.toMatchObject({
      name: "WorkerConfigurationError",
      code: "WORKER_EMAIL_PROVIDER_NOT_CONFIGURED",
    });

    expect(mongoose.connection.readyState).toBe(0);
  });

  it("startWorkerProcess runs default fake adapter in test, creates indexes, and shuts down single-flight", async () => {
    await seedEmailEvent({ deduplicationKey: "proc-email-1" });
    const sigintBefore = process.listenerCount("SIGINT");
    const sigtermBefore = process.listenerCount("SIGTERM");
    const runLogger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };

    const controller = await startWorkerProcess({
      config: testConfig,
      logger: runLogger,
      options: {
        pollIntervalMs: 25,
        leaseDurationMs: 5_000,
        heartbeatIntervalMs: 200,
      },
    });

    expect(controller.getState().state).toBe("running");
    expect(process.listenerCount("SIGINT")).toBe(sigintBefore + 1);
    expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore + 1);

    const outboxIndexes = await OutboxEvent.listIndexes();
    expect(
      outboxIndexes.some(
        (index) => index.name === "outbox_events_deduplication_key_unique",
      ),
    ).toBe(true);
    const jobIndexes = await JobRecord.listIndexes();
    expect(
      jobIndexes.some(
        (index) => index.name === "job_records_deduplication_key_unique",
      ),
    ).toBe(true);

    await waitFor(
      async () => {
        const count = await OutboxEvent.countDocuments({ status: "published" });
        return count === 1;
      },
      { label: "email published by default worker process" },
    );

    expect(
      controller.composition.emailAdapter.getAcceptedMessages(),
    ).toHaveLength(1);

    const firstShutdown = controller.shutdown("SIGTERM");
    const secondShutdown = controller.shutdown("SIGINT");
    expect(secondShutdown).toBe(firstShutdown);

    await firstShutdown;
    expect(controller.getState().state).toBe("stopped");
    expect(mongoose.connection.readyState).toBe(0);
    expect(process.listenerCount("SIGINT")).toBe(sigintBefore);
    expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore);
  });

  it("shuts down gracefully when the process receives SIGTERM via signal handlers", async () => {
    const sigtermBefore = process.listenerCount("SIGTERM");
    const controller = await startWorkerProcess({
      config: testConfig,
      logger,
      options: { pollIntervalMs: 25 },
    });

    expect(controller.getState().state).toBe("running");
    expect(process.emit("SIGTERM")).toBe(true);

    await waitFor(() => mongoose.connection.readyState === 0, {
      label: "MongoDB disconnected after SIGTERM",
    });
    expect(controller.getState().state).toBe("stopped");
    expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore);
  });
});

describe("standalone CLI child processes", () => {
  it("src/worker.js CLI exits non-zero in production without a real email adapter", async () => {
    const proc = spawnNode([WORKER_ENTRY_PATH], {
      NODE_ENV: "production",
      COOKIE_SECURE: "true",
      JWT_ACCESS_SECRET: "prod-cli-jwt-secret-at-least-32-characters",
      CSRF_SECRET: "prod-cli-csrf-secret-at-least-32-characters",
    });

    try {
      const exit = await Promise.race([
        proc.exited,
        delay(20_000).then(() => {
          throw new Error(
            `CLI did not exit. Output: ${JSON.stringify(proc.getOutput())}`,
          );
        }),
      ]);

      expect(exit.code).toBe(1);
      expect(proc.getOutput().stderr).toMatch(/production email adapter/i);
    } finally {
      await proc.forceKill();
    }
  }, 30_000);

  it("src/worker.js CLI processes queued email.send events end-to-end in test env", async () => {
    const seeded = await seedEmailEvent({
      deduplicationKey: "cli-email-send-1",
    });
    const proc = spawnNode([WORKER_ENTRY_PATH], {
      LOG_LEVEL: "info",
    });

    try {
      await waitFor(
        async () => {
          const doc = await OutboxEvent.findById(seeded._id).lean();
          return doc.status === "published";
        },
        { timeoutMs: 20_000, label: "CLI child published email.send" },
      );

      await waitFor(
        () => proc.getOutput().stdout.includes("GreenBasket worker started"),
        { timeoutMs: 5_000, label: "startup log line" },
      );
      const logLines = proc
        .getOutput()
        .stdout.split("\n")
        .filter((line) => line.trim().startsWith("{"));
      const parsedLogs = logLines.map((line) => JSON.parse(line));
      expect(
        parsedLogs.some(
          (entry) =>
            entry.service === "greenbasket-worker" &&
            entry.msg === "GreenBasket worker started",
        ),
      ).toBe(true);

      const published = await OutboxEvent.findById(seeded._id).lean();
      expect(published.attempts).toBe(1);
      expect(published.leaseToken).toBeNull();
    } finally {
      await proc.forceKill();
    }
  }, 30_000);

  it("recovers an abandoned lease after a real child worker is killed with SIGKILL", async () => {
    const childScript = `
      const { startWorkerProcess } = await import(process.env.WORKER_ENTRY_URL);
      await startWorkerProcess({
        options: {
          pollIntervalMs: 30,
          leaseDurationMs: 1500,
          heartbeatIntervalMs: 250,
          handlerTimeoutMs: 30000,
          shutdownTimeoutMs: 500,
        },
        registerHandlers: (registry) => {
          registry.register("crash.task", async () => {
            process.stdout.write("HANDLER_ENTERED\\n");
            await new Promise(() => {});
          });
        },
      });
    `;

    const seeded = await seedEmailEvent({
      eventType: "crash.task",
      payload: { jobRef: "crash-recovery-1" },
    });

    const proc = spawnNode(["--input-type=module", "-e", childScript], {
      WORKER_ENTRY_URL: pathToFileURL(WORKER_ENTRY_PATH).href,
    });

    try {
      await waitFor(() => proc.getOutput().stdout.includes("HANDLER_ENTERED"), {
        timeoutMs: 20_000,
        label: "child handler entered",
      });
      const claimedDoc = await OutboxEvent.findById(seeded._id).lean();
      expect(claimedDoc.status).toBe("processing");
      expect(claimedDoc.attempts).toBe(1);
      expect(claimedDoc.lockedBy).toBeTruthy();

      await proc.forceKill();
      expect(
        proc.child.exitCode !== null || proc.child.signalCode !== null,
      ).toBe(true);

      // Crashed worker left its lease in MongoDB; it cannot be claimed before expiry.
      const stillLeased = await OutboxEvent.findById(seeded._id).lean();
      expect(stillLeased.status).toBe("processing");
      expect(stillLeased.leaseToken).toBeTruthy();
      const leaseExpiresMs = new Date(stillLeased.leaseExpiresAt).getTime();

      // Fresh worker does not steal unexpired leases.
      const prematureClaim = await createOutboxService().claimNextOutboxEvent({
        workerId: "premature-probe",
        leaseDurationMs: 5_000,
      });
      expect(prematureClaim).toBeNull();

      await delay(Math.max(0, leaseExpiresMs - Date.now()) + 80);

      const registry = createHandlerRegistry();
      let recoveredContext = null;
      registry.register("crash.task", async (context) => {
        recoveredContext = context;
        return { recovered: true };
      });
      const runner = createWorkerRunner({
        workerId: "worker_recovery_successor",
        outboxService: createOutboxService(),
        jobService: createJobService(),
        registry,
        logger,
        options: {
          pollIntervalMs: 50,
          leaseDurationMs: 5_000,
          heartbeatIntervalMs: 500,
        },
      });

      try {
        const result = await runner.runOnce();
        expect(result.claimed).toBe(1);
        expect(result.results[0].applied).toBe(true);
      } finally {
        await runner.stop("test_cleanup");
      }

      const recovered = await OutboxEvent.findById(seeded._id).lean();
      expect(recovered.status).toBe("published");
      expect(recovered.attempts).toBe(2);
      expect(recoveredContext.attempt).toBe(2);
      expect(recoveredContext.workerId).toBe("worker_recovery_successor");
    } finally {
      await proc.forceKill();
    }
  }, 40_000);
});
