// server/src/shared/auth-errors.js

export const AUTH_ERROR_CODES = Object.freeze({
  UNAUTHENTICATED: "UNAUTHENTICATED",
  INVALID_CREDENTIALS: "INVALID_CREDENTIALS",
  FORBIDDEN: "FORBIDDEN",
  VALIDATION_ERROR: "VALIDATION_ERROR",
  CONFLICT: "CONFLICT",
  RATE_LIMITED: "RATE_LIMITED",
  SERVICE_UNAVAILABLE: "SERVICE_UNAVAILABLE",
});

export const AUTH_ERROR_MESSAGES = Object.freeze({
  UNAUTHENTICATED: "Authentication is required.",
  INVALID_CREDENTIALS: "Invalid email or password.",
  FORBIDDEN: "You do not have permission to perform this action.",
  VALIDATION_ERROR: "The request could not be processed.",
  CONFLICT: "Registration could not be completed.",
  RATE_LIMITED: "Too many requests. Please try again later.",
  SERVICE_UNAVAILABLE: "The service is temporarily unavailable.",
});

export class AuthenticationError extends Error {
  constructor() {
    super(AUTH_ERROR_MESSAGES.UNAUTHENTICATED);
    this.name = "AuthenticationError";
    this.statusCode = 401;
    this.code = AUTH_ERROR_CODES.UNAUTHENTICATED;
    this.expose = true;
  }
}

export class InvalidCredentialsError extends Error {
  constructor() {
    super(AUTH_ERROR_MESSAGES.INVALID_CREDENTIALS);
    this.name = "InvalidCredentialsError";
    this.statusCode = 401;
    this.code = AUTH_ERROR_CODES.INVALID_CREDENTIALS;
    this.expose = true;
  }
}

export class AuthenticationConflictError extends Error {
  constructor() {
    super(AUTH_ERROR_MESSAGES.CONFLICT);
    this.name = "AuthenticationConflictError";
    this.statusCode = 409;
    this.code = AUTH_ERROR_CODES.CONFLICT;
    this.expose = true;
  }
}

export class RequestValidationError extends Error {
  constructor(details) {
    super(AUTH_ERROR_MESSAGES.VALIDATION_ERROR);
    this.name = "RequestValidationError";
    this.statusCode = 400;
    this.code = AUTH_ERROR_CODES.VALIDATION_ERROR;
    this.expose = true;
    this.details = details;
  }
}

export class RateLimitError extends Error {
  constructor() {
    super(AUTH_ERROR_MESSAGES.RATE_LIMITED);
    this.name = "RateLimitError";
    this.statusCode = 429;
    this.code = AUTH_ERROR_CODES.RATE_LIMITED;
    this.expose = true;
  }
}

export class ServiceUnavailableError extends Error {
  constructor() {
    super(AUTH_ERROR_MESSAGES.SERVICE_UNAVAILABLE);
    this.name = "ServiceUnavailableError";
    this.statusCode = 503;
    this.code = AUTH_ERROR_CODES.SERVICE_UNAVAILABLE;
    this.expose = true;
  }
}

export class AuthorizationError extends Error {
  constructor() {
    super(AUTH_ERROR_MESSAGES.FORBIDDEN);
    this.name = "AuthorizationError";
    this.statusCode = 403;
    this.code = AUTH_ERROR_CODES.FORBIDDEN;
    this.expose = true;
  }
}

export function createAuthenticationError() {
  return new AuthenticationError();
}

export function createAuthorizationError() {
  return new AuthorizationError();
}
