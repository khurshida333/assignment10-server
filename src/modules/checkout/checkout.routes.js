// server/src/modules/checkout/checkout.routes.js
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
import { createCheckoutService } from "./checkout.service.js";
import {
  cancelOrderBodySchema,
  checkoutParamsSchema,
  createCheckoutSchema,
  emptyQuerySchema,
  orderParamsSchema,
  paginationQuerySchema,
  quoteCheckoutSchema,
} from "./checkout.validation.js";

const READ_POLICY = { windowSeconds: 60, max: 120 };
const QUOTE_POLICY = { windowSeconds: 60, max: 30 };
const MUTATION_POLICY = { windowSeconds: 60, max: 20 };

export function createCheckoutRouter(options = {}) {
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
  const csrfService = options.csrfService ?? createCsrfService({ config, now });
  const requireCsrf = options.requireCsrf ?? createRequireCsrf({ csrfService });
  const checkoutService =
    options.checkoutService ??
    createCheckoutService({ now, ...(options.checkoutServiceOptions ?? {}) });
  const limiters = options.rateLimiters ?? {
    read: createRouteRateLimiter({ name: "checkoutRead", policy: READ_POLICY }),
    quote: createRouteRateLimiter({
      name: "checkoutQuote",
      policy: QUOTE_POLICY,
    }),
    mutation: createRouteRateLimiter({
      name: "checkoutMutation",
      policy: MUTATION_POLICY,
    }),
  };
  const router = Router();
  router.use(
    ["/checkouts", "/orders"],
    authenticate,
    authorizeRole("customer"),
  );

  router.post(
    "/checkouts/quote",
    limiters.quote,
    validateQuery(emptyQuerySchema),
    validateBody(quoteCheckoutSchema),
    async (req, res, next) => {
      try {
        const quote = await checkoutService.quote(req.auth.user.id, req.body);
        res.status(200).json({ success: true, data: quote });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/checkouts",
    limiters.mutation,
    requireCsrf,
    validateQuery(emptyQuerySchema),
    validateBody(createCheckoutSchema),
    async (req, res, next) => {
      try {
        const result = await checkoutService.createCheckout(
          req.auth.user.id,
          req.body,
          req.get("Idempotency-Key"),
        );
        res.status(result.replayed ? 200 : 201).json({
          success: true,
          data: { checkout: result.checkout },
          meta: { replayed: result.replayed },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/checkouts",
    limiters.read,
    validateQuery(paginationQuerySchema),
    async (req, res, next) => {
      try {
        const result = await checkoutService.listCheckouts(
          req.auth.user.id,
          req.query,
        );
        res.status(200).json({
          success: true,
          data: { items: result.items },
          meta: { pagination: result.pagination },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/checkouts/:checkoutId",
    limiters.read,
    validateParams(checkoutParamsSchema),
    validateQuery(emptyQuerySchema),
    async (req, res, next) => {
      try {
        const checkout = await checkoutService.getCheckout(
          req.auth.user.id,
          req.params.checkoutId,
        );
        res.status(200).json({ success: true, data: { checkout } });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/orders",
    limiters.read,
    validateQuery(paginationQuerySchema),
    async (req, res, next) => {
      try {
        const result = await checkoutService.listOrders(
          req.auth.user.id,
          req.query,
        );
        res.status(200).json({
          success: true,
          data: { items: result.items },
          meta: { pagination: result.pagination },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/orders/:orderId",
    limiters.read,
    validateParams(orderParamsSchema),
    validateQuery(emptyQuerySchema),
    async (req, res, next) => {
      try {
        const order = await checkoutService.getOrder(
          req.auth.user.id,
          req.params.orderId,
        );
        res.status(200).json({ success: true, data: { order } });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/orders/:orderId/cancel",
    limiters.mutation,
    requireCsrf,
    validateParams(orderParamsSchema),
    validateQuery(emptyQuerySchema),
    validateBody(cancelOrderBodySchema),
    async (req, res, next) => {
      try {
        const result = await checkoutService.cancelOrder(
          req.auth.user.id,
          req.params.orderId,
        );
        res.status(200).json({ success: true, data: result });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
