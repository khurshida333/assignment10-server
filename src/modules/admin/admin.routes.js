//server/src/modules/admin/admin.routes.js
import { Router } from "express";
import { loadEnv } from "../../config/env.js";
import { createAuthenticateMiddleware } from "../../middleware/authenticate.js";
import { authorizeRole } from "../../middleware/authorize-role.js";
import { createAccessTokenService } from "../../services/access-token.service.js";
import { createSessionService } from "../../services/session.service.js";
import { User } from "../../models/user.model.js";
import { Store } from "../../models/store.model.js";
import { Order } from "../../models/order.model.js";
import { SellerApplication } from "../../models/seller-application.model.js";
import { ROLES } from "../../shared/roles.js";

export function createAdminOverviewRouter(options = {}) {
  const config = options.config ?? loadEnv();
  const logger = options.logger;
  const sessionService =
    options.sessionService ?? createSessionService({ config, logger });
  const accessTokenService =
    options.accessTokenService ?? createAccessTokenService({ config });
  const authenticate =
    options.authenticate ??
    createAuthenticateMiddleware({
      config,
      accessTokenService,
      sessionService,
    });

  const router = Router();
  router.use(authenticate, authorizeRole(ROLES.ADMIN));
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.get("/overview", async (_req, res, next) => {
    try {
      const [
        totalUsers,
        activeStores,
        totalOrders,
        pendingSellerApps,
        revenueAgg,
        onboardingFeeAgg,
      ] = await Promise.all([
        User.countDocuments(),
        Store.countDocuments({ status: "active" }),
        Order.countDocuments(),
        SellerApplication.countDocuments({
          status: { $in: ["pending", "needs_info"] },
        }),
        Order.aggregate([
          { $match: { orderStatus: { $ne: "cancelled" } } },
          {
            $group: {
              _id: null,
              grossMerchandiseValue: { $sum: "$totalAmount" },
            },
          },
        ]),
        SellerApplication.aggregate([
          {
            $match: {
              status: "activated",
              approvedFeeAmount: { $gt: 0 },
            },
          },
          {
            $group: {
              _id: null,
              sellerOnboardingFees: { $sum: "$approvedFeeAmount" },
            },
          },
        ]),
      ]);

      res.json({
        success: true,
        data: {
          overview: {
            totalUsers,
            activeStores,
            totalOrders,
            pendingSellerApps,
            grossMerchandiseValue: revenueAgg[0]?.grossMerchandiseValue ?? 0,
            sellerOnboardingFees: onboardingFeeAgg[0]?.sellerOnboardingFees ?? 0,
          },
        },
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export default createAdminOverviewRouter;



