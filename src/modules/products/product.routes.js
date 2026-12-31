// server/src/modules/products/product.routes.js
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
import { createProductService } from "./product.service.js";
import {
  createProductSchema,
  listAdminProductsQuerySchema,
  listPublicProductsQuerySchema,
  productIdParamSchema,
  updateProductSchema,
} from "./product.validation.js";

const PUBLIC_READ_POLICY = { windowSeconds: 60, max: 120 };
const ADMIN_READ_POLICY = { windowSeconds: 60, max: 120 };
const ADMIN_MUTATION_POLICY = { windowSeconds: 60, max: 60 };

function requestContext(req) {
  return {
    actor: req.auth.user,
    requestId: req.id,
    ipAddress: req.ip,
  };
}

export function createPublicProductRouter(options = {}) {
  const config = options.config ?? loadEnv();
  const productService =
    options.productService ?? createProductService({ config });
  const rateLimiters = options.rateLimiters ?? {
    read: createRouteRateLimiter({
      name: "publicProductRead",
      policy: PUBLIC_READ_POLICY,
      auditMessage: "Public product read rate limited",
    }),
  };

  const router = Router();

  router.get(
    "/",
    rateLimiters.read,
    validateQuery(listPublicProductsQuerySchema),
    async (req, res, next) => {
      try {
        const result = await productService.listPublicProducts(req.query);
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
    "/:productId/compare",
    rateLimiters.read,
    validateParams(productIdParamSchema),
    async (req, res, next) => {
      try {
        const result = await productService.comparePublicProducts(
          req.params.productId,
        );
        res.status(200).json({
          success: true,
          data: result,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/:productId/offers",
    rateLimiters.read,
    validateParams(productIdParamSchema),
    async (req, res, next) => {
      try {
        const result = await productService.getPublicProductOffers(
          req.params.productId,
        );
        res.status(200).json({
          success: true,
          data: result,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/:productId",
    rateLimiters.read,
    validateParams(productIdParamSchema),
    async (req, res, next) => {
      try {
        const result = await productService.getPublicProductById(
          req.params.productId,
        );
        res.status(200).json({
          success: true,
          data: result,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}

export function createAdminProductRouter(options = {}) {
  const config = options.config ?? loadEnv();
  const logger = options.logger;
  const now = options.now ?? (() => new Date());
  const accessTokenService =
    options.accessTokenService ?? createAccessTokenService({ config, now });
  const sessionService =
    options.sessionService ?? createSessionService({ config, logger, now });
  const csrfService = options.csrfService ?? createCsrfService({ config, now });
  const authenticate =
    options.authenticate ??
    createAuthenticateMiddleware({
      config,
      accessTokenService,
      sessionService,
      now,
    });
  const requireCsrf = options.requireCsrf ?? createRequireCsrf({ csrfService });
  const productService =
    options.productService ?? createProductService({ config });
  const rateLimiters = options.rateLimiters ?? {
    read: createRouteRateLimiter({
      name: "adminProductRead",
      policy: ADMIN_READ_POLICY,
      auditMessage: "Admin product read rate limited",
    }),
    mutation: createRouteRateLimiter({
      name: "adminProductMutation",
      policy: ADMIN_MUTATION_POLICY,
      auditMessage: "Admin product mutation rate limited",
    }),
  };

  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.get(
    "/",
    rateLimiters.read,
    authenticate,
    authorizeRole("admin"),
    validateQuery(listAdminProductsQuerySchema),
    async (req, res, next) => {
      try {
        const result = await productService.listAdminProducts(req.query);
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
    "/:productId",
    rateLimiters.read,
    authenticate,
    authorizeRole("admin"),
    validateParams(productIdParamSchema),
    async (req, res, next) => {
      try {
        const product = await productService.getAdminProductById(
          req.params.productId,
        );
        res.status(200).json({
          success: true,
          data: { product },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/",
    rateLimiters.mutation,
    authenticate,
    requireCsrf,
    authorizeRole("admin"),
    validateBody(createProductSchema),
    async (req, res, next) => {
      try {
        const product = await productService.createProduct(
          req.body,
          requestContext(req),
        );
        res.status(201).json({
          success: true,
          data: { product },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    "/:productId",
    rateLimiters.mutation,
    authenticate,
    requireCsrf,
    authorizeRole("admin"),
    validateParams(productIdParamSchema),
    validateBody(updateProductSchema),
    async (req, res, next) => {
      try {
        const product = await productService.updateProduct(
          req.params.productId,
          req.body,
          requestContext(req),
        );
        res.status(200).json({
          success: true,
          data: { product },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    "/:productId",
    rateLimiters.mutation,
    authenticate,
    requireCsrf,
    authorizeRole("admin"),
    validateParams(productIdParamSchema),
    async (req, res, next) => {
      try {
        const product = await productService.deactivateProduct(
          req.params.productId,
          requestContext(req),
        );
        res.status(200).json({
          success: true,
          data: { product },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
