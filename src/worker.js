// server/src/worker.js
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import pino from "pino";
import {
  createWorkerId,
  sanitizeErrorMessage,
} from "./background/background-policy.js";
import { registerDefaultHandlers } from "./background/handlers/default-handlers.js";
import { createHandlerRegistry } from "./background/handler-registry.js";
import { createWorkerRunner } from "./background/worker-runner.js";
import { connectDatabase, disconnectDatabase } from "./config/database.js";
import { loadEnv } from "./config/env.js";
import { assertEmailAdapter } from "./infrastructure/email/email-adapter.js";
import { createFakeEmailAdapter } from "./infrastructure/email/fake-email.adapter.js";
import { createResendEmailAdapter } from "./infrastructure/email/resend-email.adapter.js";
import { JobRecord } from "./models/job-record.model.js";
import { OutboxEvent } from "./models/outbox-event.model.js";
import { createJobService } from "./services/job.service.js";
import { createOutboxService } from "./services/outbox.service.js";

export class WorkerConfigurationError extends Error {
  constructor(
    message = "A production email adapter must be configured before starting the worker.",
    code = "WORKER_EMAIL_PROVIDER_NOT_CONFIGURED",
  ) {
    super(message);
    this.name = "WorkerConfigurationError";
    this.code = code;
  }
}

export function createWorkerLogger(config, workerId) {
  const options = {
    level: config.LOG_LEVEL,
    base: {
      service: "greenbasket-worker",
      environment: config.NODE_ENV,
      workerId,
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  };

  if (config.NODE_ENV === "development" && config.LOG_LEVEL !== "silent") {
    options.transport = {
      target: "pino-pretty",
      options: {
        colorize: true,
        singleLine: true,
        translateTime: "SYS:standard",
        ignore: "pid,hostname",
      },
    };
  }

  return pino(options);
}

function logSafely(logger, level, context, message) {
  const method = logger?.[level];
  if (typeof method !== "function") {
    return;
  }

  try {
    method.call(logger, context, message);
  } catch {
    // Logging must never change worker lifecycle outcomes.
  }
}

/**
 * Pure dependency wiring for the worker. Does not connect to MongoDB.
 * - Non-production defaults to the in-memory fake email adapter.
 * - Production refuses to start without an explicitly supplied email adapter.
 */
export function createWorkerComposition({
  config,
  logger,
  emailAdapter,
  registerHandlers,
  options: workerOptionsInput,
  workerOptions,
  workerId = createWorkerId(),
  now,
  random,
  sleep,
  outboxService,
  jobService,
} = {}) {
  if (!config || typeof config.NODE_ENV !== "string") {
    throw new TypeError("Validated worker configuration is required.");
  }

  const resolvedEmailAdapter =
    emailAdapter ??
    (config.NODE_ENV === "production" ? null : createFakeEmailAdapter());

  if (!resolvedEmailAdapter) {
    throw new WorkerConfigurationError();
  }

  assertEmailAdapter(resolvedEmailAdapter);

  const resolvedOutboxService =
    outboxService ??
    createOutboxService({
      ...(now ? { now } : {}),
      ...(random ? { random } : {}),
    });
  const resolvedJobService =
    jobService ??
    createJobService({
      ...(now ? { now } : {}),
      ...(random ? { random } : {}),
    });

  const registry = createHandlerRegistry();

  if (typeof registerHandlers === "function") {
    registerHandlers(registry, {
      emailAdapter: resolvedEmailAdapter,
      outboxService: resolvedOutboxService,
      jobService: resolvedJobService,
    });
  } else {
    registerDefaultHandlers(registry, {
      emailAdapter: resolvedEmailAdapter,
      outboxService: resolvedOutboxService,
      jobService: resolvedJobService,
    });
  }

  const resolvedWorkerOptions = workerOptions ?? workerOptionsInput;
  const runner = createWorkerRunner({
    workerId,
    outboxService: resolvedOutboxService,
    jobService: resolvedJobService,
    registry,
    logger,
    ...(now ? { now } : {}),
    ...(random ? { random } : {}),
    ...(sleep ? { sleep } : {}),
    ...(resolvedWorkerOptions ? { options: resolvedWorkerOptions } : {}),
  });

  return Object.freeze({
    workerId,
    runner,
    registry,
    emailAdapter: resolvedEmailAdapter,
    outboxService: resolvedOutboxService,
    jobService: resolvedJobService,
  });
}

/**
 * Starts a full worker process lifecycle on the current process:
 * connects MongoDB -> ensures indexes -> wires handlers -> starts polling.
 *
 * Never imports `app.js` and never listens on an HTTP port.
 * `controller.shutdown(reason)` is single-flight and disconnects MongoDB after
 * runner drain. Signal listeners are removed on shutdown so repeated in-process
 * lifecycles in tests do not accumulate listeners.
 */
export async function startWorkerProcess({
  config = loadEnv(),
  logger,
  emailAdapter,
  registerHandlers,
  options: workerOptionsInput,
  workerOptions,
  workerId: workerIdInput,
  now,
  random,
  sleep,
  outboxService,
  jobService,
  registerSignalHandlers = true,
  createIndexes: shouldCreateIndexes = true,
} = {}) {
  const workerId = workerIdInput ?? createWorkerId();
  const activeLogger = logger ?? createWorkerLogger(config, workerId);

  await connectDatabase(config, { logger: activeLogger });

  try {
    if (shouldCreateIndexes) {
      await Promise.all([
        OutboxEvent.createIndexes(),
        JobRecord.createIndexes(),
      ]);
    }

    const composition = createWorkerComposition({
      config,
      logger: activeLogger,
      emailAdapter,
      registerHandlers,
      options: workerOptions ?? workerOptionsInput,
      workerId,
      now,
      random,
      sleep,
      outboxService,
      jobService,
    });

    composition.runner.start();

    let shutdownPromise = null;
    const handleSignal = (signalName) => {
      void shutdown(signalName).catch((error) => {
        logSafely(
          activeLogger,
          "error",
          {
            workerId,
            lastError: sanitizeErrorMessage(error),
          },
          "Worker shutdown failed.",
        );
        process.exitCode = 1;
      });
    };
    const onSigint = () => handleSignal("SIGINT");
    const onSigterm = () => handleSignal("SIGTERM");

    const removeSignalHandlers = () => {
      process.removeListener("SIGINT", onSigint);
      process.removeListener("SIGTERM", onSigterm);
    };

    function shutdown(reason = "manual") {
      if (shutdownPromise) {
        return shutdownPromise;
      }

      shutdownPromise = (async () => {
        removeSignalHandlers();

        let shutdownError = null;
        let drainResult = null;

        try {
          drainResult = await composition.runner.stop(reason);
        } catch (error) {
          shutdownError = error;
        }

        try {
          await disconnectDatabase({ logger: activeLogger });
          logSafely(
            activeLogger,
            "info",
            { workerId },
            "MongoDB connection closed",
          );
        } catch (error) {
          shutdownError ??= error;
        }

        if (shutdownError) {
          throw shutdownError;
        }

        logSafely(
          activeLogger,
          "info",
          { workerId, reason },
          "GreenBasket worker stopped",
        );

        return drainResult ?? { reason, drained: true };
      })();

      return shutdownPromise;
    }

    if (registerSignalHandlers) {
      process.once("SIGINT", onSigint);
      process.once("SIGTERM", onSigterm);
    }

    logSafely(activeLogger, "info", { workerId }, "GreenBasket worker started");

    return Object.freeze({
      workerId,
      runner: composition.runner,
      composition,
      getState: composition.runner.getState,
      shutdown,
    });
  } catch (startupError) {
    try {
      await disconnectDatabase({ logger: activeLogger });
    } catch (cleanupError) {
      logSafely(
        activeLogger,
        "error",
        {
          workerId,
          lastError: sanitizeErrorMessage(cleanupError),
        },
        "Failed to disconnect MongoDB after worker startup failure.",
      );
    }

    throw startupError;
  }
}

export function start(options = {}) {
  const envSource = options.env ?? process.env;
  const config = options.config ?? loadEnv(envSource);
  const emailAdapter =
    options.emailAdapter ??
    (config.NODE_ENV === "production" &&
    envSource.RESEND_API_KEY &&
    envSource.EMAIL_FROM
      ? createResendEmailAdapter({
          apiKey: envSource.RESEND_API_KEY,
          from: envSource.EMAIL_FROM,
        })
      : undefined);

  return startWorkerProcess({ ...options, config, emailAdapter });
}

const entryPath = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href
  : null;

if (entryPath === import.meta.url) {
  start().catch((error) => {
    console.error(
      error instanceof Error ? error.message : "Worker startup failed.",
    );
    process.exitCode = 1;
  });
}