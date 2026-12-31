// server/src/models/inventory-reservation.model.js
import mongoose from "mongoose";

export const INVENTORY_RESERVATION_COLLECTION_NAME = "inventoryReservations";
export const INVENTORY_RESERVATION_STATUSES = Object.freeze([
  "active",
  "committed",
  "released",
  "expired",
]);

export const inventoryReservationSchema = new mongoose.Schema(
  {
    checkoutId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Checkout",
      required: true,
      immutable: true,
    },
    storeProductId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "StoreProduct",
      required: true,
      immutable: true,
    },
    storeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Store",
      required: true,
      immutable: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isSafeInteger,
      immutable: true,
    },
    status: {
      type: String,
      required: true,
      enum: INVENTORY_RESERVATION_STATUSES,
      default: "active",
    },
    expiresAt: { type: Date, required: true, immutable: true },
    committedAt: { type: Date, default: null },
    releasedAt: { type: Date, default: null },
  },
  {
    collection: INVENTORY_RESERVATION_COLLECTION_NAME,
    timestamps: { createdAt: true, updatedAt: false },
    strict: "throw",
  },
);

inventoryReservationSchema.index(
  { checkoutId: 1 },
  { name: "inventory_reservations_checkout" },
);
inventoryReservationSchema.index(
  { storeProductId: 1, status: 1 },
  { name: "inventory_reservations_offer_status" },
);
inventoryReservationSchema.index(
  { status: 1, expiresAt: 1 },
  { name: "inventory_reservations_status_expiry" },
);

export const InventoryReservation =
  mongoose.models.InventoryReservation ??
  mongoose.model("InventoryReservation", inventoryReservationSchema);
export default InventoryReservation;
