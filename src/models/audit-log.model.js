// server/src/models/audit-log.model.js
import mongoose from "mongoose";

export const AUDIT_LOG_MODEL_NAME = "AuditLog";
export const AUDIT_LOG_COLLECTION_NAME = "auditLogs";

export const AUDIT_ACTOR_TYPES = Object.freeze({
  SYSTEM: "system",
  USER: "user",
});

export const AUDIT_ACTOR_TYPE_VALUES = Object.freeze(
  Object.values(AUDIT_ACTOR_TYPES),
);

export const AUDIT_METADATA_ALLOWED_KEYS = Object.freeze([
  "previousStatus",
  "newStatus",
  "previousRole",
  "newRole",
  "roles",
  "decision",
  "reason",
  "note",
  "outcome",
  "changedFields",
  "sellerApplicationId",
  "storeId",
  "paymentId",
  "onboardingFeeAmount",
  "previousOnboardingFeeAmount",
  "newOnboardingFeeAmount",
  "previousAmount",
  "newAmount",
  "currency",
  "provider",
]);

const ALLOWED_METADATA_KEY_SET = new Set(AUDIT_METADATA_ALLOWED_KEYS);
const SENSITIVE_KEY_PATTERN =
  /(password|passwd|pwd|token|secret|hash|authorization|cookie|credential|api[-_]?key|private[-_]?key)/i;
const CREDENTIAL_VALUE_PATTERNS = Object.freeze([
  /^\$argon2(?:id|i|d)\$/i,
  /^\$2[aby]\$\d{2}\$/,
  /^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/,
  /^[a-f0-9]{64}$/i,
  /^Bearer\s+\S+$/i,
]);
const MAX_METADATA_KEYS = 25;
const MAX_METADATA_STRING_LENGTH = 500;
const MAX_METADATA_ARRAY_LENGTH = 25;
const MAX_METADATA_ARRAY_STRING_LENGTH = 200;

const AUDIT_MUTATION_QUERY_OPERATIONS = Object.freeze([
  "updateOne",
  "updateMany",
  "replaceOne",
  "findOneAndUpdate",
  "findOneAndReplace",
  "deleteOne",
  "deleteMany",
  "findOneAndDelete",
  "remove",
]);

export class AuditLogAppendOnlyError extends Error {
  constructor() {
    super(
      "Audit log records are append-only and cannot be modified or deleted.",
    );
    this.name = "AuditLogAppendOnlyError";
    this.code = "AUDIT_LOG_APPEND_ONLY";
  }
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isSafePrimitive(value, maxStringLength) {
  if (value === null || typeof value === "boolean") {
    return true;
  }

  if (typeof value === "number") {
    return Number.isFinite(value);
  }

  if (typeof value !== "string" || value.length > maxStringLength) {
    return false;
  }

  return !CREDENTIAL_VALUE_PATTERNS.some((pattern) => pattern.test(value));
}

function isSafeMetadataValue(value) {
  if (isSafePrimitive(value, MAX_METADATA_STRING_LENGTH)) {
    return true;
  }

  return (
    Array.isArray(value) &&
    value.length <= MAX_METADATA_ARRAY_LENGTH &&
    value.every((item) =>
      isSafePrimitive(item, MAX_METADATA_ARRAY_STRING_LENGTH),
    )
  );
}

export function isValidAuditMetadata(metadata) {
  if (!isPlainObject(metadata)) {
    return false;
  }

  const keys = Object.keys(metadata);
  if (keys.length > MAX_METADATA_KEYS) {
    return false;
  }

  return keys.every(
    (key) =>
      ALLOWED_METADATA_KEY_SET.has(key) &&
      !SENSITIVE_KEY_PATTERN.test(key) &&
      isSafeMetadataValue(metadata[key]),
  );
}

export const auditLogSchema = new mongoose.Schema(
  {
    actorType: {
      type: String,
      required: true,
      enum: {
        values: AUDIT_ACTOR_TYPE_VALUES,
        message: "actorType must be system or user",
      },
    },
    actorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    action: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 120,
    },
    targetType: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 80,
    },
    targetId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
    },
    requestId: {
      type: String,
      trim: true,
      maxlength: 128,
    },
    ipAddress: {
      type: String,
      trim: true,
      maxlength: 64,
    },
  },
  {
    collection: AUDIT_LOG_COLLECTION_NAME,
    strict: "throw",
    timestamps: { createdAt: true, updatedAt: false },
  },
);

auditLogSchema.pre("validate", function validateAuditLog() {
  if (this.actorType === AUDIT_ACTOR_TYPES.USER && this.actorId == null) {
    this.invalidate("actorId", "actorId is required when actorType is user");
  }

  if (this.actorType === AUDIT_ACTOR_TYPES.SYSTEM && this.actorId != null) {
    this.invalidate(
      "actorId",
      "actorId must be empty when actorType is system",
    );
  }

  if (!isValidAuditMetadata(this.metadata)) {
    this.invalidate(
      "metadata",
      "metadata must be a plain object with allowlisted non-sensitive keys and safe primitive values",
    );
  }
});

for (const operation of AUDIT_MUTATION_QUERY_OPERATIONS) {
  auditLogSchema.pre(operation, function rejectAuditLogMutation() {
    throw new AuditLogAppendOnlyError();
  });
}

auditLogSchema.pre("save", function rejectAuditLogResave() {
  if (!this.isNew) {
    throw new AuditLogAppendOnlyError();
  }
});

auditLogSchema.pre(
  "updateOne",
  { document: true, query: false },
  function rejectAuditLogDocumentUpdate() {
    throw new AuditLogAppendOnlyError();
  },
);

auditLogSchema.pre(
  "deleteOne",
  { document: true, query: false },
  function rejectAuditLogDocumentDelete() {
    throw new AuditLogAppendOnlyError();
  },
);

auditLogSchema.pre("bulkWrite", function rejectAuditLogBulkWrite() {
  throw new AuditLogAppendOnlyError();
});

auditLogSchema.index(
  { actorType: 1, actorId: 1, createdAt: -1 },
  { name: "audit_logs_actor_time" },
);
auditLogSchema.index(
  { targetType: 1, targetId: 1, createdAt: -1 },
  { name: "audit_logs_target_time" },
);
auditLogSchema.index(
  { action: 1, createdAt: -1 },
  { name: "audit_logs_action_time" },
);

const AuditLog =
  mongoose.models[AUDIT_LOG_MODEL_NAME] ??
  mongoose.model(AUDIT_LOG_MODEL_NAME, auditLogSchema);

export { AuditLog };
export default AuditLog;
