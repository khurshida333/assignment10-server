//server/src/modules/notifications/notifications.routes.js
import { Router } from "express";
import { loadEnv } from "../../config/env.js";
import { createAuthenticateMiddleware } from "../../middleware/authenticate.js";
import { createRequireCsrf } from "../../middleware/require-csrf.js";
import { createAccessTokenService } from "../../services/access-token.service.js";
import { createCsrfService } from "../../services/csrf.service.js";
import { createSessionService } from "../../services/session.service.js";
import { createNotificationsService } from "./notifications.service.js";

export function createNotificationsRouter(options = {}) {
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
    options.notificationsService ?? createNotificationsService();

  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.get("/", authenticate, async (req, res, next) => {
    try {
      const unreadOnly = req.query.unreadOnly === "true";
      const data = await service.listForUser(req.auth.user, { unreadOnly });
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  router.patch(
    "/read-all",
    authenticate,
    requireCsrf,
    async (req, res, next) => {
      try {
        const data = await service.markAllRead(req.auth.user);
        res.status(200).json({ success: true, data });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    "/:notificationId/read",
    authenticate,
    requireCsrf,
    async (req, res, next) => {
      try {
        const data = await service.markRead(
          req.auth.user,
          req.params.notificationId,
        );
        res.status(200).json({ success: true, data });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}

export default createNotificationsRouter;
