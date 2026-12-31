// server/src/modules/home/home.routes.js
import { z } from "zod";
import { Router } from "express";
import { loadEnv } from "../../config/env.js";
import { createRouteRateLimiter } from "../../middleware/rate-limit.js";
import { validateQuery } from "../../middleware/validate-request.js";
import { createHomeService } from "./home.service.js";

const PUBLIC_READ_POLICY = { windowSeconds: 60, max: 120 };
const emptyQuerySchema = z.strictObject({});

export function createPublicHomeRouter(options = {}) {
  const config = options.config ?? loadEnv();
  const homeService = options.homeService ?? createHomeService({ config });
  const rateLimiters = options.rateLimiters ?? {
    read: createRouteRateLimiter({
      name: "publicHomeRead",
      policy: PUBLIC_READ_POLICY,
      auditMessage: "Public home read rate limited",
    }),
  };

  const router = Router();

  router.get(
    "/",
    rateLimiters.read,
    validateQuery(emptyQuerySchema),
    async (_req, res, next) => {
      try {
        const data = await homeService.getHomeSections();
        res.status(200).json({ success: true, data });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
