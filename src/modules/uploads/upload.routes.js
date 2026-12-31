// server/src/modules/uploads/upload.routes.js
import { Router } from "express";
import { loadEnv } from "../../config/env.js";
import { createAuthenticateMiddleware } from "../../middleware/authenticate.js";
import { authorizeRole } from "../../middleware/authorize-role.js";
import { createRouteRateLimiter } from "../../middleware/rate-limit.js";
import { createRequireCsrf } from "../../middleware/require-csrf.js";
import { validateBody } from "../../middleware/validate-request.js";
import { createAccessTokenService } from "../../services/access-token.service.js";
import { createCsrfService } from "../../services/csrf.service.js";
import { createSessionService } from "../../services/session.service.js";
import { buildUploadSignature } from "../../infrastructure/cloudinary/cloudinary-signer.js";
import { verifyUploadedAsset } from "../../infrastructure/cloudinary/cloudinary-verifier.js";
import { ServiceUnavailableError } from "../../shared/auth-errors.js";
import {
  signatureBodySchema,
  completeBodySchema,
} from "./upload.validation.js";

const SIGNATURE_POLICY = { windowSeconds: 3600, max: 20 };
const COMPLETE_POLICY = { windowSeconds: 3600, max: 40 };

export function createUploadRouter(options = {}) {
  const config = options.config ?? loadEnv();
  const logger = options.logger;
  const now = options.now ?? (() => new Date());
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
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
  const limits = options.rateLimiters ?? {
    signature: createRouteRateLimiter({
      name: "uploadSignature",
      policy: SIGNATURE_POLICY,
      auditMessage: "Upload signature rate limited",
    }),
    complete: createRouteRateLimiter({
      name: "uploadComplete",
      policy: COMPLETE_POLICY,
      auditMessage: "Upload complete rate limited",
    }),
  };

  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.post(
    "/signature",
    limits.signature,
    authenticate,
    requireCsrf,
    authorizeRole("admin"),
    validateBody(signatureBodySchema),
    (req, res, next) => {
      try {
        const cloudinary = config.CLOUDINARY;
        if (!cloudinary || !cloudinary.enabled) {
          throw new ServiceUnavailableError();
        }

        const { cloudName, apiKey, apiSecret } = cloudinary;
        const { purpose } = req.body;
        const userId = req.auth.user.id;

        const payload = buildUploadSignature({
          purpose,
          userId,
          cloudName,
          apiKey,
          apiSecret,
          now: now(),
        });

        res.status(200).json({
          success: true,
          data: payload,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/complete",
    limits.complete,
    authenticate,
    requireCsrf,
    authorizeRole("admin"),
    validateBody(completeBodySchema),
    async (req, res, next) => {
      try {
        const cloudinary = config.CLOUDINARY;
        if (!cloudinary || !cloudinary.enabled) {
          throw new ServiceUnavailableError();
        }

        const { cloudName, apiKey, apiSecret } = cloudinary;
        const { purpose, publicId } = req.body;
        const userId = req.auth.user.id;

        const verified = await verifyUploadedAsset({
          publicId,
          expectedUserId: userId,
          expectedPurpose: purpose,
          cloudName,
          apiKey,
          apiSecret,
          fetchImpl,
        });

        res.status(200).json({
          success: true,
          data: verified,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}

export default createUploadRouter;
