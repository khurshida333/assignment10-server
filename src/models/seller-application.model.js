import mongoose from "mongoose";

export const SELLER_APPLICATION_MODEL_NAME = "SellerApplication";
export const SELLER_APPLICATION_COLLECTION_NAME = "seller_applications";

export const SELLER_APPLICATION_STATUSES = Object.freeze({
  PENDING: "pending",
  NEEDS_INFO: "needs_info",
  APPROVED: "approved",
  REJECTED: "rejected",
  ACTIVATED: "activated",
});

export const SELLER_APPLICATION_STATUS_VALUES = Object.freeze(
  Object.values(SELLER_APPLICATION_STATUSES),
);

const sellerAddressSchema = new mongoose.Schema(
  {
    street: { type: String, required: true, trim: true, maxlength: 160 },
    area: { type: String, trim: true, maxlength: 80, default: null },
    city: { type: String, required: true, trim: true, maxlength: 80 },
    district: { type: String, trim: true, maxlength: 80, default: null },
    postalCode: { type: String, trim: true, maxlength: 20, default: null },
    country: { type: String, trim: true, maxlength: 80, default: "Bangladesh" },
  },
  { _id: false, strict: "throw" },
);

export const sellerApplicationSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    businessName: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 140,
    },
    storeName: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 120,
    },
    storeSlug: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      maxlength: 140,
      match: [/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "storeSlug must be URL-friendly"],
    },
    phone: {
      type: String,
      required: true,
      trim: true,
      minlength: 6,
      maxlength: 30,
    },
    address: {
      type: sellerAddressSchema,
      required: true,
    },
    documentUrl: {
      type: String,
      trim: true,
      maxlength: 2048,
      default: null,
    },
    documentPublicId: {
      type: String,
      trim: true,
      maxlength: 512,
      default: null,
    },
    status: {
      type: String,
      enum: SELLER_APPLICATION_STATUS_VALUES,
      required: true,
      default: SELLER_APPLICATION_STATUSES.PENDING,
    },
    adminNote: {
      type: String,
      trim: true,
      maxlength: 1000,
      default: null,
    },
    approvedFeeAmount: {
      type: Number,
      default: null,
      min: 0,
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
    activatedAt: {
      type: Date,
      default: null,
    },
    createdStoreId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Store",
      default: null,
    },
  },
  {
    collection: SELLER_APPLICATION_COLLECTION_NAME,
    timestamps: true,
    strict: "throw",
  },
);

sellerApplicationSchema.index(
  { userId: 1, createdAt: -1 },
  { name: "seller_apps_user_created" },
);
sellerApplicationSchema.index(
  { status: 1, createdAt: -1 },
  { name: "seller_apps_status_created" },
);

const SellerApplication =
  mongoose.models[SELLER_APPLICATION_MODEL_NAME] ??
  mongoose.model(SELLER_APPLICATION_MODEL_NAME, sellerApplicationSchema);

export { SellerApplication };
export default SellerApplication;
