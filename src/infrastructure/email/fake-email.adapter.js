// server/src/infrastructure/email/fake-email.adapter.js
import {
  EMAIL_ADAPTER_ERROR_CODES,
  EmailAdapterError,
  createEmailAbortedError,
  validateEmailMessage,
} from "./email-adapter.js";

function clone(value) {
  return structuredClone(value);
}

function toScriptedError(input) {
  if (input instanceof Error) {
    return input;
  }

  if (typeof input === "string") {
    return new EmailAdapterError(input, `Scripted failure: ${input}`);
  }

  if (input && typeof input === "object") {
    return new EmailAdapterError(
      input.code || EMAIL_ADAPTER_ERROR_CODES.TRANSIENT_PROVIDER_ERROR,
      input.message || "Scripted email failure.",
      { retryable: input.retryable },
    );
  }

  throw new TypeError("Scripted failure must be an Error, code, or options.");
}

function waitWithSignal(ms, signal) {
  return new Promise((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(createEmailAbortedError());
    };

    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve();
    }, ms);

    if (signal?.aborted) {
      onAbort();
      return;
    }

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Deterministic in-memory email adapter for tests and local development.
 * Never performs network I/O and never delivers real email.
 */
export function createFakeEmailAdapter({
  defaultDelayMs = 0,
  initialFailures = [],
} = {}) {
  if (!Number.isInteger(defaultDelayMs) || defaultDelayMs < 0) {
    throw new TypeError("defaultDelayMs must be a non-negative integer.");
  }

  if (!Array.isArray(initialFailures)) {
    throw new TypeError("initialFailures must be an array.");
  }

  const calls = [];
  const accepted = [];
  const outcomes = initialFailures.map((failure) => ({
    kind: "failure",
    error: toScriptedError(failure),
  }));

  async function send(message, { signal } = {}) {
    const parsed = validateEmailMessage(message);

    if (signal?.aborted) {
      throw createEmailAbortedError();
    }

    calls.push({
      message: clone(parsed),
      attemptedAt: new Date(),
      attemptNumber: calls.length + 1,
    });

    if (defaultDelayMs > 0) {
      await waitWithSignal(defaultDelayMs, signal);
    }

    if (signal?.aborted) {
      throw createEmailAbortedError();
    }

    if (outcomes.length > 0) {
      const outcome = outcomes.shift();
      if (outcome.kind === "failure") {
        throw outcome.error;
      }
    }

    const providerMessageId = `fake_${accepted.length + 1}_${parsed.idempotencyKey}`;

    accepted.push({
      message: clone(parsed),
      providerMessageId,
      acceptedAt: new Date(),
    });

    return { providerMessageId };
  }

  function queueFailure(errorOrCode) {
    outcomes.push({
      kind: "failure",
      error: toScriptedError(errorOrCode),
    });
    return adapter;
  }

  function queueSuccess() {
    outcomes.push({ kind: "success" });
    return adapter;
  }

  function reset() {
    calls.length = 0;
    accepted.length = 0;
    outcomes.length = 0;
  }

  function getCalls() {
    return calls.map((entry) => ({ ...entry, message: clone(entry.message) }));
  }

  function getAcceptedMessages() {
    return accepted.map((entry) => ({
      ...entry,
      message: clone(entry.message),
    }));
  }

  function getUniqueAcceptedByIdempotencyKey() {
    return [...new Set(accepted.map((entry) => entry.message.idempotencyKey))];
  }

  function getMessagesByIdempotencyKey(idempotencyKey) {
    return accepted
      .filter((entry) => entry.message.idempotencyKey === idempotencyKey)
      .map((entry) => ({ ...entry, message: clone(entry.message) }));
  }

  const adapter = Object.freeze({
    send,
    queueFailure,
    queueSuccess,
    reset,
    getCalls,
    getAcceptedMessages,
    getUniqueAcceptedByIdempotencyKey,
    getMessagesByIdempotencyKey,
  });

  return adapter;
}
