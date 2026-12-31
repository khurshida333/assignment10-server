// server/src/shared/roles.js

export const ROLES = Object.freeze({
  CUSTOMER: "customer",
  STORE_MANAGER: "store_manager",
  ADMIN: "admin",
});

export const ROLE_VALUES = Object.freeze(Object.values(ROLES));

export const ACCOUNT_STATUSES = Object.freeze({
  ACTIVE: "active",
  INACTIVE: "inactive",
  SUSPENDED: "suspended",
});

export const ACCOUNT_STATUS_VALUES = Object.freeze(
  Object.values(ACCOUNT_STATUSES),
);

export const DEFAULT_PUBLIC_ROLES = Object.freeze([ROLES.CUSTOMER]);

export function isValidRole(role) {
  return typeof role === "string" && ROLE_VALUES.includes(role);
}

export function isValidAccountStatus(status) {
  return typeof status === "string" && ACCOUNT_STATUS_VALUES.includes(status);
}

export function isValidRoleSet(roles) {
  if (!Array.isArray(roles) || roles.length === 0) {
    return false;
  }

  const uniqueRoles = new Set(roles);
  if (uniqueRoles.size !== roles.length) {
    return false;
  }

  if (!roles.every(isValidRole)) {
    return false;
  }

  return (
    !uniqueRoles.has(ROLES.STORE_MANAGER) || uniqueRoles.has(ROLES.CUSTOMER)
  );
}

export function hasRole(roles, requiredRole) {
  return (
    Array.isArray(roles) &&
    isValidRole(requiredRole) &&
    roles.includes(requiredRole)
  );
}

export function hasAnyRole(roles, requiredRoles) {
  return (
    Array.isArray(roles) &&
    Array.isArray(requiredRoles) &&
    requiredRoles.some((role) => hasRole(roles, role))
  );
}
