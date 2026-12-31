// server/src/server.js
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { connectDatabase, disconnectDatabase } from "./config/database.js";
import { loadEnv } from "./config/env.js";

const SHUTDOWN_TIMEOUT_MS = 10_000;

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

function listen(app, port) {
  return new Promise((resolveListen, rejectListen) => {
    const server = app.listen(port);

    const onError = (error) => {
      server.removeListener("listening", onListening);
      rejectListen(error);
    };

    const onListening = () => {
      server.removeListener("error", onError);
      resolveListen(server);
    };

    server.once("error", onError);
    server.once("listening", onListening);
  });
}

function closeHttpServer(server, logger) {
  return new Promise((resolveClose, rejectClose) => {
    let settled = false;

    const finish = (error) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(forceCloseTimer);

      if (error && error.code !== "ERR_SERVER_NOT_RUNNING") {
        rejectClose(error);
        return;
      }

      resolveClose();
    };

    const forceCloseTimer = setTimeout(() => {
      logger.warn(
        "Graceful shutdown timed out; closing remaining HTTP connections",
      );
      server.closeAllConnections?.();
    }, SHUTDOWN_TIMEOUT_MS);

    forceCloseTimer.unref();

    server.close(finish);
    server.closeIdleConnections?.();
  });
}

async function performShutdown(server, logger, reason) {
  logger.info({ reason }, "Shutdown requested; stopping HTTP server");

  let shutdownFailed = false;

  try {
    await closeHttpServer(server, logger);
    logger.info("HTTP server closed");
  } catch (error) {
    shutdownFailed = true;
    logger.error(
      { error: safeErrorDetails(error) },
      "Failed to close HTTP server cleanly",
    );
  }

  try {
    await disconnectDatabase({ logger });
    logger.info("MongoDB connection closed");
  } catch (error) {
    shutdownFailed = true;
    logger.error(
      { error: safeErrorDetails(error) },
      "Failed to disconnect MongoDB cleanly",
    );
  }

  if (shutdownFailed) {
    process.exitCode = 1;
    return;
  }

  logger.info("Graceful shutdown complete");
}

function registerShutdownHandlers(server, logger) {
  let shutdownPromise = null;

  const shutdown = (reason) => {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    shutdownPromise = performShutdown(server, logger, reason);
    return shutdownPromise;
  };

  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });

  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });

  server.on("error", (error) => {
    logger.error({ error: safeErrorDetails(error) }, "HTTP server error");
    void shutdown("SERVER_ERROR");
  });
}

export async function start() {
  let config;

  try {
    config = loadEnv();
  } catch (error) {
    console.error(
      error instanceof Error
        ? error.message
        : "Invalid environment configuration.",
    );
    process.exitCode = 1;
    return;
  }

  let app;

  try {
    const appModule = await import("./app.js");
    app = appModule.default;
  } catch (error) {
    console.error(
      "Failed to initialize the GreenBasket API application.",
      safeErrorDetails(error),
    );
    process.exitCode = 1;
    return;
  }

  const logger = app.locals.logger;

  try {
    await connectDatabase(config, { logger });
  } catch (error) {
    logger.fatal(
      { error: safeErrorDetails(error) },
      "MongoDB connection failed; server startup aborted",
    );

    try {
      await disconnectDatabase({ logger });
    } catch {
      // connectDatabase already attempted cleanup; preserve the original failure.
    }

    process.exitCode = 1;
    return;
  }

  let server;

  try {
    server = await listen(app, config.PORT);
  } catch (error) {
    logger.fatal(
      { error: safeErrorDetails(error), port: config.PORT },
      "Failed to start HTTP server; startup aborted",
    );

    try {
      await disconnectDatabase({ logger });
    } catch (disconnectError) {
      logger.error(
        { error: safeErrorDetails(disconnectError) },
        "Failed to disconnect MongoDB after startup failure",
      );
    }

    process.exitCode = 1;
    return;
  }

  logger.info({ port: config.PORT }, "GreenBasket API server started");
  registerShutdownHandlers(server, logger);
}

const entryPath = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href
  : null;

if (entryPath === import.meta.url) {
  start().catch((error) => {
    console.error("Unexpected startup error.", safeErrorDetails(error));
    process.exitCode = 1;
  });
}
