// server/src/services/outbox.service.js
import {
  assertValidBackgroundType,
  assertSafePayload,
} from "../background/background-policy.js";
import {
  createLeaseQueue,
  getCurrentTime,
  isDuplicateKeyError,
  normalizeDedupKey,
  normalizeMaxAttempts,
  toDateValue,
  toObjectId,
} from "../background/lease-queue.js";
import {
  OUTBOX_EVENT_MODEL_NAME,
  OutboxEvent,
} from "../models/outbox-event.model.js";

export class OutboxTransactionRequiredError extends Error {
  constructor() {
    super(
      "Outbox events must be enqueued inside an active MongoDB transaction session.",
    );
    this.name = "OutboxTransactionRequiredError";
    this.code = "OUTBOX_TRANSACTION_REQUIRED";
  }
}

export class OutboxDeduplicationConflictError extends Error {
  constructor() {
    super(
      "deduplicationKey is already associated with a different outbox event.",
    );
    this.name = "OutboxDeduplicationConflictError";
    this.code = "OUTBOX_DEDUPLICATION_CONFLICT";
  }
}

function isInTransaction(session) {
  return Boolean(
    session &&
    typeof session.inTransaction === "function" &&
    session.inTransaction(),
  );
}

export function createOutboxService({
  now = () => new Date(),
  random = Math.random,
  model = OutboxEvent,
  baseDelayMs,
  maxBackoffMs,
} = {}) {
  const leaseQueue = createLeaseQueue({
    model,
    dueField: "nextAttemptAt",
    completedStatus: "published",
    completedAtField: "publishedAt",
    now,
    random,
    ...(baseDelayMs !== undefined ? { baseDelayMs } : {}),
    ...(maxBackoffMs !== undefined ? { maxBackoffMs } : {}),
  });

  async function findOutboxByDeduplicationKey(deduplicationKey) {
    const normalizedKey = normalizeDedupKey(deduplicationKey);
    if (normalizedKey === undefined) {
      return null;
    }

    return model.findOne({ deduplicationKey: normalizedKey }).lean();
  }

  async function enqueueOutboxEvent(
    {
      eventType,
      aggregateType,
      aggregateId,
      payload = {},
      deduplicationKey,
      nextAttemptAt,
      maxAttempts,
    } = {},
    { session, requireTransaction = true } = {},
  ) {
    const inTransaction = isInTransaction(session);

    if (requireTransaction && !inTransaction) {
      throw new OutboxTransactionRequiredError();
    }

    const normalizedEventType = assertValidBackgroundType(
      eventType,
      "eventType",
    );
    if (typeof aggregateType !== "string") {
      throw new TypeError("aggregateType is required.");
    }
    const normalizedAggregateType = aggregateType.trim();
    if (
      normalizedAggregateType.length < 1 ||
      normalizedAggregateType.length > 80
    ) {
      throw new TypeError("aggregateType must be between 1 and 80 characters.");
    }

    const aggregateObjectId = toObjectId(aggregateId, "aggregateId");
    assertSafePayload(payload);

    const normalizedDedupKey = normalizeDedupKey(deduplicationKey);
    const normalizedNextAttemptAt =
      nextAttemptAt === undefined || nextAttemptAt === null
        ? getCurrentTime(now)
        : toDateValue(nextAttemptAt, "nextAttemptAt");
    const normalizedMaxAttempts = normalizeMaxAttempts(maxAttempts);

    const document = {
      eventType: normalizedEventType,
      aggregateType: normalizedAggregateType,
      aggregateId: aggregateObjectId,
      payload,
      status: "pending",
      attempts: 0,
      maxAttempts: normalizedMaxAttempts,
      nextAttemptAt: normalizedNextAttemptAt,
      publishedAt: null,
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
      return created.toObject();
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }

      // A duplicate key inside a MongoDB transaction aborts the transaction.
      // Never catch it and keep using the same session; let the caller abort.
      if (inTransaction) {
        throw error;
      }

      if (normalizedDedupKey !== undefined) {
        const existing = await findOutboxByDeduplicationKey(normalizedDedupKey);

        if (
          existing &&
          existing.eventType === normalizedEventType &&
          existing.aggregateType === normalizedAggregateType &&
          String(existing.aggregateId) === String(aggregateObjectId)
        ) {
          return existing;
        }

        throw new OutboxDeduplicationConflictError();
      }

      throw error;
    }
  }

  return Object.freeze({
    modelName: model.modelName || OUTBOX_EVENT_MODEL_NAME,
    enqueueOutboxEvent,
    claimNextOutboxEvent: leaseQueue.claimNext,
    heartbeatOutboxLease: leaseQueue.heartbeat,
    completeOutboxEvent: leaseQueue.complete,
    failOrRetryOutboxEvent: leaseQueue.failOrRetry,
    recoverExhaustedOutboxEvents: leaseQueue.recoverExhausted,
    listFailedOutboxEvents: leaseQueue.listFailed,
    countFailedOutboxEvents: leaseQueue.countFailed,
    findOutboxByDeduplicationKey,
    findByDeduplicationKey: findOutboxByDeduplicationKey,
  });
}
