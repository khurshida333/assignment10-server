// server/src/background/handlers/email.handler.js
import {
  BACKGROUND_ERROR_CODES,
  PermanentHandlerError,
} from "../background-policy.js";
import {
  assertEmailAdapter,
  emailContentSchema,
} from "../../infrastructure/email/email-adapter.js";

export const EMAIL_SEND_EVENT_TYPE = "email.send";

/**
 * Handler for outbox events with `eventType === "email.send"`.
 * Payload: { to, subject, text, html?, replyTo? }.
 * Uses a stable idempotency key per outbox record across retries.
 */
export function createEmailSendHandler({ emailAdapter } = {}) {
  assertEmailAdapter(emailAdapter);

  return async function handleEmailSend(context = {}) {
    const parsed = emailContentSchema.safeParse(context.payload);

    if (!parsed.success) {
      throw new PermanentHandlerError(
        "The email.send event payload is invalid.",
        BACKGROUND_ERROR_CODES.INVALID_PAYLOAD,
      );
    }

    const idempotencyKey =
      context.deduplicationKey ??
      (context.id !== undefined && context.id !== null
        ? String(context.id)
        : "");

    if (
      typeof idempotencyKey !== "string" ||
      idempotencyKey.length < 1 ||
      idempotencyKey.length > 200
    ) {
      throw new PermanentHandlerError(
        "Unable to derive a stable email idempotency key.",
        BACKGROUND_ERROR_CODES.INVALID_PAYLOAD,
      );
    }

    return emailAdapter.send(
      {
        ...parsed.data,
        idempotencyKey,
      },
      { signal: context.signal },
    );
  };
}

export function registerDefaultEmailHandler(registry, { emailAdapter } = {}) {
  if (!registry || typeof registry.register !== "function") {
    throw new TypeError("A handler registry is required.");
  }

  registry.register(
    EMAIL_SEND_EVENT_TYPE,
    createEmailSendHandler({ emailAdapter }),
  );
}
