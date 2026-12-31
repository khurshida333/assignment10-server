import mongoose from "mongoose";

export const SELLER_ONBOARDING_PAYMENT_MODEL_NAME = "SellerOnboardingPayment";
export const SELLER_ONBOARDING_PAYMENT_COLLECTION_NAME =
  "seller_onboarding_payments";

export const ONBOARDING_PAYMENT_STATUSES = Object.freeze({
  INITIATED: "initiated",
  PAID: "paid",
  FAILED: "failed",
  CANCELLED: "cancelled",
});

export const sellerOnboardingPaymentSchema = new mongoose.Schema(
  {
    applicationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SellerApplication",
      required: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    tranId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
    currency: {
      type: String,
      required: true,
      default: "BDT",
    },
    status: {
      type: String,
      required: true,
      enum: Object.values(ONBOARDING_PAYMENT_STATUSES),
      default: ONBOARDING_PAYMENT_STATUSES.INITIATED,
    },
    gatewayUrl: {
      type: String,
      default: null,
    },
    paidAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: SELLER_ONBOARDING_PAYMENT_COLLECTION_NAME,
    timestamps: true,
    strict: "throw",
  },
);

sellerOnboardingPaymentSchema.index(
  { tranId: 1 },
  { unique: true, name: "seller_onboarding_payments_tran_unique" },
);

const SellerOnboardingPayment =
  mongoose.models[SELLER_ONBOARDING_PAYMENT_MODEL_NAME] ??
  mongoose.model(
    SELLER_ONBOARDING_PAYMENT_MODEL_NAME,
    sellerOnboardingPaymentSchema,
  );

export { SellerOnboardingPayment };
export default SellerOnboardingPayment;
