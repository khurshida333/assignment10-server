// server/src/models/outbox-event.model.js
import mongoose from "mongoose";
import {
  BACKGROUND_TYPE_MAX_LENGTH,
  BACKGROUND_TYPE_PATTERN,
  DEFAULT_WORKER_OPTIONS,
  isSafePayload,
} from "../background/background-policy.js";

export const OUTBOX_EVENT_MODEL_NAME = "OutboxEvent";
export const OUTBOX_EVENT_COLLECTION_NAME = "outboxEvents";

export const OUTBOX_EVENT_STATUSES = Object.freeze([
  "pending",
  "processing",
  "published",
  "failed",
]);

export const OUTBOX_EVENT_STATUS_VALUES = OUTBOX_EVENT_STATUSES;

const integerValidator = {
  validator: Number.isInteger,
  message: "{PATH} must be an integer",
};

function normalizeDeduplicationKey(value) {
  if (value === null || value === undefined) {
    return undefined;
  }

  return typeof value === "string" ? value.trim() : value;
}

export const outboxEventSchema = new mongoose.Schema(
  {
    eventType: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: BACKGROUND_TYPE_MAX_LENGTH,
      match: [
        BACKGROUND_TYPE_PATTERN,
        "eventType must be a lowercase dot/dash/underscore-separated type name",
      ],
      immutable: true,
    },
    aggregateType: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 80,
      immutable: true,
    },
    aggregateId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      immutable: true,
    },
    payload: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
      immutable: true,
      validate: {
        validator: isSafePayload,
        message: "payload must be a safe, bounded plain JSON object",
      },
    },
    status: {
      type: String,
      required: true,
      enum: {
        values: OUTBOX_EVENT_STATUSES,
        message: "status must be pending, processing, published, or failed",
      },
      default: "pending",
    },
    attempts: {
      type: Number,
      required: true,
      min: 0,
      validate: integerValidator,
      default: 0,
    },
    maxAttempts: {
      type: Number,
      required: true,
      min: 1,
      max: 100,
      validate: integerValidator,
      default: DEFAULT_WORKER_OPTIONS.maxAttempts,
    },
    nextAttemptAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    publishedAt: {
      type: Date,
      default: null,
    },
    failedAt: {
      type: Date,
      default: null,
    },
    lastError: {
      type: String,
      default: null,
      maxlength: 500,
    },
    lastErrorCode: {
      type: String,
      default: null,
      maxlength: 80,
    },
    lockedBy: {
      type: String,
      default: null,
      maxlength: 200,
    },
    lockedAt: {
      type: Date,
      default: null,
    },
    leaseExpiresAt: {
      type: Date,
      default: null,
    },
    leaseToken: {
      type: String,
      default: null,
      maxlength: 64,
    },
    deduplicationKey: {
      type: String,
      default: undefined,
      set: normalizeDeduplicationKey,
      minlength: 1,
      maxlength: 200,
      immutable: true,
    },
  },
  {
    collection: OUTBOX_EVENT_COLLECTION_NAME,
    strict: "throw",
    timestamps: true,
  },
);

outboxEventSchema.pre("validate", function validateOutboxEventState() {
  const leaseFields = [
    this.lockedBy,
    this.lockedAt,
    this.leaseExpiresAt,
    this.leaseToken,
  ];
  const nonNullLeaseCount = leaseFields.filter(
    (value) => value !== null && value !== undefined,
  ).length;

  if (this.status === "processing" && nonNullLeaseCount !== 4) {
    this.invalidate(
      "leaseToken",
      "processing outbox events require all lease fields to be set",
    );
  }

  if (this.status !== "processing" && nonNullLeaseCount !== 0) {
    this.invalidate(
      "leaseToken",
      "non-processing outbox events must not have active lease fields",
    );
  }

  if (this.status === "published" && this.publishedAt == null) {
    this.invalidate("publishedAt", "publishedAt is required when published");
  }

  if (this.status === "failed" && this.failedAt == null) {
    this.invalidate("failedAt", "failedAt is required when failed");
  }
});

outboxEventSchema.index(
  { status: 1, nextAttemptAt: 1 },
  { name: "outbox_events_status_next_attempt" },
);
outboxEventSchema.index(
  { aggregateType: 1, aggregateId: 1 },
  { name: "outbox_events_aggregate" },
);
outboxEventSchema.index(
  { status: 1, leaseExpiresAt: 1 },
  { name: "outbox_events_status_lease_expiry" },
);
outboxEventSchema.index(
  { deduplicationKey: 1 },
  {
    unique: true,
    sparse: true,
    name: "outbox_events_deduplication_key_unique",
  },
);

const OutboxEvent =
  mongoose.models[OUTBOX_EVENT_MODEL_NAME] ??
  mongoose.model(OUTBOX_EVENT_MODEL_NAME, outboxEventSchema);

export { OutboxEvent };
export default OutboxEvent;
