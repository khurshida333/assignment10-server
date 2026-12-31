//server/src/models/inventory-movement.model.js
import mongoose from "mongoose";

export const INVENTORY_MOVEMENT_MODEL_NAME = "InventoryMovement";
export const INVENTORY_MOVEMENT_COLLECTION_NAME = "inventory_movements";

export const INVENTORY_MOVEMENT_TYPES = Object.freeze([
  "restock",
  "adjustment",
  "order_reserved",
  "order_consumed",
  "order_released",
  "damage",
  "return",
]);

export const inventoryMovementSchema = new mongoose.Schema(
  {
    storeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Store",
      required: true,
      index: true,
    },
    storeProductId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "StoreProduct",
      required: true,
      index: true,
    },
    actorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    type: {
      type: String,
      required: true,
      enum: INVENTORY_MOVEMENT_TYPES,
    },
    quantityDelta: {
      type: Number,
      required: true,
      validate: Number.isSafeInteger,
    },
    stockBefore: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
    stockAfter: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
    note: {
      type: String,
      trim: true,
      maxlength: 300,
      default: "",
    },
  },
  {
    collection: INVENTORY_MOVEMENT_COLLECTION_NAME,
    timestamps: true,
    strict: "throw",
  },
);

inventoryMovementSchema.index(
  { storeId: 1, createdAt: -1 },
  { name: "inventory_movements_store_created" },
);

const InventoryMovement =
  mongoose.models[INVENTORY_MOVEMENT_MODEL_NAME] ??
  mongoose.model(INVENTORY_MOVEMENT_MODEL_NAME, inventoryMovementSchema);

export { InventoryMovement };
export default InventoryMovement;
