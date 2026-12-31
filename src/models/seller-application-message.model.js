import mongoose from "mongoose";

export const SELLER_APPLICATION_MESSAGE_MODEL_NAME = "SellerApplicationMessage";
export const SELLER_APPLICATION_MESSAGE_COLLECTION_NAME =
  "seller_application_messages";

export const sellerApplicationMessageSchema = new mongoose.Schema(
  {
    applicationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SellerApplication",
      required: true,
      index: true,
    },
    senderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    senderRole: {
      type: String,
      required: true,
      enum: ["customer", "admin"],
    },
    message: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 2000,
    },
    documentUrl: {
      type: String,
      trim: true,
      maxlength: 2048,
      default: null,
    },
  },
  {
    collection: SELLER_APPLICATION_MESSAGE_COLLECTION_NAME,
    timestamps: true,
    strict: "throw",
  },
);

sellerApplicationMessageSchema.index(
  { applicationId: 1, createdAt: 1 },
  { name: "seller_app_messages_app_created" },
);

const SellerApplicationMessage =
  mongoose.models[SELLER_APPLICATION_MESSAGE_MODEL_NAME] ??
  mongoose.model(
    SELLER_APPLICATION_MESSAGE_MODEL_NAME,
    sellerApplicationMessageSchema,
  );

export { SellerApplicationMessage };
export default SellerApplicationMessage;
