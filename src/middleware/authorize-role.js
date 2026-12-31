// server/src/middleware/authorize-role.js
import {
  AuthenticationError,
  AuthorizationError,
} from "../shared/auth-errors.js";
import { hasAnyRole, isValidRole } from "../shared/roles.js";

export function authorizeRole(...allowedRoles) {
  if (allowedRoles.length === 0) {
    throw new TypeError("authorizeRole requires at least one allowed role.");
  }

  const roles = [...new Set(allowedRoles)];

  if (!roles.every(isValidRole)) {
    throw new TypeError("authorizeRole received an unsupported role.");
  }

  const allowed = Object.freeze(roles);

  return function requireRole(req, _res, next) {
    const user = req.auth?.user ?? req.user;

    if (!user || typeof user !== "object") {
      next(new AuthenticationError());
      return;
    }

    if (!hasAnyRole(user.roles, allowed)) {
      next(new AuthorizationError());
      return;
    }

    next();
  };
}

export default authorizeRole;
