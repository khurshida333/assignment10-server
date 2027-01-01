// server/src/app.js
import { randomUUID } from "node:crypto";
import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import pino from "pino";
import pinoHttp from "pino-http";
import { loadEnv } from "./config/env.js";
import { createErrorHandler } from "./middleware/error-handler.js";
import { notFound } from "./middleware/not-found.js";
import { createAdminOverviewRouter } from "./modules/admin/admin.routes.js";
import { createAiChatRouter } from "./modules/ai-chat/ai-chat.routes.js";
import { createAuthRouter } from "./modules/auth/auth.routes.js";
import { createCartRouter } from "./modules/cart/cart.routes.js";
import { createCheckoutRouter } from "./modules/checkout/checkout.routes.js";
import {
  createAdminCategoryRouter,
  createPublicCategoryRouter,
} from "./modules/categories/category.routes.js";
import { createAdminCouponRouter } from "./modules/coupons/coupons.routes.js";
import { createEngagementRouter } from "./modules/engagement/engagement.routes.js";
import { createPublicHomeRouter } from "./modules/home/home.routes.js";
import { createManagerRouter } from "./modules/manager/manager.routes.js";
import { createNotificationsRouter } from "./modules/notifications/notifications.routes.js";
import { createPaymentsRouter } from "./modules/payments/payments.routes.js";
import { createPlannerRouter } from "./modules/planner/planner.routes.js";
import {
  createAdminProductRouter,
  createPublicProductRouter,
} from "./modules/products/product.routes.js";
import {
  createAdminSellerApplicationsRouter,
  createSellerApplicationsRouter,
} from "./modules/seller-applications/seller-applications.routes.js";
import { createPublicStoreRouter } from "./modules/stores/store.routes.js";
import { createUploadRouter } from "./modules/uploads/upload.routes.js";
import { createUsersRouter } from "./modules/users/users.routes.js";
import { createWishlistRouter } from "./modules/wishlist/wishlist.routes.js";
import healthRoutes from "./routes/health.routes.js";

const defaultConfig = loadEnv();
const JSON_BODY_LIMIT = "100kb";
const PAYMENT_CALLBACK_PATHS = new Set([
  "/api/v1/seller-applications/onboarding-payment/callback",
  "/api/v1/payments/sslcommerz/callback",
  "/api/v1/payments/sslcommerz/success",
  "/api/v1/payments/sslcommerz/fail",
  "/api/v1/payments/sslcommerz/cancel",
  "/api/v1/payments/sslcommerz/ipn",
]);

function createLogger(config) {
  const options = {
    level: config.LOG_LEVEL,
    base: {
      service: "greenbasket-api",
      environment: config.NODE_ENV,
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  };

  if (config.NODE_ENV === "development" && config.LOG_LEVEL !== "silent") {
    options.transport = {
      target: "pino-pretty",
      options: {
        colorize: true,
        singleLine: true,
        translateTime: "SYS:standard",
        ignore: "pid,hostname",
      },
    };
  }

  return pino(options);
}

function createCorsError() {
  const error = new Error("Origin is not allowed.");
  error.statusCode = 403;
  error.code = "FORBIDDEN";
  error.expose = true;
  return error;
}

function createCorsOptions(allowedOrigins) {
  const allowed = new Set(allowedOrigins);

  return {
    origin(origin, callback) {
      if (!origin || allowed.has(origin)) {
        callback(null, true);
        return;
      }

      callback(createCorsError());
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "Idempotency-Key",
      "X-CSRF-Token",
    ],
    exposedHeaders: [
      "X-Request-Id",
      "Retry-After",
      "RateLimit",
      "RateLimit-Policy",
    ],
    maxAge: 600,
  };
}

function safeRequestUrl(url) {
  if (typeof url !== "string") {
    return url;
  }

  const queryIndex = url.indexOf("?");
  const fragmentIndex = url.indexOf("#");
  const endIndex = Math.min(
    queryIndex === -1 ? url.length : queryIndex,
    fragmentIndex === -1 ? url.length : fragmentIndex,
  );

  return url.slice(0, endIndex);
}

function createHttpLogger(logger) {
  return pinoHttp({
    logger,
    genReqId(_req, res) {
      const requestId = `req_${randomUUID()}`;
      res.setHeader("X-Request-Id", requestId);
      return requestId;
    },
    customLogLevel(_req, res, error) {
      if (error || res.statusCode >= 500) {
        return "error";
      }

      if (res.statusCode >= 400) {
        return "warn";
      }

      return "info";
    },
    serializers: {
      req(request) {
        return {
          id: request.id,
          method: request.method,
          url: safeRequestUrl(request.url),
        };
      },
      res(response) {
        return {
          statusCode: response.statusCode,
        };
      },
    },
  });
}

export function createApp({
  config = defaultConfig,
  logger,
  aiChatRouter,
  aiChatOptions = {},
  authRouter,
  authOptions = {},
  usersRouter,
  usersOptions = {},
  cartRouter,
  cartOptions = {},
  paymentsRouter,
  paymentsOptions = {},
  wishlistRouter,
  wishlistOptions = {},
  checkoutRouter,
  checkoutOptions = {},
  engagementRouter,
  engagementOptions = {},
  plannerRouter,
  plannerOptions = {},
  managerRouter,
  managerOptions = {},
  sellerApplicationsRouter,
  sellerApplicationsOptions = {},
  adminOverviewRouter,
  adminOverviewOptions = {},
  adminSellerApplicationsRouter,
  adminSellerApplicationsOptions = {},
  uploadRouter,
  uploadOptions = {},
  categoryRouter,
  categoryOptions = {},
  adminCategoryRouter,
  adminCategoryOptions = {},
  adminCouponRouter,
  adminCouponOptions = {},
  productRouter,
  productOptions = {},
  adminProductRouter,
  adminProductOptions = {},
  storeRouter,
  storeOptions = {},
  homeRouter,
  homeOptions = {},
  notificationsRouter,
  notificationsOptions = {},
} = {}) {
  const log = logger ?? createLogger(config);
  const app = express();

  app.disable("x-powered-by");
  app.set("trust proxy", config.TRUST_PROXY > 0 ? config.TRUST_PROXY : false);
  app.set("json escape", true);
  app.locals.logger = log;

  app.use(createHttpLogger(log));
  app.use("/api/v1/ai", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.use("/api/v1/auth", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.use("/api/v1/users", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.use("/api/v1/uploads", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.use(
    [
      "/api/v1/cart",
      "/api/v1/payments",
      "/api/v1/wishlist",
      "/api/v1/checkouts",
      "/api/v1/orders",
      "/api/v1/planner",
      "/api/v1/manager",
      "/api/v1/seller-applications",
      "/api/v1/notifications",
    ],
    (_req, res, next) => {
      res.setHeader("Cache-Control", "no-store");
      next();
    },
  );

  app.use("/api/v1/admin", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.use("/api/v1/admin/categories", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.use("/api/v1/admin/coupons", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.use("/api/v1/admin/products", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.use("/api/v1/admin/seller-applications", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.use(helmet());

  const corsMiddleware = cors(createCorsOptions(config.CORS_ALLOWED_ORIGINS));
  app.use((req, res, next) => {
    const reqPath = safeRequestUrl(req.originalUrl || req.url || req.path);
    if (PAYMENT_CALLBACK_PATHS.has(reqPath)) {
      return next();
    }
    return corsMiddleware(req, res, next);
  });

  app.use(express.json({ limit: JSON_BODY_LIMIT, strict: true }));
  app.use(cookieParser());

  app.use("/api/v1", healthRoutes);
  app.use(
    "/api/v1/ai",
    aiChatRouter ??
      createAiChatRouter({
        config,
        logger: log,
        ...aiChatOptions,
      }),
  );
  app.use(
    "/api/v1/auth",
    authRouter ??
      createAuthRouter({
        config,
        logger: log,
        ...authOptions,
      }),
  );
  app.use(
    "/api/v1/notifications",
    notificationsRouter ??
      createNotificationsRouter({
        config,
        logger: log,
        ...notificationsOptions,
      }),
  );

  app.use(
    "/api/v1/users",
    usersRouter ??
      createUsersRouter({
        config,
        logger: log,
        ...usersOptions,
      }),
  );
  app.use(
    "/api/v1/cart",
    cartRouter ?? createCartRouter({ config, logger: log, ...cartOptions }),
  );
  app.use(
    "/api/v1/payments",
    paymentsRouter ??
      createPaymentsRouter({ config, logger: log, ...paymentsOptions }),
  );
  app.use(
    "/api/v1/wishlist",
    wishlistRouter ??
      createWishlistRouter({ config, logger: log, ...wishlistOptions }),
  );
  // Checkout router is mounted at /api/v1 because it owns
  // both /checkouts and /orders endpoints.
  // Customer authentication is scoped inside checkout.routes.js.
  app.use(
    "/api/v1",
    checkoutRouter ??
      createCheckoutRouter({ config, logger: log, ...checkoutOptions }),
  );
  // Engagement router is mounted at /api/v1 so its sub-routes
  // (e.g., reviews/reactions) stay scoped inside engagement.routes.js.
  app.use(
    "/api/v1",
    engagementRouter ??
      createEngagementRouter({ config, logger: log, ...engagementOptions }),
  );
  app.use(
    "/api/v1/planner",
    plannerRouter ??
      createPlannerRouter({
        config,
        logger: log,
        ...plannerOptions,
      }),
  );
  app.use(
    "/api/v1/manager",
    managerRouter ??
      createManagerRouter({
        config,
        logger: log,
        ...managerOptions,
      }),
  );
  app.use(
    "/api/v1/seller-applications",
    sellerApplicationsRouter ??
      createSellerApplicationsRouter({
        config,
        logger: log,
        ...sellerApplicationsOptions,
      }),
  );
  app.use(
    "/api/v1/admin",
    adminOverviewRouter ??
      createAdminOverviewRouter({
        config,
        logger: log,
        ...adminOverviewOptions,
      }),
  );
  app.use(
    "/api/v1/admin/seller-applications",
    adminSellerApplicationsRouter ??
      createAdminSellerApplicationsRouter({
        config,
        logger: log,
        ...adminSellerApplicationsOptions,
      }),
  );
  app.use(
    "/api/v1/uploads",
    uploadRouter ??
      createUploadRouter({
        config,
        logger: log,
        ...uploadOptions,
      }),
  );
  app.use(
    "/api/v1/home",
    homeRouter ??
      createPublicHomeRouter({
        config,
        logger: log,
        ...homeOptions,
      }),
  );
  app.use(
    "/api/v1/stores",
    storeRouter ??
      createPublicStoreRouter({
        config,
        logger: log,
        ...storeOptions,
      }),
  );
  app.use(
    "/api/v1/categories",
    categoryRouter ??
      createPublicCategoryRouter({
        config,
        logger: log,
        ...categoryOptions,
      }),
  );
  app.use(
    "/api/v1/admin/categories",
    adminCategoryRouter ??
      createAdminCategoryRouter({
        config,
        logger: log,
        ...adminCategoryOptions,
      }),
  );
  app.use(
    "/api/v1/admin/coupons",
    adminCouponRouter ??
      createAdminCouponRouter({
        config,
        logger: log,
        ...adminCouponOptions,
      }),
  );
  app.use(
    "/api/v1/products",
    productRouter ??
      createPublicProductRouter({
        config,
        logger: log,
        ...productOptions,
      }),
  );
  app.use(
    "/api/v1/admin/products",
    adminProductRouter ??
      createAdminProductRouter({
        config,
        logger: log,
        ...adminProductOptions,
      }),
  );

  app.use(notFound);
  app.use(
    createErrorHandler({ isProduction: config.NODE_ENV === "production" }),
  );

  return app;
}

const app = createApp();

export default app;
