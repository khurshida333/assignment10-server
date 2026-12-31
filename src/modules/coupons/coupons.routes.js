// server/src/modules/coupons/coupons.routes.js
import { Router } from "express";
import { loadEnv } from "../../config/env.js";
import { createAuthenticateMiddleware } from "../../middleware/authenticate.js";
import { authorizeRole } from "../../middleware/authorize-role.js";
import { createRequireCsrf } from "../../middleware/require-csrf.js";
import {
  validateBody,
  validateParams,
} from "../../middleware/validate-request.js";
import { createAccessTokenService } from "../../services/access-token.service.js";
import { createCsrfService } from "../../services/csrf.service.js";
import { createSessionService } from "../../services/session.service.js";
import { ROLES } from "../../shared/roles.js";
import { createCouponsService } from "./coupons.service.js";
import {
  couponIdParamSchema,
  createCouponBodySchema,
  updateCouponBodySchema,
} from "./coupons.validation.js";

export function createAdminCouponRouter(options = {}) {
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
  const couponsService = options.couponsService ?? createCouponsService();

  const router = Router();
  router.use(authenticate, authorizeRole(ROLES.ADMIN));

  router.get("/", async (_req, res, next) => {
    try {
      const data = await couponsService.listCoupons();
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  router.post(
    "/",
    requireCsrf,
    validateBody(createCouponBodySchema),
    async (req, res, next) => {
      try {
        const data = await couponsService.createCoupon(req.body);
        res.status(201).json({ success: true, data });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    "/:couponId",
    requireCsrf,
    validateParams(couponIdParamSchema),
    validateBody(updateCouponBodySchema),
    async (req, res, next) => {
      try {
        const data = await couponsService.updateCoupon(
          req.params.couponId,
          req.body,
        );
        res.status(200).json({ success: true, data });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}

export const createAdminCouponsRouter = createAdminCouponRouter;

export default createAdminCouponRouter;
