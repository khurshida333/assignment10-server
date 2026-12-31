// server/src/models/auth-session.model.js
import mongoose from "mongoose";

export const AUTH_SESSION_MODEL_NAME = "AuthSession";
export const AUTH_SESSION_COLLECTION_NAME = "authSessions";

export const AUTH_SESSION_REVOCATION_REASONS = Object.freeze([
  "rotated",
  "logout",
  "logout_all",
  "reuse",
  "account_disabled",
]);

export const REFRESH_TOKEN_HASH_PATTERN = /^[a-f0-9]{64}$/;

export const authSessionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    tokenFamilyId: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 128,
    },
    refreshTokenHash: {
      type: String,
      required: true,
      match: [
        REFRESH_TOKEN_HASH_PATTERN,
        "refreshTokenHash must be a 64-character lowercase SHA-256 hex digest",
      ],
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    revokedReason: {
      type: String,
      enum: {
        values: AUTH_SESSION_REVOCATION_REASONS,
        message:
          "revokedReason must be rotated, logout, logout_all, reuse, or account_disabled",
      },
      default: null,
    },
    replacedBySessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "AuthSession",
      default: null,
    },
    userAgent: {
      type: String,
      trim: true,
      maxlength: 1024,
    },
    ipAddress: {
      type: String,
      trim: true,
      maxlength: 64,
    },
    lastUsedAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: AUTH_SESSION_COLLECTION_NAME,
    timestamps: true,
  },
);

authSessionSchema.pre("validate", function validateRevocationState() {
  const hasRevokedAt = this.revokedAt !== null && this.revokedAt !== undefined;
  const hasRevokedReason =
    this.revokedReason !== null && this.revokedReason !== undefined;

  if (hasRevokedAt && !hasRevokedReason) {
    this.invalidate(
      "revokedReason",
      "revokedReason is required when revokedAt is set",
    );
  }

  if (!hasRevokedAt && hasRevokedReason) {
    this.invalidate(
      "revokedAt",
      "revokedAt is required when revokedReason is set",
    );
  }
});

authSessionSchema.index(
  { refreshTokenHash: 1 },
  { unique: true, name: "auth_sessions_refresh_token_hash_unique" },
);
authSessionSchema.index({ userId: 1 }, { name: "auth_sessions_user_id" });
authSessionSchema.index(
  { tokenFamilyId: 1 },
  { name: "auth_sessions_token_family_id" },
);
authSessionSchema.index(
  { tokenFamilyId: 1, revokedAt: 1, expiresAt: 1 },
  { name: "auth_sessions_family_revocation_expiry" },
);
authSessionSchema.index(
  { expiresAt: 1 },
  { expireAfterSeconds: 0, name: "auth_sessions_expires_at_ttl" },
);

const AuthSession =
  mongoose.models[AUTH_SESSION_MODEL_NAME] ??
  mongoose.model(AUTH_SESSION_MODEL_NAME, authSessionSchema);

export { AuthSession };
export default AuthSession;
