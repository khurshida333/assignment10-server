// server/tests/email-adapter.test.js
import mongoose from "mongoose";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EMAIL_ADAPTER_ERROR_CODES,
  EmailAdapterError,
  validateEmailMessage,
} from "../src/infrastructure/email/email-adapter.js";
import { createFakeEmailAdapter } from "../src/infrastructure/email/fake-email.adapter.js";
import {
  EMAIL_SEND_EVENT_TYPE,
  createEmailSendHandler,
  registerDefaultEmailHandler,
} from "../src/background/handlers/email.handler.js";
import { createHandlerRegistry } from "../src/background/handler-registry.js";
import { classifyHandlerError } from "../src/background/background-policy.js";

const validContent = {
  to: "Buyer@Example.com",
  subject: "Your GreenBasket order",
  text: "Thanks for your order!",
};

const validMessage = {
  ...validContent,
  idempotencyKey: "email_1",
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("email adapter contract", () => {
  it("validates and normalizes strict email messages", () => {
    const parsed = validateEmailMessage({
      ...validMessage,
      to: "  Buyer@Example.com  ",
      metadata: { template: "order-confirmation", eventId: "evt_1" },
    });

    expect(parsed.to).toBe("buyer@example.com");
    expect(parsed.idempotencyKey).toBe("email_1");
    expect(parsed.metadata).toEqual({
      template: "order-confirmation",
      eventId: "evt_1",
    });

    const invalidMessages = [
      { ...validMessage, to: "not-an-email" },
      { ...validMessage, subject: "Hello\r\nBcc: evil@example.com" },
      { ...validMessage, subject: "" },
      { ...validMessage, text: "   " },
      { ...validMessage, idempotencyKey: "" },
      { ...validMessage, headers: { "X-Evil": "1" } },
      { ...validMessage, from: "spoof@example.com" },
      { ...validMessage, metadata: { headers: {} } },
    ];

    for (const message of invalidMessages) {
      expect(() => validateEmailMessage(message)).toThrow(EmailAdapterError);
    }
  });

  it("maps EmailAdapterError codes to retryable defaults and explicit overrides", () => {
    expect(EMAIL_ADAPTER_ERROR_CODES.INVALID_RECIPIENT).toBe(
      "EMAIL_INVALID_RECIPIENT",
    );

    const permanentCodes = [
      EMAIL_ADAPTER_ERROR_CODES.INVALID_MESSAGE,
      EMAIL_ADAPTER_ERROR_CODES.INVALID_RECIPIENT,
      EMAIL_ADAPTER_ERROR_CODES.PROVIDER_REJECTED,
    ];
    for (const code of permanentCodes) {
      const error = new EmailAdapterError(code, "permanent");
      expect(error.retryable).toBe(false);
      expect(classifyHandlerError(error)).toMatchObject({
        retryable: false,
        code,
      });
    }

    const transientCodes = [
      EMAIL_ADAPTER_ERROR_CODES.TRANSIENT_PROVIDER_ERROR,
      EMAIL_ADAPTER_ERROR_CODES.PROVIDER_UNAVAILABLE,
      EMAIL_ADAPTER_ERROR_CODES.TIMEOUT,
      EMAIL_ADAPTER_ERROR_CODES.RATE_LIMITED,
    ];
    for (const code of transientCodes) {
      const error = new EmailAdapterError(code, "try later");
      expect(error.retryable).toBe(true);
      expect(classifyHandlerError(error)).toMatchObject({
        retryable: true,
        code,
      });
    }

    expect(
      new EmailAdapterError(EMAIL_ADAPTER_ERROR_CODES.TIMEOUT, "override", {
        retryable: false,
      }).retryable,
    ).toBe(false);
  });
});

describe("fake email adapter", () => {
  it("never performs network I/O and records attempts separately from accepted messages", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("network is forbidden in tests"));
    const adapter = createFakeEmailAdapter();
    adapter.queueFailure(
      new EmailAdapterError(
        EMAIL_ADAPTER_ERROR_CODES.PROVIDER_UNAVAILABLE,
        "provider down",
      ),
    );
    adapter.queueSuccess();

    await expect(adapter.send(validMessage)).rejects.toMatchObject({
      code: EMAIL_ADAPTER_ERROR_CODES.PROVIDER_UNAVAILABLE,
      retryable: true,
    });

    const result = await adapter.send({
      ...validMessage,
      idempotencyKey: "email_2",
    });

    expect(result.providerMessageId).toEqual(expect.any(String));
    expect(adapter.getCalls()).toHaveLength(2);
    expect(adapter.getAcceptedMessages()).toHaveLength(1);
    expect(adapter.getUniqueAcceptedByIdempotencyKey()).toEqual(["email_2"]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("supports initialFailures, idempotency queries, cloning, and reset", async () => {
    const adapter = createFakeEmailAdapter({
      initialFailures: [EMAIL_ADAPTER_ERROR_CODES.TIMEOUT],
    });

    await expect(adapter.send(validMessage)).rejects.toMatchObject({
      code: EMAIL_ADAPTER_ERROR_CODES.TIMEOUT,
    });
    await adapter.send(validMessage);

    // Simulate a duplicate delivery caused by an at-least-once retry after success.
    await adapter.send(validMessage);

    expect(adapter.getMessagesByIdempotencyKey("email_1")).toHaveLength(2);
    expect(adapter.getUniqueAcceptedByIdempotencyKey()).toEqual(["email_1"]);

    const acceptedCopy = adapter.getAcceptedMessages();
    acceptedCopy[0].message.subject = "mutated";
    expect(adapter.getAcceptedMessages()[0].message.subject).toBe(
      validContent.subject,
    );

    adapter.reset();
    expect(adapter.getCalls()).toHaveLength(0);
    expect(adapter.getAcceptedMessages()).toHaveLength(0);

    await adapter.send(validMessage);
    expect(adapter.getAcceptedMessages()).toHaveLength(1);
  });

  it("honors AbortSignal before and during delayed sends", async () => {
    const adapter = createFakeEmailAdapter({ defaultDelayMs: 5_000 });

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      adapter.send(validMessage, { signal: preAborted.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(adapter.getCalls()).toHaveLength(0);

    const controller = new AbortController();
    const pending = adapter.send(validMessage, { signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await expect(pending).rejects.toMatchObject({
      code: EMAIL_ADAPTER_ERROR_CODES.ABORTED,
    });

    expect(adapter.getAcceptedMessages()).toHaveLength(0);
  });
});

describe("email.send handler", () => {
  it("sends validated content with a deterministic idempotency key and signal", async () => {
    const adapter = createFakeEmailAdapter();
    const handler = createEmailSendHandler({ emailAdapter: adapter });
    const id = new mongoose.Types.ObjectId();
    const signal = new AbortController().signal;

    await handler({
      id,
      type: EMAIL_SEND_EVENT_TYPE,
      payload: validContent,
      signal,
    });
    await handler({
      id,
      type: EMAIL_SEND_EVENT_TYPE,
      payload: validContent,
      deduplicationKey: "outbox-dedup-42",
      signal,
    });

    const accepted = adapter.getAcceptedMessages();
    expect(accepted[0].message.idempotencyKey).toBe(String(id));
    expect(accepted[0].message.to).toBe("buyer@example.com");
    expect(accepted[1].message.idempotencyKey).toBe("outbox-dedup-42");
  });

  it("rejects invalid payloads permanently without calling the adapter", async () => {
    const adapter = createFakeEmailAdapter();
    const handler = createEmailSendHandler({ emailAdapter: adapter });

    await expect(
      handler({
        id: new mongoose.Types.ObjectId(),
        type: EMAIL_SEND_EVENT_TYPE,
        payload: { ...validContent, subject: "Bad\nSubject" },
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      code: "INVALID_PAYLOAD",
      retryable: false,
    });

    expect(adapter.getCalls()).toHaveLength(0);
  });

  it("registers via registerDefaultEmailHandler and propagates adapter errors", async () => {
    const adapter = createFakeEmailAdapter();
    adapter.queueFailure(
      new EmailAdapterError(
        EMAIL_ADAPTER_ERROR_CODES.INVALID_RECIPIENT,
        "mailbox does not exist",
      ),
    );
    const registry = createHandlerRegistry();
    registerDefaultEmailHandler(registry, { emailAdapter: adapter });

    const handler = registry.resolve(EMAIL_SEND_EVENT_TYPE);
    expect(handler).toBeTypeOf("function");

    const error = await handler({
      id: new mongoose.Types.ObjectId(),
      payload: validContent,
      signal: new AbortController().signal,
    }).catch((caught) => caught);

    expect(classifyHandlerError(error)).toMatchObject({
      retryable: false,
      code: EMAIL_ADAPTER_ERROR_CODES.INVALID_RECIPIENT,
    });

    expect(() =>
      registerDefaultEmailHandler(registry, { emailAdapter: adapter }),
    ).toThrow();
    expect(() => createEmailSendHandler({})).toThrow(TypeError);
  });
});
