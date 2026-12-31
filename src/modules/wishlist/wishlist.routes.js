// server/src/modules/wishlist/wishlist.routes.js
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
import { createWishlistService } from "./wishlist.service.js";
import {
  addWishlistItemBodySchema,
  productIdParamSchema,
} from "./wishlist.validation.js";

export function createWishlistRouter(options = {}) {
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
  const wishlistService = options.wishlistService ?? createWishlistService();

  const router = Router();
  router.use(authenticate, authorizeRole(ROLES.CUSTOMER));

  router.get("/", async (req, res, next) => {
    try {
      const data = await wishlistService.getWishlist(req.auth.user.id);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  router.post(
    "/items",
    requireCsrf,
    validateBody(addWishlistItemBodySchema),
    async (req, res, next) => {
      try {
        const data = await wishlistService.addItem(req.auth.user.id, req.body);
        res.status(200).json({ success: true, data });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    "/items/:productId",
    requireCsrf,
    validateParams(productIdParamSchema),
    async (req, res, next) => {
      try {
        const data = await wishlistService.removeItem(
          req.auth.user.id,
          req.params.productId,
        );
        res.status(200).json({ success: true, data });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}

export default createWishlistRouter;
