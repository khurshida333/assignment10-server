//server/src/models/notification.model.js
import mongoose from "mongoose";

export const NOTIFICATION_MODEL_NAME = "Notification";
export const NOTIFICATION_COLLECTION_NAME = "notifications";

export const notificationSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    body: {
      type: String,
      required: true,
      trim: true,
      maxlength: 1000,
    },
    type: {
      type: String,
      enum: ["order", "payment", "seller", "system"],
      default: "system",
    },
    isRead: {
      type: Boolean,
      default: false,
    },
  },
  {
    collection: NOTIFICATION_COLLECTION_NAME,
    timestamps: true,
    strict: "throw",
  },
);

notificationSchema.index(
  { userId: 1, createdAt: -1 },
  { name: "notifications_user_created" },
);

const Notification =
  mongoose.models[NOTIFICATION_MODEL_NAME] ??
  mongoose.model(NOTIFICATION_MODEL_NAME, notificationSchema);

export { Notification };
export default Notification;
