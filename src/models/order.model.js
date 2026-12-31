// server/src/models/order.model.js
import mongoose from "mongoose";
import { CHECKOUT_PAYMENT_STATUSES } from "./checkout.model.js";

export const ORDER_COLLECTION_NAME = "orders";
export const ORDER_STATUSES = Object.freeze([
  "pending",
  "confirmed",
  "processing",
  "ready_for_delivery",
  "out_for_delivery",
  "delivered",
  "cancelled",
]);

const addressSchema = new mongoose.Schema(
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

const orderItemSchema = new mongoose.Schema(
  {
    storeProductId: { type: mongoose.Schema.Types.ObjectId, required: true },
    productId: { type: mongoose.Schema.Types.ObjectId, required: true },
    productName: { type: String, required: true, trim: true, maxlength: 160 },
    brand: { type: String, trim: true, maxlength: 120, default: "" },
    storeName: { type: String, required: true, trim: true, maxlength: 120 },
    unit: { type: String, required: true, trim: true, maxlength: 32 },
    baseQuantity: { type: Number, required: true, min: 0 },
    variant: { type: String, trim: true, maxlength: 120, default: "" },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isSafeInteger,
    },
    unitPrice: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isSafeInteger,
    },
    regularUnitPrice: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isSafeInteger,
    },
    discountPerUnit: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
    lineTotal: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
  },
  { _id: false, strict: "throw" },
);

const statusHistorySchema = new mongoose.Schema(
  {
    previousStatus: { type: String, enum: ORDER_STATUSES, default: null },
    newStatus: { type: String, enum: ORDER_STATUSES, required: true },
    changedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    note: { type: String, trim: true, maxlength: 500, default: "" },
    changedAt: { type: Date, required: true, default: Date.now },
  },
  { _id: false, strict: "throw" },
);

function isPoisha(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export const orderSchema = new mongoose.Schema(
  {
    orderNumber: {
      type: String,
      required: true,
      trim: true,
      maxlength: 48,
      immutable: true,
    },
    checkoutId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Checkout",
      required: true,
      immutable: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      immutable: true,
    },
    storeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Store",
      required: true,
      immutable: true,
    },
    managerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    items: {
      type: [orderItemSchema],
      required: true,
      validate: (items) => items.length > 0,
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
    paymentStatus: {
      type: String,
      required: true,
      enum: CHECKOUT_PAYMENT_STATUSES,
      default: "pending",
    },
    orderStatus: {
      type: String,
      required: true,
      enum: ORDER_STATUSES,
      default: "pending",
    },
    deliveryAddress: { type: addressSchema, required: true },
    statusHistory: { type: [statusHistorySchema], default: [] },
  },
  { collection: ORDER_COLLECTION_NAME, timestamps: true, strict: "throw" },
);

orderSchema.index(
  { orderNumber: 1 },
  { unique: true, name: "orders_number_unique" },
);
orderSchema.index({ checkoutId: 1 }, { name: "orders_checkout" });
orderSchema.index(
  { userId: 1, createdAt: -1 },
  { name: "orders_user_created" },
);
orderSchema.index(
  { storeId: 1, orderStatus: 1 },
  { name: "orders_store_status" },
);
orderSchema.index(
  { managerId: 1, orderStatus: 1 },
  { name: "orders_manager_status" },
);
orderSchema.index({ paymentStatus: 1 }, { name: "orders_payment_status" });

export const Order =
  mongoose.models.Order ?? mongoose.model("Order", orderSchema);
export default Order;
