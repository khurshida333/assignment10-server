//server/src/modules/manager/manager.routes.js
import { Router } from "express";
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
import { createManagerService } from "./manager.service.js";
import {
  adjustInventoryBodySchema,
  createOfferBodySchema,
  createStoreProductBodySchema,
  lowStockQuerySchema,
  offerIdParamSchema,
  orderIdParamSchema,
  storeIdParamSchema,
  updateOfferBodySchema,
  updateOrderStatusBodySchema,
  updateStoreProfileBodySchema,
} from "./manager.validation.js";

export function createManagerRouter(options = {}) {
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
    options.managerService ?? createManagerService({ config });

  const router = Router();
  router.use(authenticate, authorizeRole(ROLES.STORE_MANAGER));
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.get("/stores", async (req, res, next) => {
    try {
      res.json({
        success: true,
        data: await service.listMyStores(req.auth.user.id),
      });
    } catch (error) {
      next(error);
    }
  });

  router.patch(
    "/stores/:storeId",
    requireCsrf,
    validateParams(storeIdParamSchema),
    validateBody(updateStoreProfileBodySchema),
    async (req, res, next) => {
      try {
        res.json({
          success: true,
          data: await service.updateStoreProfile(
            req.auth.user.id,
            req.params.storeId,
            req.body,
          ),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/stores/:storeId/products",
    validateParams(storeIdParamSchema),
    async (req, res, next) => {
      try {
        res.json({
          success: true,
          data: await service.listStoreOffers(
            req.auth.user.id,
            req.params.storeId,
          ),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/stores/:storeId/products",
    requireCsrf,
    validateParams(storeIdParamSchema),
    validateBody(createOfferBodySchema),
    async (req, res, next) => {
      try {
        res.status(201).json({
          success: true,
          data: await service.createStoreOffer(
            req.auth.user.id,
            req.params.storeId,
            req.body,
          ),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/stores/:storeId/products/new",
    requireCsrf,
    validateParams(storeIdParamSchema),
    validateBody(createStoreProductBodySchema),
    async (req, res, next) => {
      try {
        res.status(201).json({
          success: true,
          data: await service.createProductAndOffer(
            req.auth.user.id,
            req.params.storeId,
            req.body,
            {
              actor: req.auth.user,
              requestId: req.id,
              ipAddress: req.ip,
            },
          ),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    "/stores/:storeId/products/:storeProductId",
    requireCsrf,
    validateParams(offerIdParamSchema),
    validateBody(updateOfferBodySchema),
    async (req, res, next) => {
      try {
        res.json({
          success: true,
          data: await service.updateStoreOffer(
            req.auth.user.id,
            req.params.storeId,
            req.params.storeProductId,
            req.body,
          ),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/stores/:storeId/products/:storeProductId/inventory",
    requireCsrf,
    validateParams(offerIdParamSchema),
    validateBody(adjustInventoryBodySchema),
    async (req, res, next) => {
      try {
        res.json({
          success: true,
          data: await service.adjustInventory(
            req.auth.user.id,
            req.params.storeId,
            req.params.storeProductId,
            req.body,
          ),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/stores/:storeId/inventory/movements",
    validateParams(storeIdParamSchema),
    async (req, res, next) => {
      try {
        res.json({
          success: true,
          data: await service.listInventoryMovements(
            req.auth.user.id,
            req.params.storeId,
          ),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/stores/:storeId/inventory/low-stock",
    validateParams(storeIdParamSchema),
    validateQuery(lowStockQuerySchema),
    async (req, res, next) => {
      try {
        res.json({
          success: true,
          data: await service.listLowStock(
            req.auth.user.id,
            req.params.storeId,
            req.query.threshold,
          ),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get("/orders", async (req, res, next) => {
    try {
      res.json({
        success: true,
        data: await service.listManagerOrders(req.auth.user.id),
      });
    } catch (error) {
      next(error);
    }
  });

  router.patch(
    "/orders/:orderId/status",
    requireCsrf,
    validateParams(orderIdParamSchema),
    validateBody(updateOrderStatusBodySchema),
    async (req, res, next) => {
      try {
        res.json({
          success: true,
          data: await service.updateOrderStatus(
            req.auth.user.id,
            req.params.orderId,
            req.body,
          ),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/stores/:storeId/analytics",
    validateParams(storeIdParamSchema),
    async (req, res, next) => {
      try {
        res.json({
          success: true,
          data: await service.getStoreAnalytics(
            req.auth.user.id,
            req.params.storeId,
          ),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}

export default createManagerRouter;