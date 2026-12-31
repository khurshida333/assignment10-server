// server/src/models/job-record.model.js
import mongoose from "mongoose";
import {
  BACKGROUND_TYPE_MAX_LENGTH,
  BACKGROUND_TYPE_PATTERN,
  DEFAULT_WORKER_OPTIONS,
  isSafePayload,
} from "../background/background-policy.js";

export const JOB_RECORD_MODEL_NAME = "JobRecord";
export const JOB_RECORD_COLLECTION_NAME = "jobRecords";

export const JOB_RECORD_STATUSES = Object.freeze([
  "pending",
  "processing",
  "completed",
  "failed",
]);

export const JOB_RECORD_STATUS_VALUES = JOB_RECORD_STATUSES;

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

export const jobRecordSchema = new mongoose.Schema(
  {
    jobType: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: BACKGROUND_TYPE_MAX_LENGTH,
      match: [
        BACKGROUND_TYPE_PATTERN,
        "jobType must be a lowercase dot/dash/underscore-separated type name",
      ],
      immutable: true,
    },
    referenceId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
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
        values: JOB_RECORD_STATUSES,
        message: "status must be pending, processing, completed, failed",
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
    scheduledAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    completedAt: {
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
    collection: JOB_RECORD_COLLECTION_NAME,
    strict: "throw",
    timestamps: true,
  },
);

jobRecordSchema.pre("validate", function validateJobRecordState() {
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
      "processing jobs require all lease fields to be set",
    );
  }

  if (this.status !== "processing" && nonNullLeaseCount !== 0) {
    this.invalidate(
      "leaseToken",
      "non-processing jobs must not have active lease fields",
    );
  }

  if (this.status === "completed" && this.completedAt == null) {
    this.invalidate("completedAt", "completedAt is required when completed");
  }

  if (this.status === "failed" && this.failedAt == null) {
    this.invalidate("failedAt", "failedAt is required when failed");
  }
});

jobRecordSchema.index(
  { status: 1, scheduledAt: 1 },
  { name: "job_records_status_scheduled" },
);
jobRecordSchema.index(
  { jobType: 1, referenceId: 1 },
  { name: "job_records_type_reference" },
);
jobRecordSchema.index(
  { status: 1, leaseExpiresAt: 1 },
  { name: "job_records_status_lease_expiry" },
);
jobRecordSchema.index(
  { deduplicationKey: 1 },
  {
    unique: true,
    sparse: true,
    name: "job_records_deduplication_key_unique",
  },
);

const JobRecord =
  mongoose.models[JOB_RECORD_MODEL_NAME] ??
  mongoose.model(JOB_RECORD_MODEL_NAME, jobRecordSchema);

export { JobRecord };
export default JobRecord;
