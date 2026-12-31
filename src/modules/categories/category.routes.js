// server/src/modules/categories/category.routes.js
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
import { createCategoryService } from "./category.service.js";
import {
  categoryIdParamSchema,
  createCategorySchema,
  listAdminCategoriesQuerySchema,
  listPublicCategoriesQuerySchema,
  updateCategorySchema,
} from "./category.validation.js";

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

export function createPublicCategoryRouter(options = {}) {
  const config = options.config ?? loadEnv();
  const categoryService =
    options.categoryService ?? createCategoryService({ config });
  const rateLimiters = options.rateLimiters ?? {
    read: createRouteRateLimiter({
      name: "publicCategoryRead",
      policy: PUBLIC_READ_POLICY,
      auditMessage: "Public category read rate limited",
    }),
  };

  const router = Router();

  router.get(
    "/",
    rateLimiters.read,
    validateQuery(listPublicCategoriesQuerySchema),
    async (req, res, next) => {
      try {
        const result = await categoryService.listPublicCategories(req.query);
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
    "/:categoryId",
    rateLimiters.read,
    validateParams(categoryIdParamSchema),
    async (req, res, next) => {
      try {
        const category = await categoryService.getPublicCategoryById(
          req.params.categoryId,
        );
        res.status(200).json({
          success: true,
          data: { category },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}

export function createAdminCategoryRouter(options = {}) {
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
      now: options.now ?? now,
    });
  const requireCsrf = options.requireCsrf ?? createRequireCsrf({ csrfService });
  const categoryService =
    options.categoryService ?? createCategoryService({ config });
  const rateLimiters = options.rateLimiters ?? {
    read: createRouteRateLimiter({
      name: "adminCategoryRead",
      policy: ADMIN_READ_POLICY,
      auditMessage: "Admin category read rate limited",
    }),
    mutation: createRouteRateLimiter({
      name: "adminCategoryMutation",
      policy: ADMIN_MUTATION_POLICY,
      auditMessage: "Admin category mutation rate limited",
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
    validateQuery(listAdminCategoriesQuerySchema),
    async (req, res, next) => {
      try {
        const result = await categoryService.listAdminCategories(req.query);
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
    "/:categoryId",
    rateLimiters.read,
    authenticate,
    authorizeRole("admin"),
    validateParams(categoryIdParamSchema),
    async (req, res, next) => {
      try {
        const category = await categoryService.getAdminCategoryById(
          req.params.categoryId,
        );
        res.status(200).json({
          success: true,
          data: { category },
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
    validateBody(createCategorySchema),
    async (req, res, next) => {
      try {
        const category = await categoryService.createCategory(
          req.body,
          requestContext(req),
        );
        res.status(201).json({
          success: true,
          data: { category },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    "/:categoryId",
    rateLimiters.mutation,
    authenticate,
    requireCsrf,
    authorizeRole("admin"),
    validateParams(categoryIdParamSchema),
    validateBody(updateCategorySchema),
    async (req, res, next) => {
      try {
        const category = await categoryService.updateCategory(
          req.params.categoryId,
          req.body,
          requestContext(req),
        );
        res.status(200).json({
          success: true,
          data: { category },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    "/:categoryId",
    rateLimiters.mutation,
    authenticate,
    requireCsrf,
    authorizeRole("admin"),
    validateParams(categoryIdParamSchema),
    async (req, res, next) => {
      try {
        const category = await categoryService.deactivateCategory(
          req.params.categoryId,
          requestContext(req),
        );
        res.status(200).json({
          success: true,
          data: { category },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
