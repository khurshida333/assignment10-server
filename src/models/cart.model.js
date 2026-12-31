// server/src/models/cart.model.js
import mongoose from "mongoose";

export const CART_COLLECTION_NAME = "carts";

const cartItemSchema = new mongoose.Schema(
  {
    storeProductId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "StoreProduct",
      required: true,
    },
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
    },
    storeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Store",
      required: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isSafeInteger,
    },
    addedAt: { type: Date, default: Date.now },
  },
  { _id: false, strict: "throw" },
);

export const cartSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      immutable: true,
    },
    items: { type: [cartItemSchema], default: [] },
  },
  {
    collection: CART_COLLECTION_NAME,
    timestamps: true,
    strict: "throw",
    optimisticConcurrency: true,
  },
);

cartSchema.index({ userId: 1 }, { unique: true, name: "carts_user_unique" });

export const Cart = mongoose.models.Cart ?? mongoose.model("Cart", cartSchema);
export default Cart;
