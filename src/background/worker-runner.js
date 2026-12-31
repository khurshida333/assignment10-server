// server/src/background/worker-runner.js
import {
  BACKGROUND_ERROR_CODES,
  PermanentHandlerError,
  computeRetryDelayMs,
  createAbortError,
  createHandlerTimeoutError,
  createWorkerId,
  sanitizeErrorCode,
  sanitizeErrorMessage,
  validateWorkerOptions,
} from "./background-policy.js";
import { getCurrentTime } from "./lease-queue.js";

const REAPER_INTERVAL_TARGET_MS = 5_000;

function defaultSleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }

    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);

    function cleanup() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }

    function onAbort() {
      cleanup();
      resolve();
    }

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function logSafely(logger, level, context, message) {
  const method = logger?.[level];
  if (typeof method !== "function") {
    return;
  }

  try {
    method.call(logger, context, message);
  } catch {
    // Logging must never alter worker processing outcomes.
  }
}

function requireServiceMethods(service, names, label) {
  if (!service || typeof service !== "object") {
    throw new TypeError(`${label} is required.`);
  }

  for (const name of names) {
    if (typeof service[name] !== "function") {
      throw new TypeError(`${label} must implement ${name}().`);
    }
  }
}

/**
 * MongoDB-leased background worker loop.
 *
 * Lifecycle: idle -> running -> stopping -> stopped.
 * - `start()` is non-blocking and idempotent while running.
 * - `runOnce()` runs one bounded batch and awaits it (deterministic test entry).
 * - `stop(reason)` stops claiming immediately, drains in-flight handlers up to
 *   `shutdownTimeoutMs`, and on drain timeout aborts signals + stops heartbeats
 *   without clearing DB leases early (leases expire naturally for recovery).
 */
export function createWorkerRunner({
  workerId = createWorkerId(),
  outboxService,
  jobService,
  registry,
  logger,
  now = () => new Date(),
  random = Math.random,
  sleep,
  options: optionsInput,
} = {}) {
  const options = validateWorkerOptions(optionsInput ?? {});
  const sleepFn = sleep ?? defaultSleep;

  if (typeof now !== "function" || typeof random !== "function") {
    throw new TypeError("now and random must be functions.");
  }

  if (!registry || typeof registry.resolve !== "function") {
    throw new TypeError("A handler registry is required.");
  }

  requireServiceMethods(
    outboxService,
    [
      "claimNextOutboxEvent",
      "heartbeatOutboxLease",
      "completeOutboxEvent",
      "failOrRetryOutboxEvent",
      "recoverExhaustedOutboxEvents",
    ],
    "outboxService",
  );
  requireServiceMethods(
    jobService,
    [
      "claimNextJob",
      "heartbeatJobLease",
      "completeJob",
      "failOrRetryJob",
      "recoverExhaustedJobs",
    ],
    "jobService",
  );

  const queues = Object.freeze({
    outbox: Object.freeze({
      kind: "outbox",
      completedEvent: "outbox.published",
      typeOf: (record) => record.eventType,
      claim: (args) => outboxService.claimNextOutboxEvent(args),
      heartbeat: (args) => outboxService.heartbeatOutboxLease(args),
      complete: (args) => outboxService.completeOutboxEvent(args),
      failOrRetry: (args) => outboxService.failOrRetryOutboxEvent(args),
      recoverExhausted: (args) =>
        outboxService.recoverExhaustedOutboxEvents(args),
      typeContext: (type) => ({ eventType: type }),
    }),
    job: Object.freeze({
      kind: "job",
      completedEvent: "job.completed",
      typeOf: (record) => record.jobType,
      claim: (args) => jobService.claimNextJob(args),
      heartbeat: (args) => jobService.heartbeatJobLease(args),
      complete: (args) => jobService.completeJob(args),
      failOrRetry: (args) => jobService.failOrRetryJob(args),
      recoverExhausted: (args) => jobService.recoverExhaustedJobs(args),
      typeContext: (type) => ({ jobType: type }),
    }),
  });

  let state = "idle";
  let loopPromise = null;
  let stopPromise = null;
  let preferJobs = false;
  let preferExpiredLease = true;
  const stopController = new AbortController();
  const activeTasks = new Map();
  const reaperEveryTicks = Math.max(
    1,
    Math.round(REAPER_INTERVAL_TARGET_MS / options.pollIntervalMs),
  );

  function baseLogContext(queue, record, extra = {}) {
    return {
      queue: queue.kind,
      recordId: String(record._id),
      ...queue.typeContext(queue.typeOf(record)),
      workerId,
      ...extra,
    };
  }

  function recordClaimError(queue, error) {
    logSafely(
      logger,
      "warn",
      {
        queue: queue.kind,
        workerId,
        lastErrorCode: sanitizeErrorCode(error?.code),
        lastError: sanitizeErrorMessage(error),
      },
      `${queue.kind}.claim_failed`,
    );
  }

  async function runReapers() {
    for (const queue of Object.values(queues)) {
      try {
        await queue.recoverExhausted({ limit: options.reaperBatchSize });
      } catch (error) {
        logSafely(
          logger,
          "warn",
          {
            queue: queue.kind,
            workerId,
            lastErrorCode: sanitizeErrorCode(error?.code),
            lastError: sanitizeErrorMessage(error),
          },
          `${queue.kind}.reaper_failed`,
        );
      }
    }
  }

  async function settleFailure(
    queue,
    record,
    entry,
    error,
    release,
    startedAtMs,
  ) {
    try {
      const result = await queue.failOrRetry({
        id: record._id,
        leaseToken: record.leaseToken,
        error,
        release,
        baseDelayMs: options.baseDelayMs,
        maxBackoffMs: options.maxBackoffMs,
      });

      if (!result.applied) {
        logSafely(
          logger,
          "warn",
          baseLogContext(queue, record, {
            durationMs: Date.now() - startedAtMs,
            lastErrorCode: "LEASE_LOST",
          }),
          `${queue.kind}.update_fenced`,
        );
        return { outcome: "fenced", applied: false };
      }

      const logContext = baseLogContext(queue, record, {
        attempts: result.doc?.attempts ?? record.attempts,
        maxAttempts: result.doc?.maxAttempts ?? record.maxAttempts,
        durationMs: Date.now() - startedAtMs,
        lastErrorCode: result.doc?.lastErrorCode ?? null,
        lastError: result.doc?.lastError ?? null,
        nextAttemptAt:
          result.doc?.nextAttemptAt ?? result.doc?.scheduledAt ?? null,
      });

      if (result.outcome === "failed") {
        logSafely(
          logger,
          "error",
          logContext,
          `${queue.kind}.terminal_failure`,
        );
      } else if (result.outcome === "retried") {
        logSafely(logger, "warn", logContext, `${queue.kind}.retry_scheduled`);
      } else {
        logSafely(logger, "info", logContext, `${queue.kind}.released`);
      }

      return { outcome: result.outcome, applied: true };
    } catch (writeError) {
      logSafely(
        logger,
        "error",
        baseLogContext(queue, record, {
          lastErrorCode: sanitizeErrorCode(writeError?.code),
          lastError: sanitizeErrorMessage(writeError),
        }),
        `${queue.kind}.status_update_failed`,
      );
      return { outcome: "error", applied: false };
    }
  }

  async function executeClaim(queue, record, entry) {
    const startedAtMs = Date.now();
    const type = queue.typeOf(record);

    try {
      const handler = registry.resolve(type);

      if (typeof handler !== "function") {
        const error = new PermanentHandlerError(
          `No handler is registered for "${type}".`,
          BACKGROUND_ERROR_CODES.HANDLER_NOT_REGISTERED,
        );
        return await settleFailure(
          queue,
          record,
          entry,
          error,
          false,
          startedAtMs,
        );
      }

      logSafely(
        logger,
        "info",
        baseLogContext(queue, record, {
          attempts: record.attempts,
          maxAttempts: record.maxAttempts,
        }),
        `${queue.kind}.claimed`,
      );

      let heartbeatInFlight = false;
      let heartbeatStopped = false;
      const tickHeartbeat = async () => {
        if (
          heartbeatStopped ||
          entry.heartbeatTimer === null ||
          entry.abortController.signal.aborted ||
          heartbeatInFlight
        ) {
          return;
        }

        heartbeatInFlight = true;
        try {
          const renewed = await queue.heartbeat({
            id: record._id,
            leaseToken: record.leaseToken,
            leaseDurationMs: options.leaseDurationMs,
          });

          if (!renewed) {
            if (entry.abortReason === null) {
              entry.abortReason = "lease_lost";
            }
            entry.stopHeartbeat();
            logSafely(
              logger,
              "warn",
              baseLogContext(queue, record, {
                lastErrorCode: "LEASE_LOST",
              }),
              `${queue.kind}.lease_lost`,
            );
            if (!entry.abortController.signal.aborted) {
              entry.abortController.abort();
            }
          }
        } catch (heartbeatError) {
          logSafely(
            logger,
            "warn",
            baseLogContext(queue, record, {
              lastErrorCode: sanitizeErrorCode(heartbeatError?.code),
              lastError: sanitizeErrorMessage(heartbeatError),
            }),
            `${queue.kind}.heartbeat_failed`,
          );
        } finally {
          heartbeatInFlight = false;
        }
      };

      entry.stopHeartbeat = () => {
        heartbeatStopped = true;
        if (entry.heartbeatTimer !== null) {
          clearInterval(entry.heartbeatTimer);
          entry.heartbeatTimer = null;
        }
      };

      entry.heartbeatTimer = setInterval(() => {
        void tickHeartbeat();
      }, options.heartbeatIntervalMs);
      entry.heartbeatTimer.unref?.();

      let rejectOnTimeout;
      const timeoutPromise = new Promise((_, reject) => {
        rejectOnTimeout = reject;
      });

      entry.timeoutTimer = setTimeout(() => {
        if (entry.abortReason === null) {
          entry.abortReason = "timeout";
        }
        if (!entry.abortController.signal.aborted) {
          entry.abortController.abort();
        }
        rejectOnTimeout(createHandlerTimeoutError());
      }, options.handlerTimeoutMs);
      entry.timeoutTimer.unref?.();

      const context = {
        id: record._id,
        type,
        payload: record.payload,
        deduplicationKey: record.deduplicationKey,
        attempt: record.attempts,
        maxAttempts: record.maxAttempts,
        workerId,
        now: getCurrentTime(now),
        signal: entry.abortController.signal,
      };

      try {
        const value = await Promise.race([
          Promise.resolve().then(() => handler(context)),
          timeoutPromise,
        ]);

        const completion = await queue.complete({
          id: record._id,
          leaseToken: record.leaseToken,
        });

        if (!completion.applied) {
          logSafely(
            logger,
            "warn",
            baseLogContext(queue, record, {
              durationMs: Date.now() - startedAtMs,
              lastErrorCode: "LEASE_LOST",
            }),
            `${queue.kind}.update_fenced`,
          );
          return { outcome: "fenced", applied: false };
        }

        const providerMessageId =
          value &&
          typeof value === "object" &&
          typeof value.providerMessageId === "string"
            ? value.providerMessageId.slice(0, 120)
            : undefined;

        logSafely(
          logger,
          "info",
          baseLogContext(queue, record, {
            attempts: record.attempts,
            maxAttempts: record.maxAttempts,
            durationMs: Date.now() - startedAtMs,
            ...(providerMessageId ? { providerMessageId } : {}),
          }),
          queue.completedEvent,
        );

        return { outcome: completion.outcome, applied: true };
      } catch (error) {
        const effectiveError =
          entry.abortReason === "timeout" ? createHandlerTimeoutError() : error;

        return await settleFailure(
          queue,
          record,
          entry,
          effectiveError,
          entry.abortReason === "shutdown",
          startedAtMs,
        );
      }
    } catch (error) {
      logSafely(
        logger,
        "error",
        baseLogContext(queue, record, {
          lastErrorCode: sanitizeErrorCode(error?.code),
          lastError: sanitizeErrorMessage(error),
        }),
        `${queue.kind}.processing_error`,
      );
      return { outcome: "error", applied: false };
    } finally {
      entry.stopHeartbeat();
      if (entry.timeoutTimer !== null) {
        clearTimeout(entry.timeoutTimer);
        entry.timeoutTimer = null;
      }
      if (activeTasks.get(`${queue.kind}:${String(record._id)}`) === entry) {
        activeTasks.delete(`${queue.kind}:${String(record._id)}`);
      }
    }
  }

  async function fillSlots(canClaim) {
    const started = [];

    while (
      canClaim() &&
      activeTasks.size < options.concurrency &&
      !stopController.signal.aborted
    ) {
      const order = preferJobs
        ? [queues.job, queues.outbox]
        : [queues.outbox, queues.job];
      preferJobs = !preferJobs;

      let claimedRecord = null;
      let claimedQueue = null;
      let lastClaimError = null;

      for (const queue of order) {
        if (!canClaim() || stopController.signal.aborted) {
          break;
        }

        try {
          const preferExpired = preferExpiredLease;
          preferExpiredLease = !preferExpiredLease;
          const record = await queue.claim({
            workerId,
            leaseDurationMs: options.leaseDurationMs,
            preferExpiredLease: preferExpired,
          });

          if (record) {
            claimedRecord = record;
            claimedQueue = queue;
            break;
          }
        } catch (error) {
          lastClaimError = error;
          recordClaimError(queue, error);
        }
      }

      if (lastClaimError && !claimedRecord && stopController.signal.aborted) {
        break;
      }

      if (!claimedRecord) {
        if (lastClaimError) {
          const error = lastClaimError;
          throw Object.assign(new Error("Claim failed."), {
            cause: error,
            isClaimFailure: true,
          });
        }
        break;
      }

      if (!canClaim() || stopController.signal.aborted) {
        // A shutdown began while the claim was in flight. Release the lease
        // immediately back to pending so another live worker can pick it up.
        try {
          await claimedQueue.failOrRetry({
            id: claimedRecord._id,
            leaseToken: claimedRecord.leaseToken,
            error: createAbortError("Worker is shutting down."),
            release: true,
            baseDelayMs: options.baseDelayMs,
            maxBackoffMs: options.maxBackoffMs,
          });
        } catch (releaseError) {
          logSafely(
            logger,
            "warn",
            baseLogContext(claimedQueue, claimedRecord, {
              lastErrorCode: sanitizeErrorCode(releaseError?.code),
              lastError: sanitizeErrorMessage(releaseError),
            }),
            `${claimedQueue.kind}.release_failed`,
          );
        }
        continue;
      }

      const key = `${claimedQueue.kind}:${String(claimedRecord._id)}`;
      const entry = {
        key,
        abortController: new AbortController(),
        abortReason: null,
        heartbeatTimer: null,
        timeoutTimer: null,
        stopHeartbeat: () => {},
        promise: null,
      };

      activeTasks.set(key, entry);
      const taskPromise = executeClaim(claimedQueue, claimedRecord, entry);
      entry.promise = taskPromise;
      started.push(taskPromise);
    }

    return started;
  }

  async function runLoop() {
    let consecutiveErrors = 0;
    let tick = 0;

    while (state === "running") {
      let loopError = false;
      try {
        tick += 1;
        if (tick === 1 || tick % reaperEveryTicks === 0) {
          await runReapers();
        }

        if (state !== "running") {
          break;
        }

        await fillSlots(() => state === "running");
        consecutiveErrors = 0;
      } catch (error) {
        loopError = true;
        consecutiveErrors += 1;
        logSafely(
          logger,
          "warn",
          {
            workerId,
            lastErrorCode: sanitizeErrorCode(error?.cause?.code ?? error?.code),
            lastError: sanitizeErrorMessage(error?.cause ?? error),
          },
          "worker.poll_failed",
        );
      }

      if (state !== "running") {
        break;
      }

      const delayMs = loopError
        ? computeRetryDelayMs({
            attempt: Math.min(Math.max(consecutiveErrors, 1), 20),
            baseDelayMs: options.pollIntervalMs,
            maxBackoffMs: options.maxPollBackoffMs,
            random,
          })
        : options.pollIntervalMs;

      await sleepFn(delayMs, stopController.signal);
    }
  }

  function start() {
    if (state === "running") {
      return getState();
    }

    if (state !== "idle") {
      throw new Error("Worker runner cannot be started after shutdown begins.");
    }

    state = "running";
    logSafely(
      logger,
      "info",
      {
        workerId,
        concurrency: options.concurrency,
        pollIntervalMs: options.pollIntervalMs,
        maxAttempts: options.maxAttempts,
      },
      "worker.started",
    );

    loopPromise = runLoop().catch((error) => {
      logSafely(
        logger,
        "error",
        {
          workerId,
          lastErrorCode: sanitizeErrorCode(error?.code),
          lastError: sanitizeErrorMessage(error),
        },
        "worker.loop_crashed",
      );
    });

    return getState();
  }

  async function runOnce() {
    if (state !== "idle" && state !== "running") {
      return { claimed: 0, results: [] };
    }

    await runReapers();
    const allowManualClaim = () =>
      state === "running" ||
      (!stopController.signal.aborted && state === "idle");

    let started = [];
    try {
      started = await fillSlots(allowManualClaim);
    } catch {
      // Claim failures are already logged and surfaced via recordClaimError.
    }

    const settled = await Promise.allSettled(started);
    const results = settled.map((entry) =>
      entry.status === "fulfilled"
        ? entry.value
        : { outcome: "error", applied: false },
    );

    return { claimed: results.length, results };
  }

  function stop(reason = "shutdown") {
    if (stopPromise) {
      return stopPromise;
    }

    stopPromise = performStop(reason);
    return stopPromise;
  }

  async function performStop(reason) {
    if (state === "stopped") {
      return { reason, drained: true };
    }

    if (state === "idle" && activeTasks.size === 0) {
      state = "stopped";
      return { reason, drained: true };
    }

    state = "stopping";
    stopController.abort();

    for (const entry of activeTasks.values()) {
      if (entry.abortReason === null) {
        entry.abortReason = "shutdown";
      }
    }

    logSafely(logger, "info", { workerId, reason }, "worker.stopping");

    if (loopPromise) {
      await loopPromise;
    }

    const entriesAtDrain = [...activeTasks.values()];
    for (const entry of entriesAtDrain) {
      if (entry.abortReason === null) {
        entry.abortReason = "shutdown";
      }
    }

    const drainPromise = Promise.allSettled(
      entriesAtDrain.map((entry) => entry.promise),
    );

    let timeoutHandle = null;
    let timedOut = false;

    try {
      await Promise.race([
        drainPromise,
        new Promise((resolve) => {
          timeoutHandle = setTimeout(() => {
            timedOut = true;
            resolve();
          }, options.shutdownTimeoutMs);
        }),
      ]);
    } finally {
      if (timeoutHandle !== null) {
        clearTimeout(timeoutHandle);
      }
    }

    if (timedOut) {
      for (const entry of activeTasks.values()) {
        if (entry.abortReason === null) {
          entry.abortReason = "shutdown";
        }
        entry.stopHeartbeat();
        if (!entry.abortController.signal.aborted) {
          entry.abortController.abort();
        }
      }
    }

    state = "stopped";
    logSafely(
      logger,
      "info",
      { workerId, reason, drained: !timedOut },
      "worker.stopped",
    );

    return { reason, drained: !timedOut };
  }

  function getState() {
    return Object.freeze({
      state,
      workerId,
      activeCount: activeTasks.size,
    });
  }

  return Object.freeze({
    start,
    stop,
    runOnce,
    getState,
  });
}
