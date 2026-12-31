// server/src/modules/auth/auth.constants.js

export const AUTH_AUDIT_EVENTS = Object.freeze({
  REGISTER_SUCCEEDED: "auth.register_succeeded",
  REGISTER_FAILED: "auth.register_failed",
  LOGIN_SUCCEEDED: "auth.login_succeeded",
  LOGIN_FAILED: "auth.login_failed",
  REFRESH_SUCCEEDED: "auth.refresh_succeeded",
  REFRESH_FAILED: "auth.refresh_failed",
  REFRESH_CSRF_REJECTED: "auth.refresh_csrf_rejected",
  LOGOUT_SUCCEEDED: "auth.logout_succeeded",
  LOGOUT_FAILED: "auth.logout_failed",
  LOGOUT_ALL_SUCCEEDED: "auth.logout_all_succeeded",
  LOGOUT_ALL_FAILED: "auth.logout_all_failed",
  CSRF_REJECTED: "auth.csrf_rejected",
  RATE_LIMITED: "auth.rate_limited",
  SESSION_ISSUANCE_FAILED: "auth.session_issuance_failed",
});

export const AUTH_AUDIT_LEVELS = Object.freeze({
  INFO: "info",
  WARN: "warn",
  ERROR: "error",
});

export const AUTH_RATE_LIMIT_POLICIES = Object.freeze([
  "registration",
  "login",
  "refresh",
  "logout",
  "logoutAll",
  "me",
]);
