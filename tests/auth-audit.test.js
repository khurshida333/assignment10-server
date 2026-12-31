// server/tests/auth-audit.test.js
import { describe, expect, it, vi } from "vitest";
import {
  AUTH_AUDIT_EVENTS,
  AUTH_AUDIT_LEVELS,
} from "../src/modules/auth/auth.constants.js";
import { emitAuthAudit } from "../src/services/auth-audit.service.js";

function createTestLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
}

describe("authentication audit logging", () => {
  it("emits only allow-listed context fields and never logs secrets or raw authentication artifacts", () => {
    const logger = createTestLogger();

    emitAuthAudit({
      logger,
      level: AUTH_AUDIT_LEVELS.WARN,
      event: AUTH_AUDIT_EVENTS.LOGIN_FAILED,
      context: {
        requestId: "req_audit_test",
        userId: "507f1f77bcf86cd799439011",
        reason: "invalid_credentials",
        outcome: "failure",
        ipAddress: "203.0.113.10",
        email: "person@example.com",
        password: "SecretPassword1",
        passwordHash: "$argon2id$v=19$m=65536,t=3,p=1$hash$value",
        accessToken: "header.payload.signature",
        refreshToken: "raw-refresh-token",
        csrfToken: "v1.payload.signature",
        refreshCsrfToken: "v1r.payload.signature",
        sessionId: "session-id-must-not-log",
        tokenFamilyId: "family-id-must-not-log",
        cookie: "__Host-gb_access=header.payload.signature",
        body: { password: "SecretPassword1" },
        query: { csrfToken: "v1.payload.signature" },
        headers: { "x-csrf-token": "v1.payload.signature" },
      },
      message: "Login rejected",
    });

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0]).toEqual([
      {
        event: AUTH_AUDIT_EVENTS.LOGIN_FAILED,
        requestId: "req_audit_test",
        userId: "507f1f77bcf86cd799439011",
        reason: "invalid_credentials",
        outcome: "failure",
        ipAddress: "203.0.113.10",
      },
      "Login rejected",
    ]);
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();

    const serialized = JSON.stringify(logger.warn.mock.calls);
    for (const forbidden of [
      "person@example.com",
      "SecretPassword1",
      "passwordHash",
      "$argon2id$",
      "accessToken",
      "refreshToken",
      "csrfToken",
      "v1.payload.signature",
      "v1r.payload.signature",
      "session-id-must-not-log",
      "family-id-must-not-log",
      "__Host-gb_access",
      "x-csrf-token",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("defaults to info level and the generic message while dropping unsafe context values", () => {
    const logger = createTestLogger();

    emitAuthAudit({
      logger,
      event: AUTH_AUDIT_EVENTS.REGISTER_SUCCEEDED,
      context: {
        requestId: "",
        userId: 12345,
        reason: "x".repeat(201),
        outcome: null,
        ipAddress: "2001:db8::1",
        unexpected: "must not appear",
      },
      message: 42,
    });

    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info.mock.calls[0]).toEqual([
      {
        event: AUTH_AUDIT_EVENTS.REGISTER_SUCCEEDED,
        ipAddress: "2001:db8::1",
      },
      "Authentication event",
    ]);
  });

  it("ignores malformed events, levels, and loggers without throwing", () => {
    const logger = createTestLogger();

    for (const event of [undefined, "", "x".repeat(201), 123]) {
      emitAuthAudit({ logger, event, message: "Ignored" });
    }
    for (const level of ["debug", "fatal", "silent", "INFO", 1]) {
      emitAuthAudit({
        logger,
        level,
        event: AUTH_AUDIT_EVENTS.LOGIN_FAILED,
        message: "Ignored",
      });
    }

    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.debug).not.toHaveBeenCalled();

    expect(() =>
      emitAuthAudit({
        logger: { warn: "not-a-function" },
        level: "warn",
        event: AUTH_AUDIT_EVENTS.LOGIN_FAILED,
      }),
    ).not.toThrow();
    expect(() => emitAuthAudit({})).not.toThrow();
    expect(() =>
      emitAuthAudit({ logger: null, event: AUTH_AUDIT_EVENTS.LOGIN_FAILED }),
    ).not.toThrow();
  });
});
