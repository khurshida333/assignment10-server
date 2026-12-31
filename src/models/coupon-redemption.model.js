// server/src/models/coupon-redemption.model.js
import mongoose from "mongoose";

export const COUPON_REDEMPTION_MODEL_NAME = "CouponRedemption";
export const COUPON_REDEMPTION_COLLECTION_NAME = "coupon_redemptions";

export const COUPON_REDEMPTION_STATUSES = Object.freeze({
  RESERVED: "reserved",
  REDEEMED: "redeemed",
  RELEASED: "released",
});

export const COUPON_REDEMPTION_STATUS_VALUES = Object.freeze(
  Object.values(COUPON_REDEMPTION_STATUSES),
);

export const couponRedemptionSchema = new mongoose.Schema(
  {
    couponId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Coupon",
      required: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    checkoutId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Checkout",
      required: true,
    },
    discountAmount: {
      type: Number,
      required: true,
      min: 0,
    },
    status: {
      type: String,
      enum: COUPON_REDEMPTION_STATUS_VALUES,
      required: true,
      default: COUPON_REDEMPTION_STATUSES.RESERVED,
    },
    releasedAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: COUPON_REDEMPTION_COLLECTION_NAME,
    timestamps: true,
  },
);

couponRedemptionSchema.index(
  { couponId: 1, userId: 1, status: 1 },
  { name: "coupon_redemptions_coupon_user_status" },
);
couponRedemptionSchema.index(
  { checkoutId: 1 },
  { name: "coupon_redemptions_checkout" },
);

const CouponRedemption =
  mongoose.models[COUPON_REDEMPTION_MODEL_NAME] ??
  mongoose.model(COUPON_REDEMPTION_MODEL_NAME, couponRedemptionSchema);

export { CouponRedemption };
export default CouponRedemption;
