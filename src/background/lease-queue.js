// server/src/background/lease-queue.js
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import {
  BACKGROUND_ERROR_CODES,
  DEFAULT_WORKER_OPTIONS,
  classifyHandlerError,
  computeRetryDelayMs,
} from "./background-policy.js";

const OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/i;

export function getCurrentTime(now) {
  const value = now();
  const date = value instanceof Date ? value : new Date(value);

  if (Number.isNaN(date.getTime())) {
    throw new Error("The configured clock returned an invalid date.");
  }

  return date;
}

export function toDateValue(value, label) {
  const date = value instanceof Date ? value : new Date(value);

  if (Number.isNaN(date.getTime())) {
    throw new TypeError(`${label} must be a valid date.`);
  }

  return date;
}

export function toObjectId(value, label) {
  if (value instanceof mongoose.Types.ObjectId) {
    return value;
  }

  const candidate =
    typeof value === "string" ? value : value == null ? "" : String(value);

  if (!OBJECT_ID_PATTERN.test(candidate)) {
    throw new TypeError(`${label} must be a valid identifier.`);
  }

  return new mongoose.Types.ObjectId(candidate);
}

export function toOptionalObjectId(value, label) {
  if (value === null || value === undefined) {
    return null;
  }

  return toObjectId(value, label);
}

export function isDuplicateKeyError(error) {
  return Boolean(error && typeof error === "object" && error.code === 11000);
}

export function normalizeMaxAttempts(value) {
  if (value === undefined) {
    return DEFAULT_WORKER_OPTIONS.maxAttempts;
  }

  if (!Number.isInteger(value) || value < 1 || value > 100) {
    throw new TypeError("maxAttempts must be an integer from 1 to 100.");
  }

  return value;
}

export function normalizeDedupKey(value, label = "deduplicationKey") {
  if (value === null || value === undefined) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new TypeError(`${label} must be a string when provided.`);
  }

  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > 200) {
    throw new TypeError(`${label} must be between 1 and 200 characters.`);
  }

  return trimmed;
}

export function assertWorkerLeaseArgs(workerId, leaseDurationMs) {
  if (
    typeof workerId !== "string" ||
    workerId.trim().length < 1 ||
    workerId.length > 200
  ) {
    throw new TypeError(
      "workerId must be a non-empty string up to 200 characters.",
    );
  }

  assertLeaseDuration(leaseDurationMs);
}

export function assertLeaseDuration(leaseDurationMs) {
  if (
    !Number.isInteger(leaseDurationMs) ||
    leaseDurationMs <= 0 ||
    leaseDurationMs > 86_400_000
  ) {
    throw new TypeError(
      "leaseDurationMs must be a positive integer up to 86400000 ms.",
    );
  }
}

export function assertLeaseToken(leaseToken) {
  if (typeof leaseToken !== "string" || leaseToken.length < 1) {
    throw new TypeError("leaseToken is required.");
  }
}

function clearLeaseFields() {
  return {
    lockedBy: null,
    lockedAt: null,
    leaseExpiresAt: null,
    leaseToken: null,
  };
}

/**
 * Shared MongoDB-backed lease state machine for outboxEvents and jobRecords.
 *
 * - claimNext: atomic findOneAndUpdate over due pending OR expired-lease rows.
 * - heartbeat / complete / failOrRetry: fenced by leaseToken AND leaseExpiresAt > now.
 * - recoverExhausted: reaps expired leases (or stranded pending rows) whose attempt
 *   budget is exhausted without clobbering renewed leases.
 * - failed is terminal and absorbing; no TTL is attached to any status.
 */
export function createLeaseQueue({
  model,
  dueField,
  completedStatus,
  completedAtField,
  now = () => new Date(),
  random = Math.random,
  baseDelayMs = DEFAULT_WORKER_OPTIONS.baseDelayMs,
  maxBackoffMs = DEFAULT_WORKER_OPTIONS.maxBackoffMs,
} = {}) {
  if (!model || typeof model.findOneAndUpdate !== "function") {
    throw new TypeError("A Mongoose model is required for the lease queue.");
  }

  function activeLeaseFilter(id, leaseToken, currentTime) {
    assertLeaseToken(leaseToken);

    return {
      _id: toObjectId(id, "id"),
      status: "processing",
      leaseToken,
      leaseExpiresAt: { $gt: currentTime },
    };
  }

  async function claimNext({
    workerId,
    leaseDurationMs = DEFAULT_WORKER_OPTIONS.leaseDurationMs,
    preferExpiredLease = false,
  } = {}) {
    assertWorkerLeaseArgs(workerId, leaseDurationMs);

    const currentTime = getCurrentTime(now);
    const dueCandidate = {
      filter: {
        status: "pending",
        [dueField]: { $lte: currentTime },
        $expr: { $lt: ["$attempts", "$maxAttempts"] },
      },
      sort: { [dueField]: 1, _id: 1 },
    };
    const expiredCandidate = {
      filter: {
        status: "processing",
        leaseExpiresAt: { $lte: currentTime },
        $expr: { $lt: ["$attempts", "$maxAttempts"] },
      },
      sort: { leaseExpiresAt: 1, _id: 1 },
    };

    const candidates = preferExpiredLease
      ? [expiredCandidate, dueCandidate]
      : [dueCandidate, expiredCandidate];

    for (const candidate of candidates) {
      const leaseToken = randomUUID();
      const claimed = await model
        .findOneAndUpdate(
          candidate.filter,
          {
            $set: {
              status: "processing",
              lockedBy: workerId,
              lockedAt: currentTime,
              leaseExpiresAt: new Date(currentTime.getTime() + leaseDurationMs),
              leaseToken,
            },
            $inc: { attempts: 1 },
          },
          { returnDocument: "after" },
        )
        .lean();

      if (claimed) {
        return claimed;
      }
    }

    return null;
  }

  async function heartbeat({
    id,
    leaseToken,
    leaseDurationMs = DEFAULT_WORKER_OPTIONS.leaseDurationMs,
  } = {}) {
    assertLeaseDuration(leaseDurationMs);
    const currentTime = getCurrentTime(now);

    return model
      .findOneAndUpdate(
        activeLeaseFilter(id, leaseToken, currentTime),
        {
          $set: {
            leaseExpiresAt: new Date(currentTime.getTime() + leaseDurationMs),
          },
        },
        { returnDocument: "after" },
      )
      .lean();
  }

  async function complete({ id, leaseToken } = {}) {
    const currentTime = getCurrentTime(now);

    const doc = await model
      .findOneAndUpdate(
        activeLeaseFilter(id, leaseToken, currentTime),
        {
          $set: {
            status: completedStatus,
            [completedAtField]: currentTime,
            failedAt: null,
            lastError: null,
            lastErrorCode: null,
            ...clearLeaseFields(),
          },
        },
        { returnDocument: "after" },
      )
      .lean();

    return {
      applied: Boolean(doc),
      outcome: doc ? completedStatus : "not_applied",
      doc: doc ?? null,
    };
  }

  async function failOrRetry({
    id,
    leaseToken,
    error,
    release = false,
    baseDelayMs: baseDelayOverride,
    maxBackoffMs: maxBackoffOverride,
  } = {}) {
    const readTime = getCurrentTime(now);
    const readFilter = activeLeaseFilter(id, leaseToken, readTime);

    const current = await model
      .findOne(readFilter)
      .select(`attempts maxAttempts ${dueField}`)
      .lean();

    if (!current) {
      return { applied: false, outcome: "not_applied", doc: null };
    }

    let outcome;
    let keepLastError = false;
    let lastError;
    let lastErrorCode;

    if (release) {
      outcome = "released";
      keepLastError = true;
    } else {
      const classification = classifyHandlerError(error);
      const exhausted = current.attempts >= current.maxAttempts;
      const terminal = !classification.retryable || exhausted;

      lastError = classification.message;
      lastErrorCode = classification.code;

      if (terminal) {
        outcome = "failed";
      } else {
        outcome = "retried";
      }
    }

    const writeTime = getCurrentTime(now);
    const updateFields = {
      status: outcome === "failed" ? "failed" : "pending",
      failedAt: outcome === "failed" ? writeTime : null,
      ...clearLeaseFields(),
    };

    if (outcome === "retried") {
      const delayMs = computeRetryDelayMs({
        attempt: Math.max(1, current.attempts),
        baseDelayMs: baseDelayOverride ?? baseDelayMs,
        maxBackoffMs: maxBackoffOverride ?? maxBackoffMs,
        random,
      });
      updateFields[dueField] = new Date(writeTime.getTime() + delayMs);
    } else {
      updateFields[dueField] = writeTime;
    }

    if (!keepLastError) {
      updateFields.lastError = lastError;
      updateFields.lastErrorCode = lastErrorCode;
    }

    const doc = await model
      .findOneAndUpdate(
        {
          ...readFilter,
          leaseExpiresAt: { $gt: writeTime },
          attempts: current.attempts,
          maxAttempts: current.maxAttempts,
        },
        { $set: updateFields },
        { returnDocument: "after" },
      )
      .lean();

    return {
      applied: Boolean(doc),
      outcome: doc ? outcome : "not_applied",
      doc: doc ?? null,
    };
  }

  async function recoverExhausted({
    limit = DEFAULT_WORKER_OPTIONS.reaperBatchSize,
  } = {}) {
    const boundedLimit = Number.isInteger(limit)
      ? Math.min(Math.max(limit, 1), 1_000)
      : DEFAULT_WORKER_OPTIONS.reaperBatchSize;
    const currentTime = getCurrentTime(now);

    const candidates = await model
      .find({
        $or: [
          { status: "processing", leaseExpiresAt: { $lte: currentTime } },
          { status: "pending" },
        ],
        $expr: { $gte: ["$attempts", "$maxAttempts"] },
      })
      .select({ _id: 1 })
      .limit(boundedLimit)
      .lean();

    if (candidates.length === 0) {
      return { recovered: 0 };
    }

    const writeTime = getCurrentTime(now);
    const result = await model.updateMany(
      {
        _id: { $in: candidates.map((candidate) => candidate._id) },
        $or: [
          { status: "processing", leaseExpiresAt: { $lte: writeTime } },
          { status: "pending" },
        ],
        $expr: { $gte: ["$attempts", "$maxAttempts"] },
      },
      {
        $set: {
          status: "failed",
          failedAt: writeTime,
          lastErrorCode: BACKGROUND_ERROR_CODES.MAX_ATTEMPTS_EXHAUSTED,
          lastError: "Attempt budget exhausted before completion.",
          ...clearLeaseFields(),
        },
      },
    );

    return { recovered: result?.modifiedCount ?? 0 };
  }

  async function listFailed({ limit = 50, cursor } = {}) {
    const boundedLimit = Number.isInteger(limit)
      ? Math.min(Math.max(limit, 1), 200)
      : 50;
    const filter = { status: "failed" };

    if (cursor !== undefined && cursor !== null) {
      filter._id = { $lt: toObjectId(cursor, "cursor") };
    }

    return model.find(filter).sort({ _id: -1 }).limit(boundedLimit).lean();
  }

  async function countFailed() {
    return model.countDocuments({ status: "failed" });
  }

  return Object.freeze({
    claimNext,
    heartbeat,
    complete,
    failOrRetry,
    recoverExhausted,
    listFailed,
    countFailed,
  });
}
