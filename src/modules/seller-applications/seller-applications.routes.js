//server/src/modules/seller-applications/seller-applications.routes.js
import express, { Router } from "express";
import { loadEnv } from "../../config/env.js";
import { createAuthenticateMiddleware } from "../../middleware/authenticate.js";
import { authorizeRole } from "../../middleware/authorize-role.js";
import { createRequireCsrf } from "../../middleware/require-csrf.js";
import {
  validateBody,
  validateParams,
  validateQuery,
} from "../../middleware/validate-request.js";
import { createAccessTokenService } from "../../services/access-token.service.js";
import { createCsrfService } from "../../services/csrf.service.js";
import { createSessionService } from "../../services/session.service.js";
import { ROLES } from "../../shared/roles.js";
import { createSellerApplicationsService } from "./seller-applications.service.js";
import {
  adminReviewSellerApplicationBodySchema,
  adminSellerApplicationsQuerySchema,
  applicationIdParamSchema,
  createSellerApplicationBodySchema,
  replySellerApplicationBodySchema,
} from "./seller-applications.validation.js";

const urlencodedCallbackParser = express.urlencoded({
  extended: false,
  limit: "100kb",
});

export function createSellerApplicationsRouter(options = {}) {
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
  const service =
    options.sellerApplicationsService ??
    createSellerApplicationsService({ config });

  const router = Router();

  // Browser return navigations from SSLCommerz (POST/GET) must not be blocked
  // by auth, CSRF, or downstream cache headers before issuing the 302 redirect.
  for (const method of ["post", "get"]) {
    router[method](
      "/onboarding-payment/callback",
      urlencodedCallbackParser,
      async (req, res, next) => {
        try {
          res.setHeader("Cache-Control", "no-store");
          const source = { ...req.query, ...req.body };
          const applicationId = String(
            source.applicationId ?? source.value_a ?? "",
          ).trim();
          const requestedStatus = String(
            source.onboarding ?? source.status ?? "",
          )
            .trim()
            .toUpperCase();

          let onboardingState = "success";
          if (requestedStatus === "FAIL" || requestedStatus === "FAILED") {
            onboardingState = "fail";
          } else if (
            requestedStatus === "CANCEL" ||
            requestedStatus === "CANCELLED"
          ) {
            onboardingState = "cancel";
          } else if (
            requestedStatus === "VALID" ||
            requestedStatus === "VALIDATED" ||
            requestedStatus === "SUCCESS"
          ) {
            onboardingState = "success";
          }

          if (
            applicationId &&
            typeof service.handleOnboardingCallback === "function"
          ) {
            await service.handleOnboardingCallback({
              applicationId,
              outcome: onboardingState,
              gatewayPayload: source,
            });
          }

          const redirectUrl = new URL(`${config.CLIENT_URL}/become-seller`);
          redirectUrl.searchParams.set("onboarding", onboardingState);
          if (applicationId) {
            redirectUrl.searchParams.set("applicationId", applicationId);
          }

          res.redirect(302, redirectUrl.toString());
        } catch (error) {
          next(error);
        }
      },
    );
  }

  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.get(
    "/",
    authenticate,
    authorizeRole(ROLES.CUSTOMER),
    async (req, res, next) => {
      try {
        const data = await service.listMyApplications(req.auth.user.id);
        res.status(200).json({ success: true, data });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/",
    authenticate,
    authorizeRole(ROLES.CUSTOMER),
    requireCsrf,
    validateBody(createSellerApplicationBodySchema),
    async (req, res, next) => {
      try {
        const data = await service.submitApplication(
          req.auth.user.id,
          req.body,
        );
        res.status(201).json({ success: true, data });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:applicationId/messages",
    authenticate,
    authorizeRole(ROLES.CUSTOMER),
    requireCsrf,
    validateParams(applicationIdParamSchema),
    validateBody(replySellerApplicationBodySchema),
    async (req, res, next) => {
      try {
        const data = await service.replyToApplication(
          req.auth.user.id,
          req.params.applicationId,
          req.body,
        );
        res.status(200).json({ success: true, data });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:applicationId/onboarding-payment/init",
    authenticate,
    authorizeRole(ROLES.CUSTOMER),
    requireCsrf,
    validateParams(applicationIdParamSchema),
    async (req, res, next) => {
      try {
        const data = await service.initOnboardingPayment(
          req.auth.user.id,
          req.params.applicationId,
        );
        res.status(201).json({ success: true, data });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:applicationId/onboarding-payment/complete",
    authenticate,
    authorizeRole(ROLES.CUSTOMER),
    requireCsrf,
    validateParams(applicationIdParamSchema),
    async (req, res, next) => {
      try {
        const data = await service.completeOnboardingPaymentAndActivate(
          req.auth.user.id,
          req.params.applicationId,
        );
        res.status(200).json({ success: true, data });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}

export function createAdminSellerApplicationsRouter(options = {}) {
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
  const service =
    options.sellerApplicationsService ??
    createSellerApplicationsService({ config });

  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.get(
    "/",
    authenticate,
    authorizeRole(ROLES.ADMIN),
    validateQuery(adminSellerApplicationsQuerySchema),
    async (req, res, next) => {
      try {
        const data = await service.listAdminApplications(req.query);
        res.status(200).json({ success: true, data });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:applicationId/review",
    authenticate,
    authorizeRole(ROLES.ADMIN),
    requireCsrf,
    validateParams(applicationIdParamSchema),
    validateBody(adminReviewSellerApplicationBodySchema),
    async (req, res, next) => {
      try {
        const data = await service.reviewApplication(
          req.auth.user.id,
          req.params.applicationId,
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

export default createSellerApplicationsRouter;