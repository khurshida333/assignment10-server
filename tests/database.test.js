// server/tests/database.test.js
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import request from "supertest";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import app from "../src/app.js";
import {
  DATABASE_STATES,
  connectDatabase,
  disconnectDatabase,
  getDatabaseState,
  isDatabaseConnected,
} from "../src/config/database.js";
import { loadEnv } from "../src/config/env.js";
import { runInTransaction } from "../src/config/transactions.js";

const TEST_DATABASE_NAME = "greenbasket_stage2_test";
const TRANSACTION_PROBE_COLLECTION = "stage2_transaction_probe";
const REQUEST_ID_PATTERN = /^req_[0-9a-f-]{36}$/;
const MEMORY_SERVER_BINARY_VERSION = "7.0.14";

function createTestLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

let replSet;
let testConfig;
let logger;

function probeCollection() {
  return mongoose.connection.collection(TRANSACTION_PROBE_COLLECTION);
}

describe("MongoDB and transaction infrastructure", () => {
  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      binary: {
        version: MEMORY_SERVER_BINARY_VERSION,
      },
      replSet: {
        count: 1,
        storageEngine: "wiredTiger",
      },
    });

    testConfig = loadEnv({
      NODE_ENV: "test",
      MONGODB_URI: replSet.getUri(),
      MONGODB_DB_NAME: TEST_DATABASE_NAME,
      MONGODB_SERVER_SELECTION_TIMEOUT_MS: "5000",
      MONGODB_MAX_POOL_SIZE: "5",
      MONGODB_MIN_POOL_SIZE: "1",
    });
  }, 180_000);

  afterEach(async () => {
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
    }

    await disconnectDatabase({ logger });
  });

  afterAll(async () => {
    await disconnectDatabase({ logger });
    await replSet?.stop();
  });

  describe("connection lifecycle", () => {
    it("connects with the configured database, pool, and timeout settings", async () => {
      logger = createTestLogger();
      expect(getDatabaseState()).toBe(DATABASE_STATES.DISCONNECTED);
      expect(isDatabaseConnected()).toBe(false);

      const connection = await connectDatabase(testConfig, { logger });

      expect(connection).toBe(mongoose.connection);
      expect(getDatabaseState()).toBe(DATABASE_STATES.CONNECTED);
      expect(isDatabaseConnected()).toBe(true);
      expect(connection.name).toBe(TEST_DATABASE_NAME);

      const clientOptions = connection.getClient().options;
      expect(clientOptions.maxPoolSize).toBe(5);
      expect(clientOptions.minPoolSize).toBe(1);
      expect(clientOptions.serverSelectionTimeoutMS).toBe(5000);
      expect(logger.info).toHaveBeenCalledWith(
        { database: TEST_DATABASE_NAME },
        "MongoDB connection established",
      );
    });

    it("prevents duplicate connections and rejects a conflicting configuration", async () => {
      logger = createTestLogger();
      const connectSpy = vi.spyOn(mongoose, "connect");

      const firstConnection = await connectDatabase(testConfig, { logger });
      const secondConnection = await connectDatabase(testConfig, { logger });

      expect(secondConnection).toBe(firstConnection);
      expect(connectSpy).toHaveBeenCalledTimes(1);

      const conflictingConfig = loadEnv({
        NODE_ENV: "test",
        MONGODB_URI: replSet.getUri(),
        MONGODB_DB_NAME: "greenbasket_conflicting_test_database",
      });

      await expect(
        connectDatabase(conflictingConfig, { logger }),
      ).rejects.toMatchObject({
        name: "DatabaseConnectionError",
        code: "DATABASE_CONNECTION_CONFLICT",
      });
      expect(getDatabaseState()).toBe(DATABASE_STATES.CONNECTED);
      expect(connectSpy).toHaveBeenCalledTimes(1);
    });

    it("disconnects cleanly and can reconnect afterwards", async () => {
      logger = createTestLogger();
      await connectDatabase(testConfig, { logger });
      expect(getDatabaseState()).toBe(DATABASE_STATES.CONNECTED);

      await disconnectDatabase({ logger });

      expect(getDatabaseState()).toBe(DATABASE_STATES.DISCONNECTED);
      expect(mongoose.connection.readyState).toBe(0);

      await expect(disconnectDatabase({ logger })).resolves.toBeUndefined();

      await connectDatabase(testConfig, { logger });
      expect(getDatabaseState()).toBe(DATABASE_STATES.CONNECTED);
    });

    it("runs driver cleanup even when Mongoose already reports disconnected", async () => {
      logger = createTestLogger();
      const disconnectSpy = vi.spyOn(mongoose, "disconnect");

      expect(getDatabaseState()).toBe(DATABASE_STATES.DISCONNECTED);
      await disconnectDatabase({ logger });

      expect(disconnectSpy).toHaveBeenCalledTimes(1);
      expect(getDatabaseState()).toBe(DATABASE_STATES.DISCONNECTED);
    });

    it("fails safely without exposing credentials in errors or logs", async () => {
      const capturedLogs = [];
      const captureLogger = {
        info: (...args) => capturedLogs.push(args),
        warn: (...args) => capturedLogs.push(args),
        error: (...args) => capturedLogs.push(args),
      };
      const failingConfig = loadEnv({
        NODE_ENV: "test",
        MONGODB_URI:
          "mongodb://secret-user:super-secret@127.0.0.1:1/greenbasket?directConnection=true",
        MONGODB_DB_NAME: "greenbasket_failure_test",
        MONGODB_SERVER_SELECTION_TIMEOUT_MS: "300",
      });

      let caughtError;
      try {
        await connectDatabase(failingConfig, { logger: captureLogger });
      } catch (error) {
        caughtError = error;
      }

      expect(caughtError).toMatchObject({
        name: "DatabaseConnectionError",
        code: "DATABASE_CONNECTION_FAILED",
        message:
          "Unable to connect to MongoDB. Verify database configuration and availability.",
      });
      expect(getDatabaseState()).toBe(DATABASE_STATES.DISCONNECTED);
      expect(mongoose.connection.readyState).toBe(0);

      const serializedLogs = JSON.stringify(capturedLogs);
      expect(capturedLogs.length).toBeGreaterThan(0);
      expect(serializedLogs).not.toContain("secret-user");
      expect(serializedLogs).not.toContain("super-secret");
      expect(serializedLogs).not.toContain("127.0.0.1:1");
      expect(caughtError.message).not.toContain("secret-user");
      expect(caughtError.message).not.toContain("super-secret");
      expect(caughtError.message).not.toContain("mongodb://");
    });
  });

  describe("readiness integration", () => {
    it("returns 200 for /ready when MongoDB is connected", async () => {
      logger = createTestLogger();
      await connectDatabase(testConfig, { logger });

      const response = await request(app).get("/api/v1/ready");

      expect(response.status).toBe(200);
      expect(response.headers["content-type"]).toMatch(/^application\/json/);
      expect(response.body).toEqual({
        success: true,
        data: {
          status: "ready",
          database: "connected",
        },
      });
    });

    it("returns 503 with a safe error envelope when MongoDB is disconnected", async () => {
      logger = createTestLogger();
      expect(getDatabaseState()).toBe(DATABASE_STATES.DISCONNECTED);

      const response = await request(app).get("/api/v1/ready");

      expect(response.status).toBe(503);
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
      expect(serializedResponse).not.toContain(TEST_DATABASE_NAME);
      expect(serializedResponse).not.toMatch(/MongoServer|Mongoose|stack/i);
    });

    it("keeps /health available and returns 503 from /ready while disconnected", async () => {
      logger = createTestLogger();
      expect(isDatabaseConnected()).toBe(false);

      const healthResponse = await request(app).get("/api/v1/health");
      const readyResponse = await request(app).get("/api/v1/ready");

      expect(healthResponse.status).toBe(200);
      expect(healthResponse.body).toEqual({
        success: true,
        data: { status: "ok" },
      });
      expect(readyResponse.status).toBe(503);
    });
  });

  describe("transaction helper", () => {
    it("commits a transaction and ends the session", async () => {
      logger = createTestLogger();
      await connectDatabase(testConfig, { logger });
      let transactionSession;

      const result = await runInTransaction(async (session) => {
        transactionSession = session;
        expect(session.inTransaction()).toBe(true);

        await probeCollection().insertOne(
          { _id: "committed-item-a", quantity: 1 },
          { session },
        );
        await probeCollection().insertOne(
          { _id: "committed-item-b", quantity: 2 },
          { session },
        );

        return "transaction-result";
      });

      expect(result).toBe("transaction-result");
      expect(transactionSession.hasEnded).toBe(true);
      expect(transactionSession.inTransaction()).toBe(false);

      const documents = await probeCollection()
        .find({})
        .sort({ _id: 1 })
        .toArray();

      expect(documents).toEqual([
        { _id: "committed-item-a", quantity: 1 },
        { _id: "committed-item-b", quantity: 2 },
      ]);
    });

    it("rolls back on failure, propagates the error, and ends the session", async () => {
      logger = createTestLogger();
      await connectDatabase(testConfig, { logger });
      let transactionSession;
      const failure = new Error("Simulated transaction failure");

      const transaction = runInTransaction(async (session) => {
        transactionSession = session;
        await probeCollection().insertOne(
          { _id: "rolled-back-item", quantity: 1 },
          { session },
        );
        expect(session.inTransaction()).toBe(true);
        throw failure;
      });

      await expect(transaction).rejects.toBe(failure);
      expect(transactionSession.hasEnded).toBe(true);
      expect(transactionSession.inTransaction()).toBe(false);
      expect(await probeCollection().countDocuments()).toBe(0);
    });

    it("rejects a non-function callback without opening a transaction", async () => {
      await expect(runInTransaction("not-a-function")).rejects.toThrowError(
        TypeError,
      );
    });

    it("preserves a confirmed commit result when session cleanup fails", async () => {
      const session = {
        startTransaction: vi.fn(),
        commitTransaction: vi.fn().mockResolvedValue(undefined),
        abortTransaction: vi.fn(),
        inTransaction: vi.fn().mockReturnValue(false),
        endSession: vi
          .fn()
          .mockRejectedValue(new Error("Simulated session cleanup failure")),
      };

      const startSessionSpy = vi
        .spyOn(mongoose, "startSession")
        .mockResolvedValue(session);

      try {
        await expect(
          runInTransaction(async () => "confirmed-result"),
        ).resolves.toBe("confirmed-result");

        expect(session.commitTransaction).toHaveBeenCalledTimes(1);
        expect(session.endSession).toHaveBeenCalledTimes(1);
      } finally {
        startSessionSpy.mockRestore();
      }
    });

    it("preserves an ambiguous commit failure when session cleanup also fails", async () => {
      const commitFailure = new Error("Simulated unknown commit outcome");
      const session = {
        startTransaction: vi.fn(),
        commitTransaction: vi.fn().mockRejectedValue(commitFailure),
        abortTransaction: vi.fn(),
        inTransaction: vi.fn().mockReturnValue(false),
        endSession: vi
          .fn()
          .mockRejectedValue(new Error("Simulated session cleanup failure")),
      };

      const startSessionSpy = vi
        .spyOn(mongoose, "startSession")
        .mockResolvedValue(session);

      try {
        await expect(
          runInTransaction(async () => "uncommitted-result"),
        ).rejects.toMatchObject({
          name: "TransactionCommitError",
          outcome: "unknown",
        });

        expect(session.commitTransaction).toHaveBeenCalledTimes(1);
        expect(session.endSession).toHaveBeenCalledTimes(1);
      } finally {
        startSessionSpy.mockRestore();
      }
    });
  });
});
