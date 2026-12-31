// server/src/models/category.model.js
import mongoose from "mongoose";

export const CATEGORY_MODEL_NAME = "Category";
export const CATEGORY_COLLECTION_NAME = "categories";

export const categorySchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },
    slug: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      match: [/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug must be URL-friendly"],
      maxlength: 120,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 1000,
      default: "",
    },
    image: {
      type: String,
      trim: true,
      maxlength: 2048,
      default: null,
    },
    parentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: CATEGORY_MODEL_NAME,
      default: null,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    sortOrder: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "sortOrder must be an integer",
      },
      default: 0,
    },
  },
  {
    collection: CATEGORY_COLLECTION_NAME,
    strict: "throw",
    timestamps: true,
  },
);

categorySchema.index(
  { slug: 1 },
  { unique: true, name: "categories_slug_unique" },
);
categorySchema.index({ parentId: 1 }, { name: "categories_parent_id" });
categorySchema.index(
  { isActive: 1, sortOrder: 1, _id: 1 },
  { name: "categories_active_sort" },
);

const Category =
  mongoose.models[CATEGORY_MODEL_NAME] ??
  mongoose.model(CATEGORY_MODEL_NAME, categorySchema);

export { Category };
export default Category;
