// server/src/middleware/not-found.js
export function notFound(req, _res, next) {
  const error = new Error("The requested resource was not found.");
  error.statusCode = 404;
  error.code = "RESOURCE_NOT_FOUND";
  error.expose = true;
  next(error);
}
