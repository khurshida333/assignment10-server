// server/src/modules/payments/payments.routes.js
import express, { Router } from "express";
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
import { createPaymentsService } from "./payments.service.js";
import {
  initPaymentBodySchema,
  paymentIdParamSchema,
  sslCommerzCallbackBodySchema,
} from "./payments.validation.js";

const urlencodedCallbackParser = express.urlencoded({
  extended: false,
  limit: "100kb",
});

export function createPaymentsRouter(options = {}) {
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
  const paymentsService =
    options.paymentsService ?? createPaymentsService({ config });

  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.post(
    "/sslcommerz/init",
    authenticate,
    authorizeRole(ROLES.CUSTOMER),
    requireCsrf,
    validateBody(initPaymentBodySchema),
    async (req, res, next) => {
      try {
        const data = await paymentsService.initSslCommerz(
          req.auth.user.id,
          req.body.checkoutId,
        );
        res.status(201).json({ success: true, data });
      } catch (error) {
        next(error);
      }
    },
  );

  for (const callbackPath of [
    "/sslcommerz/ipn",
    "/sslcommerz/success",
    "/sslcommerz/fail",
    "/sslcommerz/cancel",
  ]) {
    router.post(
      callbackPath,
      urlencodedCallbackParser,
      validateBody(sslCommerzCallbackBodySchema),
      async (req, res, next) => {
        try {
          const data = await paymentsService.handleSslCommerzCallback(req.body);
          res.status(200).json({ success: true, data });
        } catch (error) {
          next(error);
        }
      },
    );
  }

  router.post(
    "/cod/confirm",
    authenticate,
    authorizeRole(ROLES.CUSTOMER),
    requireCsrf,
    validateBody(initPaymentBodySchema),
    async (req, res, next) => {
      try {
        const data = await paymentsService.confirmCod(
          req.auth.user.id,
          req.body.checkoutId,
        );
        res.status(200).json({ success: true, data });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:paymentId/mark-paid",
    authenticate,
    authorizeRole(ROLES.ADMIN, ROLES.STORE_MANAGER),
    requireCsrf,
    validateParams(paymentIdParamSchema),
    async (req, res, next) => {
      try {
        const data = await paymentsService.markCodCollected(
          req.params.paymentId,
          req.auth.user.id,
        );
        res.status(200).json({ success: true, data });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}

export default createPaymentsRouter;
