// server/src/models/coupon.model.js
import mongoose from "mongoose";

export const COUPON_MODEL_NAME = "Coupon";
export const COUPON_COLLECTION_NAME = "coupons";

export const COUPON_DISCOUNT_TYPES = Object.freeze({
  PERCENTAGE: "percentage",
  FIXED_AMOUNT: "fixed_amount",
});

export const COUPON_DISCOUNT_TYPE_VALUES = Object.freeze(
  Object.values(COUPON_DISCOUNT_TYPES),
);

export function normalizeCouponCode(value) {
  return typeof value === "string" ? value.trim().toUpperCase() : value;
}

export const couponSchema = new mongoose.Schema(
  {
    code: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      set: normalizeCouponCode,
      minlength: 3,
      maxlength: 40,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 240,
      default: "",
    },
    discountType: {
      type: String,
      enum: COUPON_DISCOUNT_TYPE_VALUES,
      required: true,
    },
    discountValue: {
      type: Number,
      required: true,
      min: 1,
    },
    maxDiscountAmount: {
      type: Number,
      default: null,
      min: 1,
    },
    minSubtotal: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    usageLimit: {
      type: Number,
      default: null,
      min: 1,
    },
    usedCount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    perUserLimit: {
      type: Number,
      required: true,
      default: 1,
      min: 1,
    },
    startsAt: {
      type: Date,
      default: null,
    },
    expiresAt: {
      type: Date,
      default: null,
    },
    isActive: {
      type: Boolean,
      required: true,
      default: true,
    },
  },
  {
    collection: COUPON_COLLECTION_NAME,
    timestamps: true,
  },
);

couponSchema.index({ code: 1 }, { unique: true, name: "coupons_code_unique" });
couponSchema.index(
  { isActive: 1, expiresAt: 1 },
  { name: "coupons_active_expiry" },
);

const Coupon =
  mongoose.models[COUPON_MODEL_NAME] ??
  mongoose.model(COUPON_MODEL_NAME, couponSchema);

export { Coupon };
export default Coupon;
