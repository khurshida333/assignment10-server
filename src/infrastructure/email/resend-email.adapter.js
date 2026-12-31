// server/src/infrastructure/email/resend-email.adapter.js
import {
  EMAIL_ADAPTER_ERROR_CODES,
  EmailAdapterError,
  createEmailAbortedError,
  validateEmailMessage,
} from "./email-adapter.js";

async function parseJsonBody(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export function createResendEmailAdapter({
  apiKey,
  from,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof apiKey !== "string" || apiKey.trim().length === 0) {
    throw new TypeError(
      "RESEND_API_KEY is required for the Resend email adapter.",
    );
  }
  if (typeof from !== "string" || from.trim().length === 0) {
    throw new TypeError("EMAIL_FROM is required for the Resend email adapter.");
  }
  if (typeof fetchImpl !== "function") {
    throw new TypeError("A fetch implementation is required.");
  }

  async function send(message, { signal } = {}) {
    const parsed = validateEmailMessage(message);

    if (signal?.aborted) {
      throw createEmailAbortedError();
    }

    let response;
    try {
      response = await fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
          "Content-Type": "application/json",
          "Idempotency-Key": parsed.idempotencyKey,
        },
        body: JSON.stringify({
          from: from.trim(),
          to: [parsed.to],
          subject: parsed.subject,
          text: parsed.text,
          ...(parsed.html ? { html: parsed.html } : {}),
          ...(parsed.replyTo ? { reply_to: parsed.replyTo } : {}),
        }),
        signal,
      });
    } catch (error) {
      if (signal?.aborted || error?.name === "AbortError") {
        throw createEmailAbortedError();
      }
      throw new EmailAdapterError(
        EMAIL_ADAPTER_ERROR_CODES.PROVIDER_UNAVAILABLE,
        error?.message || "Failed to reach email provider.",
        { retryable: true, cause: error },
      );
    }

    const payload = await parseJsonBody(response);

    if (!response.ok) {
      if (response.status === 429) {
        throw new EmailAdapterError(
          EMAIL_ADAPTER_ERROR_CODES.RATE_LIMITED,
          payload?.message || "Email provider rate limit exceeded.",
          { retryable: true },
        );
      }
      if (response.status >= 500) {
        throw new EmailAdapterError(
          EMAIL_ADAPTER_ERROR_CODES.TRANSIENT_PROVIDER_ERROR,
          payload?.message || "Email provider transient error.",
          { retryable: true },
        );
      }
      throw new EmailAdapterError(
        EMAIL_ADAPTER_ERROR_CODES.PROVIDER_REJECTED,
        payload?.message ||
          `Email provider rejected request (${response.status}).`,
        { retryable: false },
      );
    }

    return {
      providerMessageId: String(
        payload?.id ?? `resend_${parsed.idempotencyKey}`,
      ),
    };
  }

  return Object.freeze({ send });
}

export default createResendEmailAdapter;