// server/tests/background-policy.test.js
import { describe, expect, it } from "vitest";
import {
  BACKGROUND_ERROR_CODES,
  DEFAULT_WORKER_OPTIONS,
  PermanentHandlerError,
  assertSafePayload,
  assertValidBackgroundType,
  classifyHandlerError,
  computeRetryDelayMs,
  createAbortError,
  createHandlerTimeoutError,
  createWorkerId,
  isAbortError,
  isSafePayload,
  sanitizeErrorCode,
  sanitizeErrorMessage,
  validateWorkerOptions,
} from "../src/background/background-policy.js";
import {
  HandlerRegistryError,
  createHandlerRegistry,
} from "../src/background/handler-registry.js";

describe("background policy", () => {
  it("exposes the approved default worker options", () => {
    expect(DEFAULT_WORKER_OPTIONS).toEqual({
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
    expect(Object.isFrozen(DEFAULT_WORKER_OPTIONS)).toBe(true);
    expect(validateWorkerOptions({})).toEqual(DEFAULT_WORKER_OPTIONS);
  });

  it("rejects invalid worker option combinations and unknown keys", () => {
    expect(() =>
      validateWorkerOptions({
        heartbeatIntervalMs: 60_000,
        leaseDurationMs: 60_000,
      }),
    ).toThrow();
    expect(() =>
      validateWorkerOptions({ baseDelayMs: 50_000, maxBackoffMs: 30_000 }),
    ).toThrow();
    expect(() => validateWorkerOptions({ concurrency: 0 })).toThrow();
    expect(() => validateWorkerOptions({ maxAttempts: 101 })).toThrow();
    expect(() => validateWorkerOptions({ unknownOption: 1 })).toThrow();
  });

  it("validates lowercase dot/dash/underscore type names", () => {
    expect(assertValidBackgroundType("email.send")).toBe("email.send");
    expect(assertValidBackgroundType("order_item.sync-v2")).toBe(
      "order_item.sync-v2",
    );

    for (const badType of [
      "",
      "Email.send",
      ".email.send",
      "email..send",
      "email send",
      "email/$set",
      "a".repeat(121),
      42,
      null,
    ]) {
      expect(() => assertValidBackgroundType(badType)).toThrow(TypeError);
    }
  });

  it("computes equal-jitter exponential backoff within [0.5*exp, exp] capped at 15m", () => {
    const expectedBounds = [
      [15_000, 30_000],
      [30_000, 60_000],
      [60_000, 120_000],
      [120_000, 240_000],
      [240_000, 480_000],
      [450_000, 900_000],
      [450_000, 900_000],
      [450_000, 900_000],
    ];

    for (const [index, [min, max]] of expectedBounds.entries()) {
      const attempt = index + 1;
      const low = computeRetryDelayMs({ attempt, random: () => 0 });
      const high = computeRetryDelayMs({ attempt, random: () => 0.999999 });
      const midpoint = computeRetryDelayMs({ attempt, random: () => 0.5 });

      expect(low).toBeGreaterThanOrEqual(min);
      expect(low).toBeLessThanOrEqual(max);
      expect(high).toBeGreaterThanOrEqual(min);
      expect(high).toBeLessThanOrEqual(max);
      expect(midpoint).toBeGreaterThan(low);
      expect(midpoint).toBeLessThanOrEqual(high);
    }

    expect(() => computeRetryDelayMs({ attempt: 0 })).toThrow(TypeError);
  });

  it("classifies retryable, permanent, timeout, and abort errors", () => {
    expect(classifyHandlerError(new Error("boom"))).toMatchObject({
      retryable: true,
      code: "HANDLER_ERROR",
    });
    expect(
      classifyHandlerError(
        new PermanentHandlerError("bad payload", "INVALID_PAYLOAD"),
      ),
    ).toEqual({
      retryable: false,
      code: "INVALID_PAYLOAD",
      message: "bad payload",
    });
    expect(
      classifyHandlerError(
        Object.assign(new Error("rejected"), {
          retryable: false,
          code: "P_REJ",
        }),
      ),
    ).toMatchObject({ retryable: false, code: "P_REJ" });

    const timeout = classifyHandlerError(createHandlerTimeoutError());
    expect(timeout).toMatchObject({ retryable: true, code: "HANDLER_TIMEOUT" });

    const abortError = createAbortError();
    expect(isAbortError(abortError)).toBe(true);
    expect(classifyHandlerError(abortError)).toMatchObject({
      retryable: true,
      code: BACKGROUND_ERROR_CODES.ABORTED,
    });
  });

  it("sanitizes error codes and redacts secrets, URIs, hashes, and emails from messages", () => {
    expect(sanitizeErrorCode("HANDLER_TIMEOUT")).toBe("HANDLER_TIMEOUT");
    expect(sanitizeErrorCode("bad code with spaces")).toBe("HANDLER_ERROR");
    expect(sanitizeErrorCode("x".repeat(81))).toBe("HANDLER_ERROR");
    expect(sanitizeErrorCode(11000)).toBe("11000");

    const dirtyMessage =
      "Failed for user alice@example.com via mongodb://admin:s3cret@db.internal:27017/gb " +
      "Bearer tok_12345 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signaturepart " +
      "$argon2id$v=19$m=65536,t=3,p=4$c2FsdA$hashvalue password=hunter2 " +
      "a".repeat(64);
    const clean = sanitizeErrorMessage(dirtyMessage);

    expect(clean).not.toContain("alice@example.com");
    expect(clean).not.toContain("s3cret");
    expect(clean).not.toContain("tok_12345");
    expect(clean).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(clean).not.toContain("$argon2id$");
    expect(clean).not.toContain("hunter2");
    expect(clean).not.toContain("a".repeat(64));
    expect(clean).toContain("[redacted-email]");
    expect(clean).toContain("[redacted-mongo-uri]");
    expect(clean).toContain("password=[redacted]");

    const long = sanitizeErrorMessage("x".repeat(2000));
    expect(long.length).toBeLessThanOrEqual(500);
  });

  it("accepts bounded plain JSON payloads and rejects credentials and injection keys", () => {
    expect(
      isSafePayload({
        to: "buyer@example.com",
        count: 3,
        ok: true,
        nested: { list: ["a", null, { deep: "value" }] },
      }),
    ).toBe(true);
    expect(isSafePayload({ when: new Date("2026-01-01T00:00:00.000Z") })).toBe(
      true,
    );

    const circular = {};
    circular.self = circular;

    const deep = { a: { b: { c: { d: { e: { f: { g: { h: 1 } } } } } } } };

    for (const bad of [
      null,
      [],
      "string",
      { password: "anything" },
      { refreshToken: "abc" },
      { apiKey: "xyz" },
      { $set: { a: 1 } },
      { "a.b": 1 },
      { jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signaturepart" },
      { hash: "$argon2id$v=19$m=16,t=2,p=1$c2FsdA$aGFzaA" },
      { big: "x".repeat(17_000) },
      deep,
      circular,
      { nan: Number.NaN },
      { fn: () => {} },
      new (class Weird {})(),
    ]) {
      expect(isSafePayload(bad)).toBe(false);
    }

    expect(() => assertSafePayload({ password: "nope" })).toThrow(TypeError);
  });

  it("builds bounded worker ids", () => {
    const workerId = createWorkerId({
      hostname: "my-host.local",
      pid: 1234,
      uuid: "00000000-0000-4000-8000-000000000000",
    });
    expect(workerId).toBe(
      "worker_my-hostlocal_1234_00000000-0000-4000-8000-000000000000",
    );
    expect(workerId.length).toBeLessThanOrEqual(200);
  });
});

describe("handler registry", () => {
  it("registers, resolves, lists, and checks handlers explicitly", () => {
    const registry = createHandlerRegistry();
    const handler = async () => ({ ok: true });

    expect(registry.has("email.send")).toBe(false);
    expect(registry.resolve("email.send")).toBeUndefined();

    expect(registry.register("email.send", handler)).toBe(registry);
    registry.register("reservation.expire", handler);

    expect(registry.has("email.send")).toBe(true);
    expect(registry.resolve("email.send")).toBe(handler);
    expect(registry.listTypes()).toEqual(["email.send", "reservation.expire"]);

    const copy = registry.listTypes();
    copy.push("mutated.type");
    expect(registry.listTypes()).toHaveLength(2);
  });

  it("throws on duplicates, invalid types, and non-function handlers", () => {
    const registry = createHandlerRegistry();
    const handler = () => {};

    registry.register("email.send", handler);

    expect(() => registry.register("email.send", handler)).toThrow(
      HandlerRegistryError,
    );
    expect(() => registry.register("Bad Type", handler)).toThrow(
      HandlerRegistryError,
    );
    expect(() => registry.register("email.other", "not-a-function")).toThrow(
      HandlerRegistryError,
    );
    expect(registry.resolve("Bad Type")).toBeUndefined();
  });
});
