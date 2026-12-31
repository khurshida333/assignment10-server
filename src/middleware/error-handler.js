// server/src/middleware/error-handler.js
import { randomUUID } from "node:crypto";

function mapKnownError(error) {
  if (!error || typeof error !== "object") {
    return null;
  }

  if (
    error.type === "entity.parse.failed" ||
    (error instanceof SyntaxError && error.status === 400)
  ) {
    return {
      statusCode: 400,
      code: "VALIDATION_ERROR",
      message: "Request body contains invalid JSON.",
    };
  }

  if (error.type === "entity.too.large" || error.status === 413) {
    return {
      statusCode: 413,
      code: "PAYLOAD_TOO_LARGE",
      message: "Request body is too large.",
    };
  }

  if (
    error.type === "encoding.unsupported" ||
    error.type === "charset.unsupported"
  ) {
    return {
      statusCode: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "Request content type or encoding is not supported.",
    };
  }

  const statusCode = error.statusCode ?? error.status;

  if (
    error.expose === true &&
    Number.isInteger(statusCode) &&
    statusCode >= 400 &&
    statusCode <= 599
  ) {
    return {
      statusCode,
      code: typeof error.code === "string" ? error.code : "VALIDATION_ERROR",
      message:
        typeof error.message === "string" && error.message.length > 0
          ? error.message
          : "The request could not be processed.",
      details: error.details,
      exposeDetails: true,
    };
  }

  return null;
}

function resolveError(error) {
  const known = mapKnownError(error);

  if (known) {
    return {
      ...known,
      exposeDetails: known.exposeDetails === true,
    };
  }

  return {
    statusCode: 500,
    code: "INTERNAL_ERROR",
    message: "An unexpected error occurred.",
    details: undefined,
    exposeDetails: false,
  };
}

export function createErrorHandler({ isProduction = true } = {}) {
  return function errorHandler(error, req, res, next) {
    if (res.headersSent) {
      next(error);
      return;
    }

    const mapped = resolveError(error);
    const requestId = req.id ?? `req_${randomUUID()}`;

    if (mapped.statusCode >= 500) {
      req.log?.error?.({ err: error, requestId }, "Unhandled request error");
    } else {
      req.log?.warn?.(
        {
          code: mapped.code,
          requestId,
          statusCode: mapped.statusCode,
        },
        "Request rejected",
      );
    }

    const includeDetails =
      mapped.details !== undefined && (mapped.exposeDetails || !isProduction);

    const errorBody = {
      code: mapped.code,
      message: mapped.message,
      requestId,
    };

    if (includeDetails) {
      errorBody.details = mapped.details;
    }

    res.status(mapped.statusCode).json({
      success: false,
      error: errorBody,
    });
  };
}
