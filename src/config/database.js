// server/src/config/database.js
import mongoose from "mongoose";
import { loadEnv } from "./env.js";

export const DATABASE_STATES = Object.freeze({
  DISCONNECTED: "disconnected",
  CONNECTING: "connecting",
  CONNECTED: "connected",
  DISCONNECTING: "disconnecting",
});

const READY_STATE_TO_DATABASE_STATE = Object.freeze({
  0: DATABASE_STATES.DISCONNECTED,
  1: DATABASE_STATES.CONNECTED,
  2: DATABASE_STATES.CONNECTING,
  3: DATABASE_STATES.DISCONNECTING,
});

const connection = mongoose.connection;
let activeLogger = createFallbackLogger();
let activeDatabaseName = null;
let connectionSignature = null;
let connectingPromise = null;
let listenersRegistered = false;

function createFallbackLogger() {
  return {
    info(context, message) {
      console.info(message, context);
    },
    warn(context, message) {
      console.warn(message, context);
    },
    error(context, message) {
      console.error(message, context);
    },
  };
}

function safeErrorDetails(error) {
  const details = {};

  if (error && typeof error === "object") {
    if (typeof error.name === "string") {
      details.name = error.name;
    }

    if (typeof error.code === "string" || typeof error.code === "number") {
      details.code = error.code;
    }
  }

  return details;
}

function log(level, context, message) {
  const loggerMethod = activeLogger?.[level];

  if (typeof loggerMethod === "function") {
    loggerMethod.call(activeLogger, context, message);
  }
}

function setLogger(logger) {
  if (logger) {
    activeLogger = logger;
  }
}

function registerConnectionListeners() {
  if (listenersRegistered) {
    return;
  }

  listenersRegistered = true;

  connection.on("connected", () => {
    log(
      "info",
      { database: activeDatabaseName ?? connection.name },
      "MongoDB connection established",
    );
  });

  connection.on("disconnected", () => {
    log(
      "warn",
      { database: activeDatabaseName ?? connection.name ?? undefined },
      "MongoDB connection disconnected",
    );
  });

  connection.on("reconnected", () => {
    log(
      "info",
      { database: activeDatabaseName ?? connection.name },
      "MongoDB connection re-established",
    );
  });

  connection.on("error", (error) => {
    log(
      "error",
      {
        error: safeErrorDetails(error),
        database: activeDatabaseName ?? undefined,
      },
      "MongoDB connection error",
    );
  });
}

function buildConnectionSignature(config) {
  return [
    config.MONGODB_URI,
    config.MONGODB_DB_NAME,
    config.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
    config.MONGODB_MAX_POOL_SIZE,
    config.MONGODB_MIN_POOL_SIZE,
  ].join("\u0000");
}

export class DatabaseConnectionError extends Error {
  constructor(
    message = "Unable to connect to MongoDB. Verify database configuration and availability.",
    code = "DATABASE_CONNECTION_FAILED",
  ) {
    super(message);
    this.name = "DatabaseConnectionError";
    this.code = code;
  }
}

export function getDatabaseState() {
  return (
    READY_STATE_TO_DATABASE_STATE[connection.readyState] ??
    DATABASE_STATES.DISCONNECTED
  );
}

export function isDatabaseConnected() {
  return getDatabaseState() === DATABASE_STATES.CONNECTED;
}

export async function connectDatabase(config = loadEnv(), { logger } = {}) {
  setLogger(logger);
  registerConnectionListeners();

  const signature = buildConnectionSignature(config);

  if (connectingPromise) {
    if (connectionSignature !== signature) {
      throw new DatabaseConnectionError(
        "A database connection is already active or in progress with different configuration.",
        "DATABASE_CONNECTION_CONFLICT",
      );
    }

    return connectingPromise;
  }

  const state = getDatabaseState();

  if (state === DATABASE_STATES.CONNECTED) {
    if (connectionSignature !== signature) {
      throw new DatabaseConnectionError(
        "A database connection is already active or in progress with different configuration.",
        "DATABASE_CONNECTION_CONFLICT",
      );
    }

    return connection;
  }

  if (state === DATABASE_STATES.DISCONNECTING) {
    throw new DatabaseConnectionError(
      "The database connection is currently closing. Retry after disconnection completes.",
      "DATABASE_DISCONNECTING",
    );
  }

  connectionSignature = signature;
  activeDatabaseName = config.MONGODB_DB_NAME;

  connectingPromise = (async () => {
    try {
      await mongoose.connect(config.MONGODB_URI, {
        dbName: config.MONGODB_DB_NAME,
        serverSelectionTimeoutMS: config.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
        maxPoolSize: config.MONGODB_MAX_POOL_SIZE,
        minPoolSize: config.MONGODB_MIN_POOL_SIZE,
      });

      return connection;
    } catch (error) {
      log(
        "error",
        {
          error: safeErrorDetails(error),
          database: config.MONGODB_DB_NAME,
        },
        "MongoDB connection failed",
      );

      try {
        await mongoose.disconnect();
      } catch (disconnectError) {
        log(
          "error",
          { error: safeErrorDetails(disconnectError) },
          "Failed to clean up MongoDB connection after connection failure",
        );
      }

      connectionSignature = null;
      activeDatabaseName = null;
      throw new DatabaseConnectionError();
    } finally {
      connectingPromise = null;
    }
  })();

  return connectingPromise;
}

export async function disconnectDatabase({ logger } = {}) {
  setLogger(logger);

  const pendingConnection = connectingPromise;
  if (pendingConnection) {
    try {
      await pendingConnection;
    } catch {
      // The connection failure has already been handled by connectDatabase.
    }
  }

  try {
    // Always ask Mongoose to close. A dropped server can leave readyState at 0
    // while the driver still owns topology or reconnection timers.
    await mongoose.disconnect();
  } catch (error) {
    log(
      "error",
      { error: safeErrorDetails(error) },
      "Failed to disconnect from MongoDB",
    );
    throw new DatabaseConnectionError(
      "Unable to disconnect from MongoDB cleanly.",
      "DATABASE_DISCONNECTION_FAILED",
    );
  } finally {
    connectionSignature = null;
    activeDatabaseName = null;
  }
}
