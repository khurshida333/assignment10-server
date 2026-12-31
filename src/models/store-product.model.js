// server/src/models/store-product.model.js
import mongoose from "mongoose";

export const STORE_PRODUCT_MODEL_NAME = "StoreProduct";
export const STORE_PRODUCT_COLLECTION_NAME = "storeProducts";

export const STORE_PRODUCT_STATUSES = Object.freeze({
  ACTIVE: "active",
  INACTIVE: "inactive",
});

export const STORE_PRODUCT_STATUS_VALUES = Object.freeze(
  Object.values(STORE_PRODUCT_STATUSES),
);

function normalizeSku(value) {
  if (value === null || value === undefined) {
    return null;
  }
  const trimmed = String(value).trim();
  return trimmed === "" ? null : trimmed;
}

export const storeProductSchema = new mongoose.Schema(
  {
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
      immutable: true,
    },
    storeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Store",
      required: true,
      immutable: true,
    },
    sku: {
      type: String,
      trim: true,
      maxlength: 64,
      default: null,
      set: normalizeSku,
    },
    regularPrice: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: "regularPrice must be an integer (poisha)",
      },
    },
    discountedPrice: {
      type: Number,
      min: 1,
      default: null,
      validate: {
        validator(val) {
          if (val === null || val === undefined) return true;
          return Number.isInteger(val) && val > 0;
        },
        message: "discountedPrice must be a positive integer (poisha)",
      },
    },
    stockOnHand: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "stockOnHand must be an integer",
      },
      default: 0,
    },
    reservedStock: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "reservedStock must be an integer",
      },
      default: 0,
    },
    status: {
      type: String,
      enum: {
        values: STORE_PRODUCT_STATUS_VALUES,
        message: "status must be active or inactive",
      },
      default: STORE_PRODUCT_STATUSES.ACTIVE,
    },
    isFeatured: {
      type: Boolean,
      default: false,
    },
  },
  {
    collection: STORE_PRODUCT_COLLECTION_NAME,
    strict: "throw",
    timestamps: true,
  },
);

storeProductSchema.index(
  { productId: 1, storeId: 1 },
  { unique: true, name: "store_products_product_store_unique" },
);
storeProductSchema.index(
  { storeId: 1, sku: 1 },
  {
    unique: true,
    partialFilterExpression: { sku: { $type: "string" } },
    name: "store_products_sku_partial_unique",
  },
);
storeProductSchema.index(
  { storeId: 1, status: 1 },
  { name: "store_products_store_status" },
);
storeProductSchema.index(
  { productId: 1, status: 1 },
  { name: "store_products_product_status" },
);
storeProductSchema.index(
  { isFeatured: 1, status: 1 },
  { name: "store_products_featured_status" },
);

storeProductSchema.pre("validate", function validateStoreProductRules() {
  if (
    this.discountedPrice !== null &&
    this.discountedPrice !== undefined &&
    this.regularPrice !== undefined
  ) {
    if (this.discountedPrice >= this.regularPrice) {
      this.invalidate(
        "discountedPrice",
        "discountedPrice must be strictly less than regularPrice",
      );
    }
  }

  if (
    this.reservedStock !== undefined &&
    this.stockOnHand !== undefined &&
    this.reservedStock > this.stockOnHand
  ) {
    this.invalidate(
      "reservedStock",
      "reservedStock must not exceed stockOnHand",
    );
  }
});

const StoreProduct =
  mongoose.models[STORE_PRODUCT_MODEL_NAME] ??
  mongoose.model(STORE_PRODUCT_MODEL_NAME, storeProductSchema);

export { StoreProduct };
export default StoreProduct;
