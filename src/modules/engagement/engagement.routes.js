//server/src/modules/engagement/engagement.routes.js
import { Router } from "express";
import { z } from "zod";
import { loadEnv } from "../../config/env.js";
import { createAuthenticateMiddleware } from "../../middleware/authenticate.js";
import { createRequireCsrf } from "../../middleware/require-csrf.js";
import {
  validateBody,
  validateParams,
} from "../../middleware/validate-request.js";
import { createAccessTokenService } from "../../services/access-token.service.js";
import { createCsrfService } from "../../services/csrf.service.js";
import { createSessionService } from "../../services/session.service.js";
import { Review } from "../../models/review.model.js";
import { Notification } from "../../models/notification.model.js";
import { NewsletterSubscriber } from "../../models/newsletter-subscriber.model.js";
import { Order } from "../../models/order.model.js";

const objectIdSchema = z
  .string()
  .trim()
  .regex(/^[a-f\d]{24}$/i);

const createReviewSchema = z
  .object({
    rating: z.number().int().min(1).max(5),
    comment: z.string().trim().max(1200).optional().default(""),
  })
  .strict();

const newsletterSchema = z
  .object({
    email: z.string().trim().email().max(254),
  })
  .strict();

export function createEngagementRouter(options = {}) {
  const config = options.config ?? loadEnv();
  const logger = options.logger;
  const sessionService =
    options.sessionService ?? createSessionService({ config, logger });
  const accessTokenService =
    options.accessTokenService ?? createAccessTokenService({ config });
  const csrfService = options.csrfService ?? createCsrfService({ config });
  const authenticate =
    options.authenticate ??
    createAuthenticateMiddleware({
      config,
      accessTokenService,
      sessionService,
    });
  const requireCsrf = options.requireCsrf ?? createRequireCsrf({ csrfService });

  const router = Router();

  router.get(
    "/products/:productId/reviews",
    validateParams(z.object({ productId: objectIdSchema })),
    async (req, res, next) => {
      try {
        const items = await Review.find({ productId: req.params.productId })
          .sort({ createdAt: -1 })
          .limit(50)
          .lean();
        res.json({
          success: true,
          data: {
            items: items.map((r) => ({
              id: String(r._id),
              rating: r.rating,
              comment: r.comment,
              isVerifiedPurchase: r.isVerifiedPurchase,
              createdAt: r.createdAt,
            })),
          },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/products/:productId/reviews",
    authenticate,
    requireCsrf,
    validateParams(z.object({ productId: objectIdSchema })),
    validateBody(createReviewSchema),
    async (req, res, next) => {
      try {
        const userId = req.auth.user.id;
        const { productId } = req.params;
        const verifiedOrder = await Order.findOne({
          userId,
          orderStatus: "delivered",
          "items.productId": productId,
        })
          .select("_id")
          .lean();

        const review = await Review.findOneAndUpdate(
          { userId, productId },
          {
            $set: {
              rating: req.body.rating,
              comment: req.body.comment,
              orderId: verifiedOrder?._id ?? null,
              isVerifiedPurchase: Boolean(verifiedOrder),
            },
          },
          { upsert: true, new: true },
        );

        res.status(201).json({
          success: true,
          data: {
            review: {
              id: String(review._id),
              rating: review.rating,
              comment: review.comment,
              isVerifiedPurchase: review.isVerifiedPurchase,
            },
          },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get("/notifications", authenticate, async (req, res, next) => {
    try {
      const items = await Notification.find({ userId: req.auth.user.id })
        .sort({ createdAt: -1 })
        .limit(50)
        .lean();
      res.json({
        success: true,
        data: {
          items: items.map((n) => ({
            id: String(n._id),
            title: n.title,
            body: n.body,
            type: n.type,
            isRead: n.isRead,
            createdAt: n.createdAt,
          })),
        },
      });
    } catch (error) {
      next(error);
    }
  });

  router.patch(
    "/notifications/:notificationId/read",
    authenticate,
    requireCsrf,
    validateParams(z.object({ notificationId: objectIdSchema })),
    async (req, res, next) => {
      try {
        await Notification.updateOne(
          { _id: req.params.notificationId, userId: req.auth.user.id },
          { $set: { isRead: true } },
        );
        res.json({ success: true, data: { read: true } });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/newsletter/subscribe",
    validateBody(newsletterSchema),
    async (req, res, next) => {
      try {
        await NewsletterSubscriber.findOneAndUpdate(
          { email: req.body.email.toLowerCase() },
          { $set: { status: "active" } },
          { upsert: true, new: true },
        );
        res.status(201).json({ success: true, data: { subscribed: true } });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}

export default createEngagementRouter;
