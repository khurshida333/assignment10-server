// server/src/shared/api-errors.js
import { AUTH_ERROR_CODES, AUTH_ERROR_MESSAGES } from "./auth-errors.js";

export const API_ERROR_CODES = Object.freeze({
  ...AUTH_ERROR_CODES,
  RESOURCE_NOT_FOUND: "RESOURCE_NOT_FOUND",
  RESOURCE_ACCESS_DENIED: "RESOURCE_ACCESS_DENIED",
  BUSINESS_RULE_VIOLATION: "BUSINESS_RULE_VIOLATION",
  INVALID_STATE_TRANSITION: "INVALID_STATE_TRANSITION",
  CONFLICT: "CONFLICT",
  UPSTREAM_PROVIDER_ERROR: "UPSTREAM_PROVIDER_ERROR",
});

export const API_ERROR_MESSAGES = Object.freeze({
  ...AUTH_ERROR_MESSAGES,
  RESOURCE_NOT_FOUND: "The requested resource was not found.",
  RESOURCE_ACCESS_DENIED: "Resource not owned or assigned.",
  BUSINESS_RULE_VIOLATION: "Request violates business policy.",
  INVALID_STATE_TRANSITION: "State transition is not allowed.",
  CONFLICT: "State or uniqueness conflict.",
  UPSTREAM_PROVIDER_ERROR:
    "An error occurred with an upstream service provider.",
});

export class ApiError extends Error {
  constructor(statusCode, code, message, { details, expose = true } = {}) {
    super(message);
    this.name = "ApiError";
    this.statusCode = statusCode;
    this.code = code;
    this.expose = expose;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

export class ResourceNotFoundError extends ApiError {
  constructor(message = API_ERROR_MESSAGES.RESOURCE_NOT_FOUND) {
    super(404, API_ERROR_CODES.RESOURCE_NOT_FOUND, message);
    this.name = "ResourceNotFoundError";
  }
}

export class ResourceAccessDeniedError extends ApiError {
  constructor(message = API_ERROR_MESSAGES.RESOURCE_ACCESS_DENIED) {
    super(403, API_ERROR_CODES.RESOURCE_ACCESS_DENIED, message);
    this.name = "ResourceAccessDeniedError";
  }
}

export class BusinessRuleError extends ApiError {
  constructor(message = API_ERROR_MESSAGES.BUSINESS_RULE_VIOLATION, details) {
    super(422, API_ERROR_CODES.BUSINESS_RULE_VIOLATION, message, { details });
    this.name = "BusinessRuleError";
  }
}

export class InvalidStateTransitionError extends ApiError {
  constructor(message = API_ERROR_MESSAGES.INVALID_STATE_TRANSITION) {
    super(400, API_ERROR_CODES.INVALID_STATE_TRANSITION, message);
    this.name = "InvalidStateTransitionError";
  }
}

export class ConflictError extends ApiError {
  constructor(message = API_ERROR_MESSAGES.CONFLICT) {
    super(409, API_ERROR_CODES.CONFLICT, message);
    this.name = "ConflictError";
  }
}

export class UpstreamServiceError extends ApiError {
  constructor(message = API_ERROR_MESSAGES.UPSTREAM_PROVIDER_ERROR) {
    super(502, API_ERROR_CODES.UPSTREAM_PROVIDER_ERROR, message);
    this.name = "UpstreamServiceError";
  }
}
