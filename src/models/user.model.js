// server/src/models/user.model.js
import mongoose from "mongoose";
import {
  ACCOUNT_STATUSES,
  ACCOUNT_STATUS_VALUES,
  DEFAULT_PUBLIC_ROLES,
  ROLE_VALUES,
  isValidRoleSet,
} from "../shared/roles.js";

export const USER_MODEL_NAME = "User";
export const USER_COLLECTION_NAME = "users";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : value;
}

export const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 120,
    },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      set: normalizeEmail,
      maxlength: 254,
      match: [EMAIL_PATTERN, "email must be a valid email address"],
    },
    passwordHash: {
      type: String,
      required: false,
      select: false,
    },
    photoURL: {
      type: String,
      trim: true,
      maxlength: 2048,
      default: null,
    },
    phone: {
      type: String,
      trim: true,
      maxlength: 32,
      default: null,
    },
    roles: {
      type: [
        {
          type: String,
          enum: {
            values: ROLE_VALUES,
            message: "roles may only contain customer, store_manager, or admin",
          },
        },
      ],
      default: () => [...DEFAULT_PUBLIC_ROLES],
      validate: {
        validator: isValidRoleSet,
        message:
          "roles must be a non-empty unique list of supported roles, and store_manager requires customer",
      },
    },
    status: {
      type: String,
      enum: {
        values: ACCOUNT_STATUS_VALUES,
        message: "status must be active, inactive, or suspended",
      },
      default: ACCOUNT_STATUSES.ACTIVE,
    },
    emailVerifiedAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: USER_COLLECTION_NAME,
    timestamps: true,
  },
);

userSchema.index({ email: 1 }, { unique: true, name: "users_email_unique" });
userSchema.index({ roles: 1 }, { name: "users_roles" });
userSchema.index({ status: 1 }, { name: "users_status" });

const User =
  mongoose.models[USER_MODEL_NAME] ??
  mongoose.model(USER_MODEL_NAME, userSchema);

export { User };
export default User;
