// server/src/services/job.service.js
import {
  assertSafePayload,
  assertValidBackgroundType,
} from "../background/background-policy.js";
import {
  createLeaseQueue,
  getCurrentTime,
  isDuplicateKeyError,
  normalizeDedupKey,
  normalizeMaxAttempts,
  toDateValue,
  toOptionalObjectId,
} from "../background/lease-queue.js";
import { JobRecord } from "../models/job-record.model.js";

export class JobTransactionRequiredError extends Error {
  constructor() {
    super(
      "A session passed to scheduleJob must belong to an active MongoDB transaction.",
    );
    this.name = "JobTransactionRequiredError";
    this.code = "JOB_TRANSACTION_REQUIRED";
  }
}

export class JobDeduplicationConflictError extends Error {
  constructor() {
    super("deduplicationKey is already associated with a different job.");
    this.name = "JobDeduplicationConflictError";
    this.code = "JOB_DEDUPLICATION_CONFLICT";
  }
}

function isInTransaction(session) {
  return Boolean(
    session &&
    typeof session.inTransaction === "function" &&
    session.inTransaction(),
  );
}

export function createJobService({
  now = () => new Date(),
  random = Math.random,
  model = JobRecord,
  baseDelayMs,
  maxBackoffMs,
} = {}) {
  const leaseQueue = createLeaseQueue({
    model,
    dueField: "scheduledAt",
    completedStatus: "completed",
    completedAtField: "completedAt",
    now,
    random,
    ...(baseDelayMs !== undefined ? { baseDelayMs } : {}),
    ...(maxBackoffMs !== undefined ? { maxBackoffMs } : {}),
  });

  async function findJobByDeduplicationKey(deduplicationKey) {
    const normalizedKey = normalizeDedupKey(deduplicationKey);
    if (normalizedKey === undefined) {
      return null;
    }

    return model.findOne({ deduplicationKey: normalizedKey }).lean();
  }

  async function scheduleJob(
    {
      jobType,
      referenceId = null,
      payload = {},
      scheduledAt,
      deduplicationKey,
      maxAttempts,
    } = {},
    { session } = {},
  ) {
    const inTransaction = isInTransaction(session);

    if (session && !inTransaction) {
      throw new JobTransactionRequiredError();
    }

    const normalizedJobType = assertValidBackgroundType(jobType, "jobType");
    const referenceObjectId = toOptionalObjectId(referenceId, "referenceId");
    assertSafePayload(payload);

    const normalizedDedupKey = normalizeDedupKey(deduplicationKey);
    const normalizedScheduledAt =
      scheduledAt === undefined || scheduledAt === null
        ? getCurrentTime(now)
        : toDateValue(scheduledAt, "scheduledAt");
    const normalizedMaxAttempts = normalizeMaxAttempts(maxAttempts);

    const document = {
      jobType: normalizedJobType,
      referenceId: referenceObjectId,
      payload,
      status: "pending",
      attempts: 0,
      maxAttempts: normalizedMaxAttempts,
      scheduledAt: normalizedScheduledAt,
      completedAt: null,
      failedAt: null,
      lastError: null,
      lastErrorCode: null,
    };

    if (normalizedDedupKey !== undefined) {
      document.deduplicationKey = normalizedDedupKey;
    }

    try {
      const [created] = await model.create(
        [document],
        session ? { session } : {},
      );
      return { job: created.toObject(), created: true };
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }

      // Never continue writes on a transaction session after a duplicate key;
      // MongoDB aborts the transaction and the caller must handle rollback.
      if (inTransaction) {
        throw error;
      }

      if (normalizedDedupKey !== undefined) {
        const existing = await findJobByDeduplicationKey(normalizedDedupKey);

        if (
          existing &&
          existing.jobType === normalizedJobType &&
          String(existing.referenceId ?? "") === String(referenceObjectId ?? "")
        ) {
          return { job: existing, created: false };
        }

        throw new JobDeduplicationConflictError();
      }

      throw error;
    }
  }

  return Object.freeze({
    scheduleJob,
    claimNextJob: leaseQueue.claimNext,
    heartbeatJobLease: leaseQueue.heartbeat,
    completeJob: leaseQueue.complete,
    failOrRetryJob: leaseQueue.failOrRetry,
    recoverExhaustedJobs: leaseQueue.recoverExhausted,
    listFailedJobs: leaseQueue.listFailed,
    countFailedJobs: leaseQueue.countFailed,
    findJobByDeduplicationKey,
    findByDeduplicationKey: findJobByDeduplicationKey,
  });
}
