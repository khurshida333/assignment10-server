//server/src/models/notification.model.js
import mongoose from "mongoose";

export const NOTIFICATION_MODEL_NAME = "Notification";
export const NOTIFICATION_COLLECTION_NAME = "notifications";

export const notificationSchema = new mongoose.Schema(
  {
    recipientUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },
    recipientRole: {
      type: String,
      enum: ["admin", "store_manager", "customer", null],
      default: null,
      index: true,
    },
    type: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: 1000,
    },
    actionUrl: {
      type: String,
      trim: true,
      maxlength: 300,
      default: null,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    isRead: {
      type: Boolean,
      default: false,
      index: true,
    },
    readAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: NOTIFICATION_COLLECTION_NAME,
    timestamps: true,
  },
);

notificationSchema.index({ recipientUserId: 1, isRead: 1, createdAt: -1 });
notificationSchema.index({ recipientRole: 1, isRead: 1, createdAt: -1 });

export const Notification =
  mongoose.models[NOTIFICATION_MODEL_NAME] ??
  mongoose.model(NOTIFICATION_MODEL_NAME, notificationSchema);

export default Notification;
