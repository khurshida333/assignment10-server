//server/src/models/newsletter-subscriber.model.js
import mongoose from "mongoose";

export const NEWSLETTER_SUBSCRIBER_MODEL_NAME = "NewsletterSubscriber";
export const NEWSLETTER_SUBSCRIBER_COLLECTION_NAME = "newsletter_subscribers";

export const newsletterSubscriberSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
    },
    status: {
      type: String,
      enum: ["active", "unsubscribed"],
      default: "active",
    },
  },
  {
    collection: NEWSLETTER_SUBSCRIBER_COLLECTION_NAME,
    timestamps: true,
    strict: "throw",
  },
);

newsletterSubscriberSchema.index(
  { email: 1 },
  { unique: true, name: "newsletter_email_unique" },
);

const NewsletterSubscriber =
  mongoose.models[NEWSLETTER_SUBSCRIBER_MODEL_NAME] ??
  mongoose.model(NEWSLETTER_SUBSCRIBER_MODEL_NAME, newsletterSubscriberSchema);

export { NewsletterSubscriber };
export default NewsletterSubscriber;
