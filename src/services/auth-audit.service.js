// server/src/services/auth-audit.service.js
import { AUTH_AUDIT_LEVELS } from "../modules/auth/auth.constants.js";

const ALLOWED_CONTEXT_KEYS = Object.freeze([
  "requestId",
  "userId",
  "reason",
  "outcome",
  "ipAddress",
]);
const ALLOWED_LEVELS = new Set(Object.values(AUTH_AUDIT_LEVELS));

function isSafeString(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 200;
}

function sanitizeContext(context) {
  const safe = {};

  if (!context || typeof context !== "object") {
    return safe;
  }

  for (const key of ALLOWED_CONTEXT_KEYS) {
    const value = context[key];

    if (isSafeString(value)) {
      safe[key] = value;
    }
  }

  return safe;
}

export function emitAuthAudit({
  logger,
  level = AUTH_AUDIT_LEVELS.INFO,
  event,
  context,
  message,
}) {
  if (!ALLOWED_LEVELS.has(level) || !isSafeString(event)) {
    return;
  }

  const method = logger?.[level];

  if (typeof method !== "function") {
    return;
  }

  try {
    method.call(
      logger,
      {
        event,
        ...sanitizeContext(context),
      },
      isSafeString(message) ? message : "Authentication event",
    );
  } catch {
    // Audit logging failures must never escape or affect request outcomes.
  }
}
