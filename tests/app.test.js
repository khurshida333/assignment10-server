// server/tests/app.test.js
import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import app, { createApp } from "../src/app.js";
import { loadEnv } from "../src/config/env.js";
import { createErrorHandler } from "../src/middleware/error-handler.js";

const REQUEST_ID_PATTERN = /^req_[0-9a-f-]{36}$/;
const ALLOWED_ORIGIN = "http://localhost:5173";

function createMockResponse() {
  return {
    headersSent: false,
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

describe("health routes", () => {
  it("returns the liveness success envelope", async () => {
    const response = await request(app).get("/api/v1/health");

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toMatch(/^application\/json/);
    expect(response.headers["x-request-id"]).toMatch(REQUEST_ID_PATTERN);
    expect(response.body).toEqual({
      success: true,
      data: { status: "ok" },
    });
  });

  it("returns service unavailable when MongoDB is disconnected", async () => {
    const response = await request(app).get("/api/v1/ready");

    expect(response.status).toBe(503);
    expect(response.headers["content-type"]).toMatch(/^application\/json/);
    expect(response.body).toEqual({
      success: false,
      error: {
        code: "SERVICE_UNAVAILABLE",
        message: "Service is not ready.",
        requestId: expect.stringMatching(REQUEST_ID_PATTERN),
      },
    });

    const serializedResponse = `${JSON.stringify(response.body)}${JSON.stringify(response.headers)}`;
    expect(serializedResponse).not.toContain("mongodb://");
    expect(serializedResponse).not.toContain("MongoServer");
    expect(serializedResponse).not.toContain("stack");
  });
});

describe("404 and request errors", () => {
  it("returns 404 for unknown routes without checkout authentication interception", async () => {
    const response = await request(app).get("/api/v1/does-not-exist");

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      success: false,
      error: {
        code: "RESOURCE_NOT_FOUND",
        message: "The requested resource was not found.",
        requestId: expect.stringMatching(REQUEST_ID_PATTERN),
      },
    });
    expect(JSON.stringify(response.body)).not.toContain("stack");
  });

  it("handles malformed JSON with a safe validation error", async () => {
    const response = await request(app)
      .post("/api/v1/health")
      .set("Content-Type", "application/json")
      .send('{"broken":');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      success: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Request body contains invalid JSON.",
        requestId: expect.stringMatching(REQUEST_ID_PATTERN),
      },
    });
    expect(JSON.stringify(response.body)).not.toContain("at ");
  });

  it("rejects request bodies over the size limit", async () => {
    const response = await request(app)
      .post("/api/v1/health")
      .send({ data: "x".repeat(101 * 1024) });

    expect(response.status).toBe(413);
    expect(response.body).toEqual({
      success: false,
      error: {
        code: "PAYLOAD_TOO_LARGE",
        message: "Request body is too large.",
        requestId: expect.stringMatching(REQUEST_ID_PATTERN),
      },
    });
  });
});

describe("CORS", () => {
  it("allows an origin from the configured allow-list", async () => {
    const response = await request(app)
      .get("/api/v1/health")
      .set("Origin", ALLOWED_ORIGIN);

    expect(response.status).toBe(200);
    expect(response.headers["access-control-allow-origin"]).toBe(
      ALLOWED_ORIGIN,
    );
    expect(response.headers["access-control-allow-credentials"]).toBe("true");
  });

  it("rejects an unknown origin instead of allowing it", async () => {
    const response = await request(app)
      .get("/api/v1/health")
      .set("Origin", "https://not-allowed.example");

    expect(response.status).toBe(403);
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    expect(response.body).toEqual({
      success: false,
      error: {
        code: "FORBIDDEN",
        message: "Origin is not allowed.",
        requestId: expect.stringMatching(REQUEST_ID_PATTERN),
      },
    });
  });
});

describe("proxy trust configuration", () => {
  it("disables proxy trust by default", () => {
    const config = loadEnv({ NODE_ENV: "test", LOG_LEVEL: "silent" });
    const testApp = createApp({ config });

    expect(testApp.get("trust proxy")).toBe(false);
  });

  it("applies an explicit proxy hop count", () => {
    const config = loadEnv({
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      TRUST_PROXY: "2",
    });
    const testApp = createApp({ config });

    expect(testApp.get("trust proxy")).toBe(2);
  });
});

describe("central error handler", () => {
  it("returns safe client error responses", () => {
    const handler = createErrorHandler({ isProduction: true });
    const req = {
      id: "req_test",
      log: { error: vi.fn(), warn: vi.fn() },
    };
    const res = createMockResponse();
    const next = vi.fn();
    const error = Object.assign(new Error("Origin is not allowed."), {
      statusCode: 403,
      code: "FORBIDDEN",
      expose: true,
    });

    handler(error, req, res, next);

    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: "FORBIDDEN",
        message: "Origin is not allowed.",
        requestId: "req_test",
      },
    });
    expect(next).not.toHaveBeenCalled();
  });

  it("does not expose stack traces or internal details in production", () => {
    const handler = createErrorHandler({ isProduction: true });
    const req = {
      id: "req_production",
      log: { error: vi.fn(), warn: vi.fn() },
    };
    const res = createMockResponse();
    const next = vi.fn();
    const error = Object.assign(new Error("Sensitive database failure"), {
      details: [{ secret: "do-not-leak" }],
      stack:
        "Error: Sensitive database failure\n    at secretFunction (/srv/internal.js:1:1)",
    });

    handler(error, req, res, next);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred.",
        requestId: "req_production",
      },
    });

    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain("Sensitive");
    expect(serialized).not.toContain("secretFunction");
    expect(serialized).not.toContain("do-not-leak");
    expect(serialized).not.toContain("stack");
    expect(req.log.error).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
  });
});
