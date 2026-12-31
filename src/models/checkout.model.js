// server/src/models/checkout.model.js
import mongoose from "mongoose";

export const CHECKOUT_COLLECTION_NAME = "checkouts";
export const CHECKOUT_STATUSES = Object.freeze([
  "pending",
  "confirmed",
  "partially_completed",
  "completed",
  "cancelled",
]);
export const CHECKOUT_PAYMENT_STATUSES = Object.freeze([
  "pending",
  "paid",
  "failed",
  "cancelled",
  "refunded",
  "partially_refunded",
]);
export const CHECKOUT_PAYMENT_METHODS = Object.freeze(["sslcommerz", "cod"]);

const deliveryAddressSchema = new mongoose.Schema(
  {
    recipientName: { type: String, required: true, trim: true, maxlength: 120 },
    phone: { type: String, required: true, trim: true, maxlength: 32 },
    street: { type: String, required: true, trim: true, maxlength: 240 },
    area: { type: String, trim: true, maxlength: 80, default: "" },
    city: { type: String, required: true, trim: true, maxlength: 80 },
    postalCode: { type: String, trim: true, maxlength: 20, default: "" },
    country: { type: String, required: true, trim: true, maxlength: 80 },
  },
  { _id: false, strict: "throw" },
);

function isPoisha(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export const checkoutSchema = new mongoose.Schema(
  {
    checkoutNumber: {
      type: String,
      required: true,
      trim: true,
      maxlength: 48,
      immutable: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      immutable: true,
    },
    childOrderIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "Order" }],
      default: [],
    },
    subtotal: { type: Number, required: true, min: 0, validate: isPoisha },
    productDiscount: {
      type: Number,
      required: true,
      min: 0,
      validate: isPoisha,
      default: 0,
    },
    couponDiscount: {
      type: Number,
      required: true,
      min: 0,
      validate: isPoisha,
      default: 0,
    },
    deliveryFee: {
      type: Number,
      required: true,
      min: 0,
      validate: isPoisha,
      default: 0,
    },
    totalAmount: { type: Number, required: true, min: 0, validate: isPoisha },
    couponId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Coupon",
      default: null,
    },
    paymentMethod: {
      type: String,
      required: true,
      enum: CHECKOUT_PAYMENT_METHODS,
    },
    paymentStatus: {
      type: String,
      required: true,
      enum: CHECKOUT_PAYMENT_STATUSES,
      default: "pending",
    },
    checkoutStatus: {
      type: String,
      required: true,
      enum: CHECKOUT_STATUSES,
      default: "pending",
    },
    deliveryAddress: { type: deliveryAddressSchema, required: true },
    reservationExpiresAt: { type: Date, required: true },
    // Approved Stage 6 persistence: only hashes are stored; the raw key is not retained.
    idempotencyKeyHash: {
      type: String,
      required: true,
      immutable: true,
      match: /^[a-f0-9]{64}$/,
    },
    requestHash: {
      type: String,
      required: true,
      immutable: true,
      match: /^[a-f0-9]{64}$/,
    },
  },
  { collection: CHECKOUT_COLLECTION_NAME, timestamps: true, strict: "throw" },
);

checkoutSchema.index(
  { checkoutNumber: 1 },
  { unique: true, name: "checkouts_number_unique" },
);
checkoutSchema.index(
  { userId: 1, idempotencyKeyHash: 1 },
  { unique: true, name: "checkouts_user_idempotency_unique" },
);
checkoutSchema.index(
  { userId: 1, createdAt: -1 },
  { name: "checkouts_user_created" },
);

export const Checkout =
  mongoose.models.Checkout ?? mongoose.model("Checkout", checkoutSchema);
export default Checkout;
