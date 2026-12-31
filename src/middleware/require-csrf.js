// server/src/middleware/require-csrf.js
import {
  AUTH_AUDIT_EVENTS,
  AUTH_AUDIT_LEVELS,
} from "../modules/auth/auth.constants.js";
import { emitAuthAudit } from "../services/auth-audit.service.js";
import { AuthorizationError } from "../shared/auth-errors.js";

const CSRF_HEADER_NAME = "X-CSRF-Token";

function readCsrfHeader(req) {
  const value = req.get?.(CSRF_HEADER_NAME);
  return typeof value === "string" && value.length > 0 ? value : null;
}

function rejectCsrf(req, next, reason, event) {
  emitAuthAudit({
    logger: req.log,
    level: AUTH_AUDIT_LEVELS.WARN,
    event,
    context: {
      requestId: req.id,
      reason,
    },
    message: "CSRF validation failed",
  });
  next(new AuthorizationError());
}

export function createRequireCsrf({ csrfService } = {}) {
  if (!csrfService) {
    throw new TypeError("CSRF middleware requires a CSRF service.");
  }

  return function requireCsrf(req, _res, next) {
    const token = readCsrfHeader(req);
    const tokenFamilyId = req.auth?.session?.tokenFamilyId;

    if (!token || !tokenFamilyId) {
      rejectCsrf(req, next, "missing", AUTH_AUDIT_EVENTS.CSRF_REJECTED);
      return;
    }

    const result = csrfService.verifyToken(token, tokenFamilyId);

    if (!result.valid) {
      rejectCsrf(req, next, "invalid", AUTH_AUDIT_EVENTS.CSRF_REJECTED);
      return;
    }

    next();
  };
}

export function createValidateRefreshCsrf({
  csrfService,
  sessionService,
} = {}) {
  if (!csrfService || !sessionService) {
    throw new TypeError(
      "Refresh CSRF middleware requires CSRF and session services.",
    );
  }

  return async function validateRefreshCsrf(req, _res, next) {
    const token = readCsrfHeader(req);

    if (!token) {
      rejectCsrf(req, next, "missing", AUTH_AUDIT_EVENTS.REFRESH_CSRF_REJECTED);
      return;
    }

    const result = csrfService.verifyRefreshToken(token);

    if (!result.valid) {
      rejectCsrf(req, next, "invalid", AUTH_AUDIT_EVENTS.REFRESH_CSRF_REJECTED);
      return;
    }

    let refreshTokenFamilyId;

    try {
      refreshTokenFamilyId = await sessionService.getRefreshTokenFamily(
        req.refreshToken,
      );
    } catch (error) {
      next(error);
      return;
    }

    if (refreshTokenFamilyId !== result.tokenFamilyId) {
      rejectCsrf(
        req,
        next,
        "family_mismatch",
        AUTH_AUDIT_EVENTS.REFRESH_CSRF_REJECTED,
      );
      return;
    }

    req.refreshCsrf = {
      tokenFamilyId: result.tokenFamilyId,
      expiresAt: result.expiresAt,
    };
    next();
  };
}

export { CSRF_HEADER_NAME };
