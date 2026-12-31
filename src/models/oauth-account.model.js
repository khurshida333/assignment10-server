// server/src/models/oauth-account.model.js
import mongoose from "mongoose";

export const OAUTH_ACCOUNT_MODEL_NAME = "OAuthAccount";
export const OAUTH_ACCOUNT_COLLECTION_NAME = "oauthAccounts";

export const OAUTH_PROVIDERS = Object.freeze({
  GOOGLE: "google",
});

export const OAUTH_PROVIDER_VALUES = Object.freeze(
  Object.values(OAUTH_PROVIDERS),
);

export const oauthAccountSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    provider: {
      type: String,
      required: true,
      enum: {
        values: OAUTH_PROVIDER_VALUES,
        message: "provider must be google",
      },
    },
    providerAccountId: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 255,
    },
  },
  {
    collection: OAUTH_ACCOUNT_COLLECTION_NAME,
    timestamps: true,
  },
);

oauthAccountSchema.index(
  { provider: 1, providerAccountId: 1 },
  { unique: true, name: "oauth_accounts_provider_account_unique" },
);
oauthAccountSchema.index(
  { provider: 1, userId: 1 },
  { unique: true, name: "oauth_accounts_provider_user_unique" },
);
oauthAccountSchema.index({ userId: 1 }, { name: "oauth_accounts_user_id" });

const OAuthAccount =
  mongoose.models[OAUTH_ACCOUNT_MODEL_NAME] ??
  mongoose.model(OAUTH_ACCOUNT_MODEL_NAME, oauthAccountSchema);

export { OAuthAccount };
export default OAuthAccount;
