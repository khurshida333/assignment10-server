// server/src/modules/stores/store.routes.js
import { Router } from "express";
import { loadEnv } from "../../config/env.js";
import { createRouteRateLimiter } from "../../middleware/rate-limit.js";
import {
  validateParams,
  validateQuery,
} from "../../middleware/validate-request.js";
import { createStoreService } from "./store.service.js";
import {
  listPublicStoresQuerySchema,
  storeIdParamSchema,
} from "./store.validation.js";

const PUBLIC_READ_POLICY = { windowSeconds: 60, max: 120 };

export function createPublicStoreRouter(options = {}) {
  const config = options.config ?? loadEnv();
  const storeService = options.storeService ?? createStoreService({ config });
  const rateLimiters = options.rateLimiters ?? {
    read: createRouteRateLimiter({
      name: "publicStoreRead",
      policy: PUBLIC_READ_POLICY,
      auditMessage: "Public store read rate limited",
    }),
  };

  const router = Router();

  router.get(
    "/",
    rateLimiters.read,
    validateQuery(listPublicStoresQuerySchema),
    async (req, res, next) => {
      try {
        const result = await storeService.listPublicStores(req.query);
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
    "/:storeId",
    rateLimiters.read,
    validateParams(storeIdParamSchema),
    async (req, res, next) => {
      try {
        const store = await storeService.getPublicStoreById(req.params.storeId);
        res.status(200).json({
          success: true,
          data: { store },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
