// server/src/routes/health.routes.js
import { Router } from "express";
import { DATABASE_STATES, getDatabaseState } from "../config/database.js";

export function createHealthRouter({
  readDatabaseState = getDatabaseState,
} = {}) {
  const router = Router();

  router.get("/health", (_req, res) => {
    res.status(200).json({
      success: true,
      data: { status: "ok" },
    });
  });

  router.get("/ready", (req, res) => {
    if (readDatabaseState() !== DATABASE_STATES.CONNECTED) {
      res.status(503).json({
        success: false,
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "Service is not ready.",
          requestId: req.id,
        },
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: {
        status: "ready",
        database: "connected",
      },
    });
  });

  return router;
}

const router = createHealthRouter();

export default router;
