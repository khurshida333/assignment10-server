// server/src/modules/cart/cart.routes.js
import { Router } from "express";
import { loadEnv } from "../../config/env.js";
import { createAuthenticateMiddleware } from "../../middleware/authenticate.js";
import { authorizeRole } from "../../middleware/authorize-role.js";
import { createRouteRateLimiter } from "../../middleware/rate-limit.js";
import { createRequireCsrf } from "../../middleware/require-csrf.js";
import {
  validateBody,
  validateParams,
  validateQuery,
} from "../../middleware/validate-request.js";
import { createAccessTokenService } from "../../services/access-token.service.js";
import { createCsrfService } from "../../services/csrf.service.js";
import { createSessionService } from "../../services/session.service.js";
import { createCartService } from "./cart.service.js";
import {
  addCartItemSchema,
  cartItemParamsSchema,
  emptyBodySchema,
  emptyQuerySchema,
  updateCartItemSchema,
} from "./cart.validation.js";

const CART_READ_POLICY = { windowSeconds: 60, max: 120 };
const CART_MUTATION_POLICY = { windowSeconds: 60, max: 60 };

export function createCartRouter(options = {}) {
  const config = options.config ?? loadEnv();
  const now = options.now ?? (() => new Date());
  const accessTokenService =
    options.accessTokenService ?? createAccessTokenService({ config, now });
  const sessionService =
    options.sessionService ??
    createSessionService({ config, logger: options.logger, now });
  const authenticate =
    options.authenticate ??
    createAuthenticateMiddleware({
      config,
      accessTokenService,
      sessionService,
      now,
    });
  const requireCsrf =
    options.requireCsrf ??
    createRequireCsrf({
      csrfService: options.csrfService ?? createCsrfService({ config, now }),
    });
  const cartService = options.cartService ?? createCartService({ now });
  const limiters = options.rateLimiters ?? {
    read: createRouteRateLimiter({
      name: "cartRead",
      policy: CART_READ_POLICY,
    }),
    mutation: createRouteRateLimiter({
      name: "cartMutation",
      policy: CART_MUTATION_POLICY,
    }),
  };
  const router = Router();
  router.use(authenticate, authorizeRole("customer"));

  router.get(
    "/",
    limiters.read,
    validateQuery(emptyQuerySchema),
    async (req, res, next) => {
      try {
        res.status(200).json({
          success: true,
          data: { cart: await cartService.getCart(req.auth.user.id) },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/items",
    limiters.mutation,
    requireCsrf,
    validateQuery(emptyQuerySchema),
    validateBody(addCartItemSchema),
    async (req, res, next) => {
      try {
        res.status(200).json({
          success: true,
          data: {
            cart: await cartService.addItem(req.auth.user.id, req.body),
          },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    "/items/:storeProductId",
    limiters.mutation,
    requireCsrf,
    validateParams(cartItemParamsSchema),
    validateQuery(emptyQuerySchema),
    validateBody(updateCartItemSchema),
    async (req, res, next) => {
      try {
        const cart = await cartService.updateItem(
          req.auth.user.id,
          req.params.storeProductId,
          req.body.quantity,
        );
        res.status(200).json({ success: true, data: { cart } });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    "/items/:storeProductId",
    limiters.mutation,
    requireCsrf,
    validateParams(cartItemParamsSchema),
    validateQuery(emptyQuerySchema),
    validateBody(emptyBodySchema),
    async (req, res, next) => {
      try {
        const cart = await cartService.removeItem(
          req.auth.user.id,
          req.params.storeProductId,
        );
        res.status(200).json({ success: true, data: { cart } });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    "/items",
    limiters.mutation,
    requireCsrf,
    validateQuery(emptyQuerySchema),
    validateBody(emptyBodySchema),
    async (req, res, next) => {
      try {
        const cart = await cartService.clearCart(req.auth.user.id);
        res.status(200).json({ success: true, data: { cart } });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
