// server/src/middleware/validate-request.js
import { RequestValidationError } from "../shared/auth-errors.js";

function formatIssues(issues) {
  return issues.map((issue) => ({
    field: issue.path.length > 0 ? issue.path.join(".") : "request",
    message: issue.message,
  }));
}

export function validateBody(schema) {
  if (!schema || typeof schema.safeParse !== "function") {
    throw new TypeError("A request validation schema is required.");
  }

  return function validateRequestBody(req, _res, next) {
    const result = schema.safeParse(req.body);

    if (!result.success) {
      next(new RequestValidationError(formatIssues(result.error.issues)));
      return;
    }

    req.body = result.data ?? {};
    next();
  };
}

export function validateQuery(schema) {
  if (!schema || typeof schema.safeParse !== "function") {
    throw new TypeError("A request query validation schema is required.");
  }

  return function validateRequestQuery(req, _res, next) {
    const result = schema.safeParse(req.query);

    if (!result.success) {
      next(new RequestValidationError(formatIssues(result.error.issues)));
      return;
    }

    Object.defineProperty(req, "query", {
      value: result.data ?? {},
      writable: true,
      configurable: true,
      enumerable: true,
    });
    next();
  };
}

export function validateParams(schema) {
  if (!schema || typeof schema.safeParse !== "function") {
    throw new TypeError("A request params validation schema is required.");
  }

  return function validateRequestParams(req, _res, next) {
    const result = schema.safeParse(req.params);

    if (!result.success) {
      next(new RequestValidationError(formatIssues(result.error.issues)));
      return;
    }

    Object.defineProperty(req, "params", {
      value: result.data ?? {},
      writable: true,
      configurable: true,
      enumerable: true,
    });
    next();
  };
}
