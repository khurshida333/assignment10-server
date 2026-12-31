// server/src/models/wishlist.model.js
import mongoose from "mongoose";

export const WISHLIST_MODEL_NAME = "Wishlist";
export const WISHLIST_COLLECTION_NAME = "wishlists";

const wishlistItemSchema = new mongoose.Schema(
  {
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
    },
    storeProductId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "StoreProduct",
      default: null,
    },
    addedAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
  },
  { _id: false },
);

export const wishlistSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
    },
    items: {
      type: [wishlistItemSchema],
      default: [],
    },
  },
  {
    collection: WISHLIST_COLLECTION_NAME,
    timestamps: true,
  },
);

wishlistSchema.index(
  { userId: 1 },
  { unique: true, name: "wishlists_user_unique" },
);
wishlistSchema.index(
  { "items.productId": 1 },
  { name: "wishlists_product_id" },
);

const Wishlist =
  mongoose.models[WISHLIST_MODEL_NAME] ??
  mongoose.model(WISHLIST_MODEL_NAME, wishlistSchema);

export { Wishlist };
export default Wishlist;
