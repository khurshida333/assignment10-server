// server/src/middleware/rate-limit.js
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import {
  AUTH_AUDIT_EVENTS,
  AUTH_AUDIT_LEVELS,
} from "../modules/auth/auth.constants.js";
import { emitAuthAudit } from "../services/auth-audit.service.js";
import { RateLimitError } from "../shared/auth-errors.js";

function getClientIp(req) {
  const address = req.ip ?? req.socket?.remoteAddress ?? "unknown";
  return ipKeyGenerator(address);
}

function retryAfterSeconds(req) {
  const resetTime = req.rateLimit?.resetTime;

  if (!(resetTime instanceof Date)) {
    return null;
  }

  return Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000));
}

export function createAuthRateLimiter({ name, policy, store } = {}) {
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    !policy ||
    !Number.isInteger(policy.windowSeconds) ||
    policy.windowSeconds <= 0 ||
    !Number.isInteger(policy.max) ||
    policy.max <= 0
  ) {
    throw new TypeError("A valid auth rate-limit policy is required.");
  }

  const options = {
    windowMs: policy.windowSeconds * 1000,
    limit: policy.max,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    identifier: name,
    keyGenerator(req) {
      return getClientIp(req);
    },
    handler(req, res, next) {
      const retryAfter = retryAfterSeconds(req);

      if (retryAfter !== null) {
        res.setHeader("Retry-After", String(retryAfter));
      }

      emitAuthAudit({
        logger: req.log,
        level: AUTH_AUDIT_LEVELS.WARN,
        event: AUTH_AUDIT_EVENTS.RATE_LIMITED,
        context: {
          requestId: req.id,
          reason: "rate_limit",
        },
        message: "Authentication request rate limited",
      });

      next(new RateLimitError());
    },
  };

  if (store) {
    options.store = store;
  }

  return rateLimit(options);
}

export function createRouteRateLimiter({
  name,
  policy,
  store,
  auditMessage = "Request rate limited",
  auditEvent = AUTH_AUDIT_EVENTS.RATE_LIMITED,
} = {}) {
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    !policy ||
    !Number.isInteger(policy.windowSeconds) ||
    policy.windowSeconds <= 0 ||
    !Number.isInteger(policy.max) ||
    policy.max <= 0
  ) {
    throw new TypeError("A valid rate-limit policy is required.");
  }

  const options = {
    windowMs: policy.windowSeconds * 1000,
    limit: policy.max,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    identifier: name,
    keyGenerator(req) {
      return getClientIp(req);
    },
    handler(req, res, next) {
      const retryAfter = retryAfterSeconds(req);

      if (retryAfter !== null) {
        res.setHeader("Retry-After", String(retryAfter));
      }

      emitAuthAudit({
        logger: req.log,
        level: AUTH_AUDIT_LEVELS.WARN,
        event: auditEvent,
        context: {
          requestId: req.id,
          reason: "rate_limit",
        },
        message: auditMessage,
      });

      next(new RateLimitError());
    },
  };

  if (store) {
    options.store = store;
  }

  return rateLimit(options);
}

export function createAuthRateLimiters({ config, stores = {} } = {}) {
  const policies = config?.AUTH_RATE_LIMITS;

  if (!policies) {
    throw new TypeError(
      "Auth rate limiting requires validated AUTH_RATE_LIMITS configuration.",
    );
  }

  return Object.freeze({
    registration: createAuthRateLimiter({
      name: "registration",
      policy: policies.registration,
      store: stores.registration,
    }),
    login: createAuthRateLimiter({
      name: "login",
      policy: policies.login,
      store: stores.login,
    }),
    refresh: createAuthRateLimiter({
      name: "refresh",
      policy: policies.refresh,
      store: stores.refresh,
    }),
    logout: createAuthRateLimiter({
      name: "logout",
      policy: policies.logout,
      store: stores.logout,
    }),
    logoutAll: createAuthRateLimiter({
      name: "logoutAll",
      policy: policies.logoutAll,
      store: stores.logoutAll,
    }),
    me: createAuthRateLimiter({
      name: "me",
      policy: policies.me,
      store: stores.me,
    }),
  });
}
