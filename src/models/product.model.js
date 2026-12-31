// server/src/models/product.model.js
import mongoose from "mongoose";

export const PRODUCT_MODEL_NAME = "Product";
export const PRODUCT_COLLECTION_NAME = "products";

export const PRODUCT_UNITS = Object.freeze({
  KG: "kg",
  G: "g",
  LITRE: "litre",
  ML: "ml",
  PIECE: "piece",
});

export const PRODUCT_UNIT_VALUES = Object.freeze(Object.values(PRODUCT_UNITS));

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validateAttributes(attributes) {
  if (!isPlainObject(attributes)) {
    return false;
  }
  const keys = Object.keys(attributes);
  if (keys.length > 30) {
    return false;
  }

  const keyPattern = /^[a-zA-Z][a-zA-Z0-9_]{0,49}$/;
  for (const key of keys) {
    if (!keyPattern.test(key) || key.includes("$") || key.includes(".")) {
      return false;
    }
    const val = attributes[key];
    if (
      val !== null &&
      typeof val !== "string" &&
      typeof val !== "number" &&
      typeof val !== "boolean"
    ) {
      return false;
    }
    if (typeof val === "string" && val.length > 100) {
      return false;
    }
    if (typeof val === "number" && !Number.isFinite(val)) {
      return false;
    }
  }

  return true;
}

export const productSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 160,
    },
    slug: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      match: [/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug must be URL-friendly"],
      maxlength: 180,
    },
    brand: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 100,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 4000,
      default: "",
    },
    categoryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Category",
      required: true,
    },
    unit: {
      type: String,
      required: true,
      enum: {
        values: PRODUCT_UNIT_VALUES,
        message: "unit must be kg, g, litre, ml, or piece",
      },
    },
    baseQuantity: {
      type: Number,
      required: true,
      min: 0.000001,
      validate: {
        validator(val) {
          if (!Number.isFinite(val) || val <= 0) return false;
          if (this.unit === PRODUCT_UNITS.PIECE && !Number.isInteger(val)) {
            return false;
          }
          return true;
        },
        message: "baseQuantity must be positive and integer when unit is piece",
      },
    },
    images: {
      type: [
        {
          type: String,
          trim: true,
          maxlength: 2048,
        },
      ],
      default: [],
      validate: {
        validator(arr) {
          return Array.isArray(arr) && arr.length <= 8;
        },
        message: "Product may have at most 8 images",
      },
    },
    comparisonGroupId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: PRODUCT_MODEL_NAME,
      default: null,
    },
    attributes: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
      validate: {
        validator: validateAttributes,
        message:
          "attributes must be a flat plain object with valid keys and primitive values",
      },
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    collection: PRODUCT_COLLECTION_NAME,
    strict: "throw",
    timestamps: true,
  },
);

productSchema.index(
  { slug: 1 },
  { unique: true, name: "products_slug_unique" },
);
productSchema.index(
  { categoryId: 1, isActive: 1, _id: 1 },
  { name: "products_category_active" },
);
productSchema.index(
  { comparisonGroupId: 1, isActive: 1 },
  { name: "products_comparison_group_active" },
);
productSchema.index({ brand: 1 }, { name: "products_brand" });
productSchema.index(
  { name: "text", brand: "text", description: "text" },
  { name: "products_text_search" },
);

const Product =
  mongoose.models[PRODUCT_MODEL_NAME] ??
  mongoose.model(PRODUCT_MODEL_NAME, productSchema);

export { Product };
export default Product;
