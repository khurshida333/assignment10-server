// server/src/background/background-policy.js
import { randomUUID } from "node:crypto";
import { hostname as osHostname } from "node:os";
import { z } from "zod";

export const BACKGROUND_TYPE_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
export const BACKGROUND_TYPE_MAX_LENGTH = 120;

export const BACKGROUND_ERROR_CODES = Object.freeze({
  HANDLER_NOT_REGISTERED: "HANDLER_NOT_REGISTERED",
  INVALID_PAYLOAD: "INVALID_PAYLOAD",
  MAX_ATTEMPTS_EXHAUSTED: "MAX_ATTEMPTS_EXHAUSTED",
  HANDLER_TIMEOUT: "HANDLER_TIMEOUT",
  HANDLER_ERROR: "HANDLER_ERROR",
  PERMANENT_HANDLER_ERROR: "PERMANENT_HANDLER_ERROR",
  ABORTED: "ABORTED",
});

export const DEFAULT_WORKER_OPTIONS = Object.freeze({
  maxAttempts: 8,
  baseDelayMs: 30_000,
  maxBackoffMs: 900_000,
  leaseDurationMs: 60_000,
  heartbeatIntervalMs: 20_000,
  handlerTimeoutMs: 120_000,
  concurrency: 5,
  pollIntervalMs: 1_000,
  maxPollBackoffMs: 30_000,
  shutdownTimeoutMs: 10_000,
  reaperBatchSize: 50,
});

const MAX_PAYLOAD_BYTES = 16_384;
const MAX_PAYLOAD_DEPTH = 6;
const MAX_PAYLOAD_KEYS = 100;
const MAX_PAYLOAD_ARRAY_LENGTH = 200;
const MAX_PAYLOAD_STRING_LENGTH = 4_000;
const MAX_ERROR_MESSAGE_LENGTH = 500;
const MAX_ERROR_CODE_LENGTH = 80;

const SENSITIVE_PAYLOAD_KEY_PATTERN =
  /(password|passwd|token|secret|authorization|cookie|credential|api[-_]?key|private[-_]?key)/i;
const CREDENTIAL_VALUE_PATTERNS = Object.freeze([
  /^\$argon2(?:id|i|d)\$/i,
  /^\$2[aby]\$\d{2}\$/i,
  /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/,
  /^Bearer\s+\S+$/i,
]);

export const workerOptionsSchema = z
  .object({
    maxAttempts: z
      .number()
      .int()
      .min(1)
      .max(100)
      .default(DEFAULT_WORKER_OPTIONS.maxAttempts),
    baseDelayMs: z
      .number()
      .int()
      .positive()
      .default(DEFAULT_WORKER_OPTIONS.baseDelayMs),
    maxBackoffMs: z
      .number()
      .int()
      .positive()
      .default(DEFAULT_WORKER_OPTIONS.maxBackoffMs),
    leaseDurationMs: z
      .number()
      .int()
      .positive()
      .default(DEFAULT_WORKER_OPTIONS.leaseDurationMs),
    heartbeatIntervalMs: z
      .number()
      .int()
      .positive()
      .default(DEFAULT_WORKER_OPTIONS.heartbeatIntervalMs),
    handlerTimeoutMs: z
      .number()
      .int()
      .positive()
      .default(DEFAULT_WORKER_OPTIONS.handlerTimeoutMs),
    concurrency: z
      .number()
      .int()
      .min(1)
      .max(100)
      .default(DEFAULT_WORKER_OPTIONS.concurrency),
    pollIntervalMs: z
      .number()
      .int()
      .positive()
      .default(DEFAULT_WORKER_OPTIONS.pollIntervalMs),
    maxPollBackoffMs: z
      .number()
      .int()
      .positive()
      .default(DEFAULT_WORKER_OPTIONS.maxPollBackoffMs),
    shutdownTimeoutMs: z
      .number()
      .int()
      .positive()
      .default(DEFAULT_WORKER_OPTIONS.shutdownTimeoutMs),
    reaperBatchSize: z
      .number()
      .int()
      .min(1)
      .max(1_000)
      .default(DEFAULT_WORKER_OPTIONS.reaperBatchSize),
  })
  .strict()
  .superRefine((options, context) => {
    if (options.heartbeatIntervalMs >= options.leaseDurationMs) {
      context.addIssue({
        code: "custom",
        path: ["heartbeatIntervalMs"],
        message: "heartbeatIntervalMs must be less than leaseDurationMs",
      });
    }

    if (options.baseDelayMs > options.maxBackoffMs) {
      context.addIssue({
        code: "custom",
        path: ["maxBackoffMs"],
        message: "maxBackoffMs must be greater than or equal to baseDelayMs",
      });
    }
  });

export class PermanentHandlerError extends Error {
  constructor(
    message = "The background operation cannot be retried.",
    code = BACKGROUND_ERROR_CODES.PERMANENT_HANDLER_ERROR,
  ) {
    super(message);
    this.name = "PermanentHandlerError";
    this.code = sanitizeErrorCode(
      code,
      BACKGROUND_ERROR_CODES.PERMANENT_HANDLER_ERROR,
    );
    this.retryable = false;
  }
}

export function createHandlerTimeoutError() {
  const error = new Error("The background handler execution timed out.");
  error.name = "HandlerTimeoutError";
  error.code = BACKGROUND_ERROR_CODES.HANDLER_TIMEOUT;
  error.retryable = true;
  return error;
}

export function createAbortError(
  message = "The background operation was aborted.",
) {
  const error = new Error(message);
  error.name = "AbortError";
  error.code = BACKGROUND_ERROR_CODES.ABORTED;
  return error;
}

export function isAbortError(error) {
  return Boolean(
    error &&
    typeof error === "object" &&
    (error.name === "AbortError" ||
      error.code === BACKGROUND_ERROR_CODES.ABORTED ||
      error.code === "ABORT_ERR" ||
      error.code === "EMAIL_ABORTED"),
  );
}

export function validateWorkerOptions(options = {}) {
  return Object.freeze(workerOptionsSchema.parse(options));
}

function clampUnitInterval(value) {
  const number = Number(value);

  if (!Number.isFinite(number)) {
    return 0.5;
  }

  return Math.min(Math.max(number, 0), 0.999_999_999);
}

/**
 * Equal-jitter exponential backoff: [0.5 * cappedExp, 1.0 * cappedExp].
 * `attempt` is the 1-based attempt that just failed.
 */
export function computeRetryDelayMs({
  attempt,
  baseDelayMs = DEFAULT_WORKER_OPTIONS.baseDelayMs,
  maxBackoffMs = DEFAULT_WORKER_OPTIONS.maxBackoffMs,
  random = Math.random,
} = {}) {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new TypeError("attempt must be a positive integer.");
  }

  if (
    !Number.isFinite(baseDelayMs) ||
    baseDelayMs <= 0 ||
    !Number.isFinite(maxBackoffMs) ||
    maxBackoffMs <= 0
  ) {
    throw new TypeError("Backoff delays must be positive finite numbers.");
  }

  const exponent = Math.min(Math.max(attempt - 1, 0), 30);
  const exponential = Math.min(maxBackoffMs, baseDelayMs * 2 ** exponent);
  const sample = clampUnitInterval(random());
  const jittered = Math.floor(exponential / 2 + sample * (exponential / 2));

  return Math.min(maxBackoffMs, Math.max(1, jittered));
}

export function sanitizeErrorCode(
  value,
  fallback = BACKGROUND_ERROR_CODES.HANDLER_ERROR,
) {
  const candidate =
    typeof value === "number" && Number.isFinite(value)
      ? String(value)
      : typeof value === "string"
        ? value.trim()
        : "";

  if (!/^[A-Za-z0-9_]{1,80}$/.test(candidate)) {
    return fallback;
  }

  return candidate.slice(0, MAX_ERROR_CODE_LENGTH);
}

export function sanitizeErrorMessage(
  value,
  maxLength = MAX_ERROR_MESSAGE_LENGTH,
) {
  const raw =
    value instanceof Error
      ? value.message
      : typeof value === "string"
        ? value
        : value == null
          ? ""
          : String(value);

  const withoutControlChars = Array.from(raw, (character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127 ? " " : character;
  }).join("");

  const redacted = withoutControlChars
    .replace(/\bmongodb(?:\+srv)?:\/\/\S+/gi, "[redacted-mongo-uri]")
    .replace(/https?:\/\/[^\s/@]+:[^\s/@]+@\S+/gi, "[redacted-url]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replace(
      /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]+\b/g,
      "[redacted-jwt]",
    )
    .replace(/\$(?:argon2(?:id|i|d)|2[aby])\$[^\s]+/gi, "[redacted-hash]")
    .replace(/\b[a-f0-9]{64}\b/gi, "[redacted-hash]")
    .replace(
      /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
      "[redacted-email]",
    )
    .replace(
      /\b(password|passwd|token|secret|api[-_]?key)\s*[:=]\s*[^\s,;]+/gi,
      "$1=[redacted]",
    )
    .replace(/\s{2,}/g, " ")
    .trim();

  const bounded = redacted || "Background operation failed.";
  return bounded.slice(0, Math.min(maxLength, MAX_ERROR_MESSAGE_LENGTH));
}

export function classifyHandlerError(error) {
  if (isAbortError(error)) {
    return {
      retryable: true,
      code: BACKGROUND_ERROR_CODES.ABORTED,
      message: sanitizeErrorMessage(error),
    };
  }

  if (
    error &&
    typeof error === "object" &&
    (error.name === "HandlerTimeoutError" ||
      error.code === BACKGROUND_ERROR_CODES.HANDLER_TIMEOUT)
  ) {
    return {
      retryable: true,
      code: BACKGROUND_ERROR_CODES.HANDLER_TIMEOUT,
      message: sanitizeErrorMessage(error),
    };
  }

  const retryable =
    error && typeof error === "object" && typeof error.retryable === "boolean"
      ? error.retryable
      : true;

  const fallbackCode = retryable
    ? BACKGROUND_ERROR_CODES.HANDLER_ERROR
    : BACKGROUND_ERROR_CODES.PERMANENT_HANDLER_ERROR;
  const code = sanitizeErrorCode(error?.code, fallbackCode);

  return {
    retryable,
    code,
    message: sanitizeErrorMessage(error),
  };
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isSafePayloadString(value) {
  if (value.length > MAX_PAYLOAD_STRING_LENGTH) {
    return false;
  }

  return !CREDENTIAL_VALUE_PATTERNS.some((pattern) => pattern.test(value));
}

function isSafePayloadValue(value, depth, seen) {
  if (value === null || typeof value === "boolean") {
    return true;
  }

  if (typeof value === "number") {
    return Number.isFinite(value);
  }

  if (typeof value === "string") {
    return isSafePayloadString(value);
  }

  if (value instanceof Date) {
    return !Number.isNaN(value.getTime());
  }

  if (typeof value !== "object" || depth > MAX_PAYLOAD_DEPTH) {
    return false;
  }

  if (seen.has(value)) {
    return false;
  }

  seen.add(value);

  if (Array.isArray(value)) {
    return (
      value.length <= MAX_PAYLOAD_ARRAY_LENGTH &&
      value.every((item) => isSafePayloadValue(item, depth + 1, seen))
    );
  }

  if (!isPlainObject(value)) {
    return false;
  }

  const keys = Object.keys(value);
  if (keys.length > MAX_PAYLOAD_KEYS) {
    return false;
  }

  return keys.every((key) => {
    if (
      key.length === 0 ||
      key.length > 120 ||
      key.startsWith("$") ||
      key.includes(".") ||
      SENSITIVE_PAYLOAD_KEY_PATTERN.test(key)
    ) {
      return false;
    }

    return isSafePayloadValue(value[key], depth + 1, seen);
  });
}

export function isSafePayload(payload) {
  if (!isPlainObject(payload)) {
    return false;
  }

  if (!isSafePayloadValue(payload, 1, new WeakSet())) {
    return false;
  }

  try {
    const serialized = JSON.stringify(payload);
    return (
      typeof serialized === "string" &&
      Buffer.byteLength(serialized, "utf8") <= MAX_PAYLOAD_BYTES
    );
  } catch {
    return false;
  }
}

export function assertSafePayload(payload) {
  if (!isSafePayload(payload)) {
    throw new TypeError("payload must be a safe, bounded plain JSON object.");
  }

  return payload;
}

export function assertValidBackgroundType(value, label = "type") {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > BACKGROUND_TYPE_MAX_LENGTH ||
    !BACKGROUND_TYPE_PATTERN.test(value)
  ) {
    throw new TypeError(
      `${label} must match ${BACKGROUND_TYPE_PATTERN} and be at most ${BACKGROUND_TYPE_MAX_LENGTH} characters.`,
    );
  }

  return value;
}

export function createWorkerId({
  hostname = osHostname(),
  pid = process.pid,
  uuid = randomUUID(),
} = {}) {
  const safeHost =
    String(hostname || "host")
      .replace(/[^A-Za-z0-9_-]/g, "")
      .slice(0, 40) || "host";

  return `worker_${safeHost}_${pid}_${uuid}`.slice(0, 200);
}
