//server/src/models/review.model.js
import mongoose from "mongoose";

export const REVIEW_MODEL_NAME = "Review";
export const REVIEW_COLLECTION_NAME = "reviews";

export const reviewSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
      index: true,
    },
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      default: null,
    },
    rating: {
      type: Number,
      required: true,
      min: 1,
      max: 5,
      validate: Number.isSafeInteger,
    },
    comment: {
      type: String,
      trim: true,
      maxlength: 1200,
      default: "",
    },
    isVerifiedPurchase: {
      type: Boolean,
      default: false,
    },
  },
  {
    collection: REVIEW_COLLECTION_NAME,
    timestamps: true,
    strict: "throw",
  },
);

reviewSchema.index(
  { userId: 1, productId: 1 },
  { unique: true, name: "reviews_user_product_unique" },
);

const Review =
  mongoose.models[REVIEW_MODEL_NAME] ??
  mongoose.model(REVIEW_MODEL_NAME, reviewSchema);

export { Review };
export default Review;
