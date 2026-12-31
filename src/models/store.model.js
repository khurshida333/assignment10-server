// server/src/models/store.model.js
import mongoose from "mongoose";

export const STORE_MODEL_NAME = "Store";
export const STORE_COLLECTION_NAME = "stores";

export const STORE_STATUSES = Object.freeze({
  PENDING: "pending",
  ACTIVE: "active",
  INACTIVE: "inactive",
});

export const STORE_STATUS_VALUES = Object.freeze(Object.values(STORE_STATUSES));

const addressSchema = new mongoose.Schema(
  {
    street: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 160,
    },
    area: {
      type: String,
      trim: true,
      maxlength: 80,
      default: null,
    },
    city: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 80,
    },
    district: {
      type: String,
      trim: true,
      maxlength: 80,
      default: null,
    },
    postalCode: {
      type: String,
      trim: true,
      maxlength: 20,
      default: null,
    },
    country: {
      type: String,
      trim: true,
      maxlength: 80,
      default: "Bangladesh",
    },
  },
  {
    _id: false,
    strict: "throw",
  },
);

function normalizeSellerApplicationId(value) {
  if (value === null || value === undefined || value === "") {
    return undefined;
  }
  return value;
}

export const storeSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 120,
    },
    slug: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      match: [/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug must be URL-friendly"],
      maxlength: 140,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 2000,
      default: "",
    },
    logoUrl: {
      type: String,
      trim: true,
      maxlength: 2048,
      default: null,
    },
    bannerUrl: {
      type: String,
      trim: true,
      maxlength: 2048,
      default: null,
    },
    phone: {
      type: String,
      trim: true,
      maxlength: 30,
      default: null,
    },
    email: {
      type: String,
      trim: true,
      maxlength: 254,
      default: null,
    },
    address: {
      type: addressSchema,
      required: true,
    },
    managerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    sellerApplicationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SellerApplication",
      default: undefined,
      set: normalizeSellerApplicationId,
    },
    status: {
      type: String,
      enum: {
        values: STORE_STATUS_VALUES,
        message: "status must be pending, active, or inactive",
      },
      default: STORE_STATUSES.PENDING,
    },
  },
  {
    collection: STORE_COLLECTION_NAME,
    strict: "throw",
    timestamps: true,
  },
);

storeSchema.index({ slug: 1 }, { unique: true, name: "stores_slug_unique" });
storeSchema.index(
  { sellerApplicationId: 1 },
  { unique: true, sparse: true, name: "stores_seller_application_unique" },
);
storeSchema.index({ managerId: 1 }, { name: "stores_manager_id" });
storeSchema.index(
  { status: 1, name: 1, _id: 1 },
  { name: "stores_status_name" },
);

storeSchema.pre("validate", function validateStoreStatus() {
  if (this.status === STORE_STATUSES.ACTIVE && this.managerId == null) {
    this.invalidate("managerId", "active store requires an assigned managerId");
  }
});

const Store =
  mongoose.models[STORE_MODEL_NAME] ??
  mongoose.model(STORE_MODEL_NAME, storeSchema);

export { Store };
export default Store;
