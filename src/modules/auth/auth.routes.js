// server/src/modules/auth/auth.routes.js
import { Router } from "express";
import { loadEnv } from "../../config/env.js";
import { createAuthenticateMiddleware } from "../../middleware/authenticate.js";
import { createAuthRateLimiters } from "../../middleware/rate-limit.js";
import {
  createRequireCsrf,
  createValidateRefreshCsrf,
} from "../../middleware/require-csrf.js";
import { validateBody } from "../../middleware/validate-request.js";
import { createAccessTokenService } from "../../services/access-token.service.js";
import { emitAuthAudit } from "../../services/auth-audit.service.js";
import { createCsrfService } from "../../services/csrf.service.js";
import { createSessionService } from "../../services/session.service.js";
import { AUTH_AUDIT_EVENTS, AUTH_AUDIT_LEVELS } from "./auth.constants.js";
import { createAuthService } from "./auth.service.js";
import {
  googleBodySchema,
  loginBodySchema,
  registerBodySchema,
} from "./auth.validation.js";
import {
  AuthenticationError,
  AuthenticationConflictError,
  InvalidCredentialsError,
  ServiceUnavailableError,
} from "../../shared/auth-errors.js";
import {
  REFRESH_COOKIE_NAME,
  clearAuthCookies,
  readCookie,
  serializeAccessCookie,
  serializeRefreshCookie,
  setAuthCookieHeaders,
} from "../../shared/cookies.js";

function remainingCookieLifetimeMs(expiresAt, currentTime) {
  const remainingMs = Math.max(
    0,
    new Date(expiresAt).getTime() - currentTime.getTime(),
  );

  return Math.ceil(remainingMs / 1000) * 1000;
}

function setSessionCookies(res, config, result, now) {
  const currentTime = now();
  const issuedAt = new Date(currentTime.getTime());
  const refreshMaxAgeMs = remainingCookieLifetimeMs(
    result.refreshExpiresAt,
    currentTime,
  );
  const accessMaxAgeMs = Math.min(
    remainingCookieLifetimeMs(result.accessExpiresAt, currentTime),
    refreshMaxAgeMs,
  );

  const accessCookieHeader = serializeAccessCookie(result.accessToken, config, {
    maxAgeMs: accessMaxAgeMs,
    issuedAt,
  });
  const refreshCookieHeader = serializeRefreshCookie(
    result.refreshToken,
    config,
    { maxAgeMs: refreshMaxAgeMs, issuedAt },
  );

  setAuthCookieHeaders(res, [accessCookieHeader, refreshCookieHeader]);
}

function sessionResponse(result) {
  return {
    user: result.user,
    csrfToken: result.csrfToken,
    refreshCsrfToken: result.refreshCsrfToken,
  };
}

function requestContext(req) {
  return {
    requestId: req.id,
    ipAddress: req.ip,
    userAgent: req.get("user-agent"),
    logger: req.log,
  };
}

function assertRevocationConfirmed(result) {
  if (
    !result ||
    typeof result !== "object" ||
    !Number.isInteger(result.revokedCount) ||
    result.revokedCount < 0
  ) {
    throw new Error("Session revocation was not confirmed.");
  }

  return result;
}

function requireRefreshCookie(req, _res, next) {
  const refreshToken = readCookie(req, REFRESH_COOKIE_NAME);

  if (!refreshToken) {
    next(new AuthenticationError());
    return;
  }

  req.refreshToken = refreshToken;
  next();
}

export function createAuthRouter(options = {}) {
  const config = options.config ?? loadEnv();
  const logger = options.logger;
  const sessionService =
    options.sessionService ?? createSessionService({ config, logger });
  const accessTokenService =
    options.accessTokenService ?? createAccessTokenService({ config });
  const csrfService = options.csrfService ?? createCsrfService({ config });
  const now = options.now ?? (() => new Date());
  const authService =
    options.authService ??
    createAuthService({
      config,
      sessionService,
      accessTokenService,
      csrfService,
      verifyGoogleIdToken: options.verifyGoogleIdToken,
      now,
    });
  const authenticate =
    options.authenticate ??
    createAuthenticateMiddleware({
      config,
      accessTokenService,
      sessionService,
    });
  const rateLimiters =
    options.rateLimiters ?? createAuthRateLimiters({ config });
  const requireCsrf = createRequireCsrf({ csrfService });
  const validateRefreshCsrf = createValidateRefreshCsrf({
    csrfService,
    sessionService,
  });
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.post(
    "/register",
    rateLimiters.registration,
    validateBody(registerBodySchema),
    async (req, res, next) => {
      try {
        const result = await authService.register(
          req.body,
          requestContext(req),
        );

        setSessionCookies(res, config, result, now);
        emitAuthAudit({
          logger: req.log,
          event: AUTH_AUDIT_EVENTS.REGISTER_SUCCEEDED,
          context: {
            requestId: req.id,
            userId: result.user.id,
            outcome: "success",
          },
          message: "Customer registration succeeded",
        });
        res.status(201).json({
          success: true,
          data: sessionResponse(result),
        });
      } catch (error) {
        if (error instanceof AuthenticationConflictError) {
          emitAuthAudit({
            logger: req.log,
            level: AUTH_AUDIT_LEVELS.WARN,
            event: AUTH_AUDIT_EVENTS.REGISTER_FAILED,
            context: {
              requestId: req.id,
              reason: "conflict",
            },
            message: "Registration rejected",
          });
          next(error);
          return;
        }

        if (error instanceof ServiceUnavailableError) {
          next(error);
          return;
        }

        next(new ServiceUnavailableError());
      }
    },
  );

  router.post(
    "/login",
    rateLimiters.login,
    validateBody(loginBodySchema),
    async (req, res, next) => {
      try {
        const result = await authService.login(req.body, requestContext(req));

        setSessionCookies(res, config, result, now);
        emitAuthAudit({
          logger: req.log,
          event: AUTH_AUDIT_EVENTS.LOGIN_SUCCEEDED,
          context: {
            requestId: req.id,
            userId: result.user.id,
            outcome: "success",
          },
          message: "Login succeeded",
        });
        res.status(200).json({
          success: true,
          data: sessionResponse(result),
        });
      } catch (error) {
        if (error instanceof InvalidCredentialsError) {
          emitAuthAudit({
            logger: req.log,
            level: AUTH_AUDIT_LEVELS.WARN,
            event: AUTH_AUDIT_EVENTS.LOGIN_FAILED,
            context: {
              requestId: req.id,
              reason: "invalid_credentials",
              outcome: "failure",
            },
            message: "Login rejected",
          });
          next(error);
          return;
        }

        if (error instanceof ServiceUnavailableError) {
          next(error);
          return;
        }

        next(new ServiceUnavailableError());
      }
    },
  );

  router.post(
    "/google",
    rateLimiters.login,
    validateBody(googleBodySchema),
    async (req, res, next) => {
      try {
        const result = await authService.loginWithGoogle(
          req.body,
          requestContext(req),
        );

        setSessionCookies(res, config, result, now);
        emitAuthAudit({
          logger: req.log,
          event: AUTH_AUDIT_EVENTS.LOGIN_SUCCEEDED,
          context: {
            requestId: req.id,
            userId: result.user.id,
            outcome: "success",
          },
          message: "Google login succeeded",
        });
        res.status(200).json({
          success: true,
          data: sessionResponse(result),
        });
      } catch (error) {
        if (error instanceof InvalidCredentialsError) {
          emitAuthAudit({
            logger: req.log,
            level: AUTH_AUDIT_LEVELS.WARN,
            event: AUTH_AUDIT_EVENTS.LOGIN_FAILED,
            context: {
              requestId: req.id,
              reason: "invalid_google_token",
              outcome: "failure",
            },
            message: "Google login rejected",
          });
          next(error);
          return;
        }

        if (error instanceof ServiceUnavailableError) {
          next(error);
          return;
        }

        next(new ServiceUnavailableError());
      }
    },
  );

  router.post(
    "/refresh",
    rateLimiters.refresh,
    requireRefreshCookie,
    validateRefreshCsrf,
    async (req, res, next) => {
      let prepared;
      try {
        prepared = await authService.prepareRefresh(
          req.refreshToken,
          requestContext(req),
        );
      } catch (error) {
        if (
          error instanceof AuthenticationError ||
          error instanceof ServiceUnavailableError
        ) {
          emitAuthAudit({
            logger: req.log,
            level:
              error instanceof ServiceUnavailableError
                ? AUTH_AUDIT_LEVELS.ERROR
                : AUTH_AUDIT_LEVELS.WARN,
            event: AUTH_AUDIT_EVENTS.REFRESH_FAILED,
            context: {
              requestId: req.id,
              reason:
                error instanceof ServiceUnavailableError
                  ? "service_unavailable"
                  : "rejected",
              outcome: "failure",
            },
            message: "Refresh rotation preparation failed",
          });
          next(error);
          return;
        }

        next(new ServiceUnavailableError());
        return;
      }

      try {
        await authService.commitRefresh(prepared);
      } catch (error) {
        if (
          error instanceof AuthenticationError ||
          error instanceof ServiceUnavailableError
        ) {
          emitAuthAudit({
            logger: req.log,
            level:
              error instanceof ServiceUnavailableError
                ? AUTH_AUDIT_LEVELS.ERROR
                : AUTH_AUDIT_LEVELS.WARN,
            event: AUTH_AUDIT_EVENTS.REFRESH_FAILED,
            context: {
              requestId: req.id,
              reason:
                error instanceof ServiceUnavailableError
                  ? "service_unavailable"
                  : "rejected",
              outcome: "failure",
            },
            message: "Refresh rotation commit failed",
          });
          next(error);
          return;
        }

        next(new ServiceUnavailableError());
        return;
      }

      try {
        setAuthCookieHeaders(res, [
          prepared.accessCookieHeader,
          prepared.refreshCookieHeader,
        ]);
        try {
          emitAuthAudit({
            logger: req.log,
            event: AUTH_AUDIT_EVENTS.REFRESH_SUCCEEDED,
            context: {
              requestId: req.id,
              userId: prepared.user.id,
              outcome: "success",
            },
            message: "Refresh rotation succeeded",
          });
        } catch {
          // Audit emission must never fail the refresh response.
        }
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.status(200).send(prepared.responseBody);
      } catch (deliveryError) {
        try {
          if (!res.headersSent) {
            res.removeHeader("Set-Cookie");
          }
        } catch {
          // Header cleanup is best effort.
        }
        next(deliveryError);
      }
    },
  );

  router.post(
    "/logout",
    rateLimiters.logout,
    authenticate,
    requireCsrf,
    async (req, res, next) => {
      try {
        const revocation = await authService.logout({
          userId: req.auth.user.id,
          tokenFamilyId: req.auth.session.tokenFamilyId,
        });
        assertRevocationConfirmed(revocation);
      } catch {
        emitAuthAudit({
          logger: req.log,
          level: AUTH_AUDIT_LEVELS.ERROR,
          event: AUTH_AUDIT_EVENTS.LOGOUT_FAILED,
          context: {
            requestId: req.id,
            userId: req.auth.user.id,
            reason: "revocation_unconfirmed",
            outcome: "failure",
          },
          message: "Logout revocation could not be confirmed",
        });
        next(new ServiceUnavailableError());
        return;
      }

      clearAuthCookies(res, config);
      emitAuthAudit({
        logger: req.log,
        event: AUTH_AUDIT_EVENTS.LOGOUT_SUCCEEDED,
        context: {
          requestId: req.id,
          userId: req.auth.user.id,
          outcome: "success",
        },
        message: "Logout succeeded",
      });
      res.status(200).json({ success: true, data: {} });
    },
  );

  router.post(
    "/logout-all",
    rateLimiters.logoutAll,
    authenticate,
    requireCsrf,
    async (req, res, next) => {
      try {
        const revocation = await authService.logoutAll({
          userId: req.auth.user.id,
        });
        assertRevocationConfirmed(revocation);
      } catch {
        emitAuthAudit({
          logger: req.log,
          level: AUTH_AUDIT_LEVELS.ERROR,
          event: AUTH_AUDIT_EVENTS.LOGOUT_ALL_FAILED,
          context: {
            requestId: req.id,
            userId: req.auth.user.id,
            reason: "revocation_unconfirmed",
            outcome: "failure",
          },
          message: "Logout-all revocation could not be confirmed",
        });
        next(new ServiceUnavailableError());
        return;
      }

      clearAuthCookies(res, config);
      emitAuthAudit({
        logger: req.log,
        event: AUTH_AUDIT_EVENTS.LOGOUT_ALL_SUCCEEDED,
        context: {
          requestId: req.id,
          userId: req.auth.user.id,
          outcome: "success",
        },
        message: "Logout-all succeeded",
      });
      res.status(200).json({ success: true, data: {} });
    },
  );

  router.get("/me", rateLimiters.me, authenticate, (req, res, next) => {
    try {
      const tokenFamilyId = req.auth.session.tokenFamilyId;
      const expiresAt = req.auth.session.expiresAt;
      const csrfToken = csrfService.generateToken(tokenFamilyId, {
        expiresAt,
      });
      const refreshCsrfToken = csrfService.generateRefreshToken(tokenFamilyId, {
        expiresAt,
      });

      res.status(200).json({
        success: true,
        data: {
          user: req.auth.user,
          csrfToken,
          refreshCsrfToken,
        },
      });
    } catch {
      next(new ServiceUnavailableError());
    }
  });

  return router;
}

export default createAuthRouter;
