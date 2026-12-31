// server/src/models/payment.model.js
import mongoose from "mongoose";
import { CHECKOUT_PAYMENT_METHODS } from "./checkout.model.js";

export const PAYMENT_COLLECTION_NAME = "payments";

export const PAYMENT_STATUSES = Object.freeze([
  "initiated",
  "pending",
  "paid",
  "failed",
  "cancelled",
  "refunded",
]);

export const paymentSchema = new mongoose.Schema(
  {
    checkoutId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Checkout",
      required: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    provider: {
      type: String,
      required: true,
      enum: CHECKOUT_PAYMENT_METHODS,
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
      enum: PAYMENT_STATUSES,
      default: "initiated",
    },
    gatewaySessionKey: {
      type: String,
      default: null,
    },
    gatewayUrl: {
      type: String,
      default: null,
    },
    valId: {
      type: String,
      default: null,
    },
    bankTranId: {
      type: String,
      default: null,
    },
    cardType: {
      type: String,
      default: null,
    },
    failureReason: {
      type: String,
      default: null,
    },
    paidAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: PAYMENT_COLLECTION_NAME,
    timestamps: true,
    strict: "throw",
  },
);

paymentSchema.index(
  { tranId: 1 },
  { unique: true, name: "payments_tran_id_unique" },
);
paymentSchema.index(
  { checkoutId: 1, createdAt: -1 },
  { name: "payments_checkout_created" },
);

export const Payment =
  mongoose.models.Payment ?? mongoose.model("Payment", paymentSchema);
export default Payment;
