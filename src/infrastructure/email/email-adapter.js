// server/src/infrastructure/email/email-adapter.js
import { z } from "zod";

export const EMAIL_ADAPTER_ERROR_CODES = Object.freeze({
  INVALID_MESSAGE: "EMAIL_INVALID_MESSAGE",
  TRANSIENT_PROVIDER_ERROR: "EMAIL_TRANSIENT_PROVIDER_ERROR",
  PROVIDER_UNAVAILABLE: "EMAIL_PROVIDER_UNAVAILABLE",
  TIMEOUT: "EMAIL_TIMEOUT",
  RATE_LIMITED: "EMAIL_RATE_LIMITED",
  INVALID_RECIPIENT: "EMAIL_INVALID_RECIPIENT",
  PROVIDER_REJECTED: "EMAIL_PROVIDER_REJECTED",
  ABORTED: "EMAIL_ABORTED",
});

const RETRYABLE_DEFAULTS = Object.freeze({
  [EMAIL_ADAPTER_ERROR_CODES.INVALID_MESSAGE]: false,
  [EMAIL_ADAPTER_ERROR_CODES.TRANSIENT_PROVIDER_ERROR]: true,
  [EMAIL_ADAPTER_ERROR_CODES.PROVIDER_UNAVAILABLE]: true,
  [EMAIL_ADAPTER_ERROR_CODES.TIMEOUT]: true,
  [EMAIL_ADAPTER_ERROR_CODES.RATE_LIMITED]: true,
  [EMAIL_ADAPTER_ERROR_CODES.INVALID_RECIPIENT]: false,
  [EMAIL_ADAPTER_ERROR_CODES.PROVIDER_REJECTED]: false,
  [EMAIL_ADAPTER_ERROR_CODES.ABORTED]: true,
});

export class EmailAdapterError extends Error {
  constructor(
    code,
    message = "Email delivery failed.",
    { retryable, cause } = {},
  ) {
    const normalizedCode =
      typeof code === "string" && code.trim().length > 0
        ? code.trim()
        : EMAIL_ADAPTER_ERROR_CODES.TRANSIENT_PROVIDER_ERROR;

    super(
      typeof message === "string" && message.length > 0
        ? message
        : "Email delivery failed.",
      cause !== undefined ? { cause } : undefined,
    );
    this.name = "EmailAdapterError";
    this.code = normalizedCode;
    this.retryable =
      typeof retryable === "boolean"
        ? retryable
        : (RETRYABLE_DEFAULTS[normalizedCode] ?? true);
  }
}

export function createEmailAbortedError(
  message = "The email operation was aborted.",
) {
  const error = new EmailAdapterError(
    EMAIL_ADAPTER_ERROR_CODES.ABORTED,
    message,
    { retryable: true },
  );
  error.name = "AbortError";
  return error;
}

const emailAddressSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(254)
  .email("Must be a valid email address.");

const subjectSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((value) => !/[\r\n]/.test(value), {
    message: "Subject must not contain line breaks.",
  });

const textSchema = z
  .string()
  .min(1)
  .max(20_000)
  .refine((value) => value.trim().length > 0, {
    message: "Text body must not be empty.",
  });

export const emailContentSchema = z
  .object({
    to: emailAddressSchema,
    subject: subjectSchema,
    text: textSchema,
    html: z.string().min(1).max(50_000).optional(),
    replyTo: emailAddressSchema.optional(),
  })
  .strict();

export const emailMessageSchema = emailContentSchema
  .extend({
    idempotencyKey: z.string().trim().min(1).max(200),
    metadata: z
      .object({
        eventId: z.string().trim().min(1).max(64).optional(),
        template: z.string().trim().min(1).max(80).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export function validateEmailMessage(message) {
  const parsed = emailMessageSchema.safeParse(message);

  if (!parsed.success) {
    const summary = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join(".") || "message"}: ${issue.message}`)
      .join("; ");

    throw new EmailAdapterError(
      EMAIL_ADAPTER_ERROR_CODES.INVALID_MESSAGE,
      `Invalid email message: ${summary}`,
      { retryable: false, cause: parsed.error },
    );
  }

  return parsed.data;
}

export function assertEmailAdapter(emailAdapter) {
  if (
    !emailAdapter ||
    typeof emailAdapter !== "object" ||
    typeof emailAdapter.send !== "function"
  ) {
    throw new TypeError("An email adapter with a send() method is required.");
  }

  return emailAdapter;
}

/**
 * Provider-neutral email adapter contract (documentation type, no runtime class):
 *
 *   send(message, { signal } = {}) -> Promise<{ providerMessageId: string }>
 *
 * - `message` conforms to `emailMessageSchema` (strict; arbitrary headers are not
 *   accepted so callers cannot inject SMTP headers).
 * - Implementations must validate `message`, honor `AbortSignal` cancellation,
 *   never send network traffic from the fake adapter, and throw `EmailAdapterError`
 *   (with `retryable` and `code`) on provider failures.
 * - `idempotencyKey` identifies one logical email across retries; a future real
 *   provider adapter should forward it to the provider's idempotency mechanism.
 */
