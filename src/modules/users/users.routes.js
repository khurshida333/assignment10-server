// server/src/modules/users/users.routes.js
import { Router } from "express";
import { loadEnv } from "../../config/env.js";
import { createAuthenticateMiddleware } from "../../middleware/authenticate.js";
import { createRequireCsrf } from "../../middleware/require-csrf.js";
import { validateBody } from "../../middleware/validate-request.js";
import { createAccessTokenService } from "../../services/access-token.service.js";
import { createCsrfService } from "../../services/csrf.service.js";
import { createSessionService } from "../../services/session.service.js";
import { createUsersService } from "./users.service.js";
import { updateMeBodySchema } from "./users.validation.js";

export function createUsersRouter(options = {}) {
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
  const usersService = options.usersService ?? createUsersService();

  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.get("/me", authenticate, async (req, res, next) => {
    try {
      const data = await usersService.getMe(req.auth.user.id);
      res.status(200).json({
        success: true,
        data,
      });
    } catch (error) {
      next(error);
    }
  });

  router.patch(
    "/me",
    authenticate,
    requireCsrf,
    validateBody(updateMeBodySchema),
    async (req, res, next) => {
      try {
        const data = await usersService.updateMe(req.auth.user.id, req.body);
        res.status(200).json({
          success: true,
          data,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}

export default createUsersRouter;
