<!-- server/README.md -->

# GreenBasket Server

Express + MongoDB API foundation for the GreenBasket backend.

The server contains the HTTP foundation, validated environment and database lifecycle, shared security/error handling, authentication primitives and email/password endpoints, the Stage 4 durable outbox/job worker, the Stage 5 public marketplace catalogue, and the Stage 6 customer cart and checkout/order flow. Stage 5 includes public categories, products and store-offer comparisons, active-store discovery, admin catalogue APIs, constrained image upload support, and a consolidated homepage endpoint. Stage 6 adds server-authoritative multi-store quotes, atomic stock reservations, idempotent parent/child order creation, cancellation, and durable reservation expiry. Payment processing, coupon application, seller onboarding, Store Manager operations, and later modules remain outside this scope.

## Requirements

- Node.js 22 or newer
- npm
- MongoDB Atlas or a local MongoDB deployment
- A replica set or sharded cluster for MongoDB transactions (MongoDB Atlas clusters qualify)

## Setup

```bash
cd server
npm install
```

Copy `.env.example` to `.env` for local development and adjust values as needed, including generating the required signing secrets described below. Do not commit `.env` or real credentials.

```bash
cp .env.example .env
npm run dev
```

The HTTP server does not start listening until the initial MongoDB connection succeeds. If the database is unavailable, startup fails clearly and exits with a non-zero code.

## MongoDB setup

### MongoDB Atlas

1. Create an Atlas cluster and a dedicated database for each environment.
2. Create a database user with least-privilege access to the application database.
3. Restrict network access to the required deployment or development addresses.
4. Copy the cluster's SRV connection string into `MONGODB_URI` in your local `.env`.
5. Replace the placeholders with real values only in your local or deployment environment, and URL-encode any special characters in the password.
6. Set `MONGODB_DB_NAME` to the database name you want Mongoose to use.

Safe example using placeholder credentials only:

```env
MONGODB_URI=mongodb+srv://<username>:<password>@<cluster-name>.mongodb.net/?retryWrites=true&w=majority
MONGODB_DB_NAME=greenbasket_dev
```

The placeholders above are not real credentials. Never put a real connection string in `.env.example`, documentation, source control, logs, or API responses.

### Local development

The default development configuration connects to a local MongoDB server:

```env
MONGODB_URI=mongodb://127.0.0.1:27017
MONGODB_DB_NAME=greenbasket_dev
```

Start a local MongoDB server before running the application. For local transaction testing, configure MongoDB as a replica set (for example, a single-node replica set) or use a development Atlas cluster. The default `mongodb://127.0.0.1:27017` URI is suitable for basic local connectivity, but transactions require a replica-set-capable deployment.

## Environment variables

| Variable                                    | Description                                                                                    | Default                                                                 |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `NODE_ENV`                                  | `development`, `test`, or `production`                                                         | `development`                                                           |
| `PORT`                                      | HTTP port, integer from 1 to 65535                                                             | `4000`                                                                  |
| `LOG_LEVEL`                                 | Pino log level: `fatal`, `error`, `warn`, `info`, `debug`, `trace`, or `silent`                | `info`                                                                  |
| `CLIENT_URL`                                | Frontend origin used as the default CORS origin                                                | `http://localhost:5173`                                                 |
| `CORS_ALLOWED_ORIGINS`                      | Comma-separated allow-list of frontend origins; wildcards are rejected                         | `CLIENT_URL`                                                            |
| `MONGODB_URI`                               | MongoDB connection URI using `mongodb://` or `mongodb+srv://`                                  | `mongodb://127.0.0.1:27017` in development/test; required in production |
| `MONGODB_DB_NAME`                           | Database name used by Mongoose                                                                 | `greenbasket_dev`, `greenbasket_test`, or `greenbasket` by environment  |
| `MONGODB_SERVER_SELECTION_TIMEOUT_MS`       | Positive integer timeout in milliseconds for selecting a MongoDB server                        | `10000`                                                                 |
| `MONGODB_MAX_POOL_SIZE`                     | Positive integer maximum MongoDB connection pool size                                          | `10`                                                                    |
| `MONGODB_MIN_POOL_SIZE`                     | Positive integer minimum MongoDB connection pool size; must not exceed `MONGODB_MAX_POOL_SIZE` | `1`                                                                     |
| `JWT_ACCESS_SECRET`                         | Access-token signing secret; at least 32 characters, no surrounding whitespace                 | Required outside `test`                                                 |
| `JWT_ACCESS_PREVIOUS_SECRET`                | Optional previous access-token signing secret for key rotation                                 | Unset                                                                   |
| `ACCESS_TOKEN_TTL_SECONDS`                  | Approved access-token lifetime; must remain `900`                                              | `900`                                                                   |
| `JWT_ISSUER`                                | Token issuer identifier, 1 to 200 trimmed characters                                           | `greenbasket-api`                                                       |
| `JWT_AUDIENCE`                              | Token audience identifier, 1 to 200 trimmed characters                                         | `greenbasket-web`                                                       |
| `CSRF_SECRET`                               | CSRF-token signing secret; at least 32 characters, no surrounding whitespace                   | Required outside `test`                                                 |
| `CSRF_PREVIOUS_SECRET`                      | Optional previous CSRF signing secret for rotation                                             | Unset                                                                   |
| `REFRESH_TOKEN_TTL_SECONDS`                 | Approved absolute refresh-session lifetime; must remain `604800`                               | `604800`                                                                |
| `GOOGLE_CLIENT_ID`                          | Public Google Identity Services web client ID; must end in `.apps.googleusercontent.com`       | Unset until Google authentication is enabled                            |
| `COOKIE_SAME_SITE`                          | Cookie SameSite policy: `lax`, `strict`, or `none`                                             | `lax`                                                                   |
| `COOKIE_SECURE`                             | Whether auth cookies require HTTPS; `true` or `false`                                          | `true` in production; `false` in development/test                       |
| `TRUST_PROXY`                               | Number of trusted reverse-proxy hops, integer from 0 to 10                                     | `0`                                                                     |
| `AUTH_RATE_LIMIT_REGISTER_WINDOW_SECONDS`   | Registration rate-limit window in seconds, integer from 1 to 86400                             | `3600`                                                                  |
| `AUTH_RATE_LIMIT_REGISTER_MAX`              | Maximum registration requests per window, integer from 1 to 10000                              | `5`                                                                     |
| `AUTH_RATE_LIMIT_LOGIN_WINDOW_SECONDS`      | Login rate-limit window in seconds, integer from 1 to 86400                                    | `900`                                                                   |
| `AUTH_RATE_LIMIT_LOGIN_MAX`                 | Maximum login requests per window, integer from 1 to 10000                                     | `10`                                                                    |
| `AUTH_RATE_LIMIT_REFRESH_WINDOW_SECONDS`    | Refresh rate-limit window in seconds, integer from 1 to 86400                                  | `900`                                                                   |
| `AUTH_RATE_LIMIT_REFRESH_MAX`               | Maximum refresh requests per window, integer from 1 to 10000                                   | `60`                                                                    |
| `AUTH_RATE_LIMIT_LOGOUT_WINDOW_SECONDS`     | Logout rate-limit window in seconds, integer from 1 to 86400                                   | `900`                                                                   |
| `AUTH_RATE_LIMIT_LOGOUT_MAX`                | Maximum logout requests per window, integer from 1 to 10000                                    | `30`                                                                    |
| `AUTH_RATE_LIMIT_LOGOUT_ALL_WINDOW_SECONDS` | Logout-all rate-limit window in seconds, integer from 1 to 86400                               | `900`                                                                   |
| `AUTH_RATE_LIMIT_LOGOUT_ALL_MAX`            | Maximum logout-all requests per window, integer from 1 to 10000                                | `10`                                                                    |
| `AUTH_RATE_LIMIT_ME_WINDOW_SECONDS`         | Current-user rate-limit window in seconds, integer from 1 to 86400                             | `60`                                                                    |
| `AUTH_RATE_LIMIT_ME_MAX`                    | Maximum current-user requests per window, integer from 1 to 10000                              | `120`                                                                   |

Configuration is validated with Zod when the process starts. Invalid values stop startup with a clear error that names the invalid field without printing connection strings, credentials, or signing-secret values. In production, `MONGODB_URI` must be provided explicitly, `COOKIE_SECURE` must be true, and auth signing secrets must be explicitly configured.

The application never logs the MongoDB URI, credentials, signing secrets, or tokens. Database logs include only safe fields such as the database name, error name, and error code.

## Development marketplace seed

`npm run seed:dev` creates deterministic local categories, products, active stores, and store offers for the public marketplace. Configure the local `MONGODB_URI` and a non-production `MONGODB_DB_NAME` first. The command refuses `NODE_ENV=production`, the production database name `greenbasket`, and database names containing `prod`. It is an idempotent development fixture, not a production migration or an Admin onboarding workflow; its placeholder store-manager user has no password and cannot sign in.

```bash
npm run seed:dev
```

The seed is verified against an isolated in-memory MongoDB replica set for repeatability, expected records/prices, production-name refusal, and the complete public catalogue/homepage journey. The test does not write to a developer database.

## Authentication

The Stage 3.4 email/password authentication HTTP endpoints are implemented and mounted under `/api/v1/auth`. Google sign-in, email verification, password recovery, and admin provisioning are not implemented in this stage.

### Required variables for startup

Outside `NODE_ENV=test`, the server requires explicit, sufficiently strong values for:

- `JWT_ACCESS_SECRET`
- `CSRF_SECRET`

Both must be at least 32 characters and must not have leading or trailing whitespace or line breaks. In `NODE_ENV=test`, omitted secrets use fixed, test-only deterministic values so the test suite does not depend on a developer environment file. Those test values are not acceptable for development or production.

`JWT_ACCESS_PREVIOUS_SECRET` and `CSRF_PREVIOUS_SECRET` are optional and intended only for rotation. Leave them empty until performing a rotation.

Google authentication will use Google Identity Services ID-token verification with `GOOGLE_CLIENT_ID`. No Google client secret is required, and redirect-based OAuth state handling is not part of the approved design. `GOOGLE_CLIENT_ID` is optional while Google authentication is unimplemented; configure it before enabling Google sign-in.

### Generate signing secrets

Generate each secret independently with a cryptographically secure random source. For example, run this once per secret in a terminal that is not saving output to a shared log:

```bash
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64'))"
```

Put generated values only in the local or deployment environment. Never commit them, paste real values into `.env.example` or documentation, or reuse the same secret for access and CSRF signing. To rotate, move the old current value to the matching `*_PREVIOUS_SECRET`, generate a new current value, and remove the previous value after the overlap window has passed. Access tokens and ordinary CSRF tokens expire after 15 minutes. Refresh-purpose CSRF tokens can remain valid for the lifetime of the refresh session (up to 7 days), so keep `CSRF_PREVIOUS_SECRET` for the full refresh overlap window if existing sessions must refresh without interruption during rotation.

### Fixed token lifetimes

- Access tokens: 15 minutes (`ACCESS_TOKEN_TTL_SECONDS=900`). HS256 JWT signing is the approved approach.
- Refresh sessions: 7 days absolute (`REFRESH_TOKEN_TTL_SECONDS=604800`), with no sliding extension.
- Ordinary CSRF tokens: 15 minutes (`CSRF_TOKEN_TTL_SECONDS` in `src/services/csrf.service.js`), capped by the session family's absolute expiry; not environment-configurable. Used for `POST /logout` and `POST /logout-all`.
- Refresh CSRF tokens: `REFRESH_TOKEN_TTL_SECONDS` (7 days), capped by the session family's absolute expiry; not separately environment-configurable. Used only for `POST /refresh`.

The configuration rejects attempts to change the approved access and refresh values.

### Implemented authentication primitives

- `src/services/access-token.service.js` signs and verifies HS256 JWTs with `JWT_ACCESS_SECRET` and accepts `JWT_ACCESS_PREVIOUS_SECRET` during rotation. Access tokens carry only `sub`, `sid` (the session family identifier), `iss`, `aud`, `iat`, and `exp`; role or permission claims are ignored and never trusted.
- `src/shared/refresh-token.js` generates opaque 256-bit refresh tokens and SHA-256 hashes before storage.
- `src/services/session.service.js` creates session families in `AuthSession`, stores only refresh-token hashes, rotates refresh tokens atomically with `runInTransaction` while preserving the family identifier and absolute seven-day expiry, revokes the current family on logout, supports logout-all and account-disabled revocation, and revokes remaining active family sessions with reason `reuse` when a rotated or revoked refresh token is presented again. Refresh rotation, logout, logout-all, account-disabled revocation, and reuse revocation all run inside MongoDB transactions and never fall back to non-transactional writes. Raw refresh tokens, hashes, session IDs, and family IDs are never logged.
- `src/services/csrf.service.js` issues HMAC-signed, expiring, family-bound CSRF tokens using `CSRF_SECRET` and accepts `CSRF_PREVIOUS_SECRET` during rotation. Ordinary (`v1`, purpose `request`, 15 minutes) and refresh (`v1r`, purpose `refresh`, refresh-session lifetime capped by family expiry) tokens are purpose-separated and cannot be substituted for each other. CSRF tokens are not authentication credentials and are never read as access tokens.
- `src/middleware/authenticate.js` reads the access cookie, verifies the JWT, checks the active session family and active user in MongoDB, reloads current roles from MongoDB on every request, and attaches only safe user and session context to the request.
- `src/middleware/authorize-role.js` exports `authorizeRole(...roles)`, which enforces allowed roles using the database-loaded user context, returning `401` for missing authentication and `403` for insufficient roles with the standard error envelope.
- `src/modules/auth/auth.service.js` implements customer registration, email/password login with Argon2id verification and rehash-on-login, refresh rotation, and logout operations. Unknown, wrong-password, passwordless, inactive, and suspended accounts all receive the same generic login failure and perform one Argon2id verification, using a dummy Argon2id hash when no usable password hash exists.
- `src/middleware/require-csrf.js`, `validate-request.js`, and `rate-limit.js` implement header-only CSRF validation, strict Zod body validation, and per-endpoint in-memory rate limiting.

### Authentication HTTP endpoints

All responses under `/api/v1/auth` set `Cache-Control: no-store`, including validation, rate-limit, authentication, CSRF, and service errors.

| Method | Path                      | Middleware order                                                                  | Success                                       |
| ------ | ------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------- |
| `POST` | `/api/v1/auth/register`   | rate limit -> strict body validation -> handler                                   | `201` with session response                   |
| `POST` | `/api/v1/auth/login`      | rate limit -> strict body validation -> handler                                   | `200` with session response                   |
| `POST` | `/api/v1/auth/refresh`    | rate limit -> refresh-cookie presence -> refresh CSRF and family check -> handler | `200` with rotated session response           |
| `POST` | `/api/v1/auth/logout`     | rate limit -> access authentication -> ordinary CSRF -> handler                   | `200` `{ "success": true, "data": {} }`       |
| `POST` | `/api/v1/auth/logout-all` | rate limit -> access authentication -> ordinary CSRF -> handler                   | `200` `{ "success": true, "data": {} }`       |
| `GET`  | `/api/v1/auth/me`         | rate limit -> access authentication -> handler                                    | `200` with current user and fresh CSRF tokens |

Registration accepts `{ name, email, password, photoURL? }`; login accepts `{ email, password }`. Validation is strict: unknown fields and client-supplied roles, status, IDs, or verification fields are rejected with `400 VALIDATION_ERROR`. Registration always creates an active account with only the `customer` role and a hashed password. It then attempts to create a session and sign tokens. If session or token issuance fails after the account is created, the response is `503 SERVICE_UNAVAILABLE`, no cookies are set, the account is kept, a retry may return `409 CONFLICT`, and the user can recover by logging in.

Successful register, login, refresh, and `/me` responses have this shape (logout returns an empty `data` object):

```json
{
  "success": true,
  "data": {
    "user": {
      "id": "...",
      "name": "...",
      "email": "...",
      "photoURL": "...",
      "roles": ["customer"],
      "status": "active"
    },
    "csrfToken": "...",
    "refreshCsrfToken": "..."
  }
}
```

No password hash, raw access or refresh token, session ID, family ID, signing secret, or internal database detail is returned in JSON or written to logs. Access and refresh tokens travel only in HTTP-only cookies. CSRF tokens are returned in JSON and must be sent only in the `X-CSRF-Token` header; values in query strings or request bodies are ignored.

Authentication errors use the standard `{ success: false, error: { code, message, requestId } }` envelope:

| Code                  | Status | Used for                                                                                                        |
| --------------------- | ------ | --------------------------------------------------------------------------------------------------------------- |
| `VALIDATION_ERROR`    | `400`  | Invalid or unknown registration/login request fields                                                            |
| `INVALID_CREDENTIALS` | `401`  | Generic email/password login failure                                                                            |
| `UNAUTHENTICATED`     | `401`  | Missing or invalid access/refresh session, unknown refresh token, inactive account refresh                      |
| `FORBIDDEN`           | `403`  | Missing, invalid, wrong-purpose, or wrong-family CSRF token                                                     |
| `CONFLICT`            | `409`  | Registration email already exists                                                                               |
| `RATE_LIMITED`        | `429`  | Per-endpoint client IP rate limit exceeded                                                                      |
| `SERVICE_UNAVAILABLE` | `503`  | Registration session issuance failure, refresh dependency failure, or unconfirmed logout revocation transaction |

#### CSRF protocol

- Both token types are HMAC-SHA256 signed, expiring, purpose-separated, and bound to the session family identifier in their signed payload.
- Ordinary tokens use version `v1`, purpose `request`, and a 900-second lifetime capped by the session family's absolute expiry. `POST /logout` and `POST /logout-all` require one in `X-CSRF-Token`.
- Refresh tokens use version `v1r`, purpose `refresh`, and a lifetime equal to `REFRESH_TOKEN_TTL_SECONDS`, capped by the session family's absolute expiry. `POST /refresh` requires one in `X-CSRF-Token` and an ordinary token is rejected.
- For refresh, the middleware verifies the signed refresh-purpose CSRF token, reads the refresh record's family, and requires the family to match before any rotation or reuse detection runs. A wrong-family token returns `403 FORBIDDEN` without revoking or rotating any session. An unknown refresh token returns `401 UNAUTHENTICATED`.
- `GET /me` returns freshly generated ordinary and refresh tokens for the current session family. Refresh responses replace both values.

#### Session and revocation guarantees

- Refresh rotation, logout, logout-all, account-disabled revocation, and reuse revocation use `runInTransaction` with snapshot read concern, majority write concern, and primary read preference. There is no non-transactional fallback.
- Logout revokes the current session family with reason `logout`. Logout-all revokes every active session for the user with reason `logout_all`. Refresh-token reuse revokes only the affected family with reason `reuse`.
- Logout and logout-all clear both cookies only after the revocation transaction is confirmed. If the transaction fails or returns no confirmation, the API returns `503 SERVICE_UNAVAILABLE`, does not report success, does not clear cookies, and leaves sessions unchanged so the client can retry.
- Failed refresh requests never set, replace, or clear cookies, including CSRF failures, reuse detection, inactive accounts, and concurrent refresh conflicts.
- Real concurrency tests against the in-memory MongoDB replica set verify that a refresh cannot survive a confirmed logout or logout-all, that logout/logout-all fail safely and can be retried when a refresh commits first, and that losing concurrent refresh requests receive a generic `401` without cookies.

#### Rate limits

Each authentication endpoint has its own fixed-window in-memory limiter keyed by the client IP from Express `req.ip` using the configured `TRUST_PROXY` hop count. IPv6 clients are grouped by subnet using the `express-rate-limit` IPv6 key generator. Exceeding a limit returns `429 RATE_LIMITED` with the standard envelope plus `RateLimit`, `RateLimit-Policy`, and `Retry-After` headers; those headers are exposed through CORS for allowed origins.

- Rate limits run before validation on register/login, before refresh-cookie and CSRF checks on refresh, before authentication and CSRF checks on logout/logout-all, and before authentication on `/me`.
- **Limitation:** storage is in memory per server process. Counters reset on restart and are not shared or coordinated across multiple processes or instances. A multi-instance deployment does not have a global rate limit unless a shared store is added later; no Redis or other external store is used in this stage.
- The 12 settings and their defaults/ranges are documented in [Environment variables](#environment-variables) and `.env.example`.

### Cookie deployment assumptions

The cookie helpers in `src/shared/cookies.js` issue and clear:

- Access cookie: `__Host-gb_access`, `Path=/`, up to `Max-Age=900` seconds, `HttpOnly`, `Secure` in production, host-only (no `Domain` attribute), configured `SameSite`.
- Refresh cookie: `__Secure-gb_refresh`, `Path=/api/v1/auth`, up to `Max-Age=604800` seconds, `HttpOnly`, `Secure` in production, host-only (no `Domain` attribute), configured `SameSite`.
- Register, login, and successful refresh set both cookies only after token issuance succeeds. The `Max-Age` values reflect the remaining lifetime of the newly issued access token and the session family's fixed absolute expiry, so refresh never extends the seven-day session.
- Clearing uses the same names, paths, and security attributes with an expired cookie. Only confirmed logout and logout-all clear cookies; failed refreshes, failed logins, validation errors, rate limits, CSRF failures, and `503` responses leave client cookies untouched.
- Server code never returns raw access or refresh tokens in JSON and does not store them in browser storage. CSRF tokens are returned in JSON for the client to keep in memory and send in `X-CSRF-Token`.

Recommended production topology: `app.example.com` for the frontend and `api.example.com` for the API on the same registrable domain. With that topology, `COOKIE_SAME_SITE=lax` (or `strict`) can work with credentialed cross-origin API requests, strict CORS, and CSRF protection. The frontend and API remain different origins, so exact CORS allow-listing is still required.

If the frontend and API are on unrelated registrable domains, such as separate provider-assigned domains, browsers treat requests as cross-site. That deployment would require `COOKIE_SAME_SITE=none` with `COOKIE_SECURE=true`, and may still fail or degrade because of third-party-cookie restrictions and browser blocking. Prefer custom domains under one registrable domain.

`COOKIE_SAME_SITE=none` requires `COOKIE_SECURE=true`. Production rejects `COOKIE_SECURE=false`.

### Proxy trust

`TRUST_PROXY` is an explicit hop count, not a trust-all switch. Keep it at `0` when the API is directly reachable. When a known reverse proxy is in front of the API, set it to the exact number of trusted hops (commonly `1` for a single Render proxy). Do not trust arbitrary `X-Forwarded-For` input. Incorrect proxy trust makes IP-based authentication rate limiting and session metadata unreliable; strict CORS remains unchanged.

## Scripts

| Script                 | Purpose                                          |
| ---------------------- | ------------------------------------------------ |
| `npm run dev`          | Start with Node watch mode                       |
| `npm start`            | Start the server                                 |
| `npm run worker`       | Start the standalone background worker           |
| `npm run worker:dev`   | Start the background worker with Node watch mode |
| `npm test`             | Run the test suite once                          |
| `npm run test:watch`   | Run tests in watch mode                          |
| `npm run lint`         | Run ESLint                                       |
| `npm run format`       | Format with Prettier                             |
| `npm run format:check` | Check formatting without changing files          |
| `npm run check`        | Lint, formatting check, and tests                |

## Database lifecycle

`src/config/database.js` owns the reusable Mongoose connection lifecycle:

- Connects with `dbName`, `maxPoolSize`, `minPoolSize`, and `serverSelectionTimeoutMS` taken from the validated configuration.
- Reuses an in-progress or established connection for the same configuration instead of opening duplicates.
- Rejects a connection attempt with a different configuration while a connection is active or in progress.
- Handles Mongoose `connected`, `disconnected`, `reconnected`, and `error` events with safe structured logs.
- Exposes `getDatabaseState()` and `isDatabaseConnected()` for readiness checks.
- Provides `disconnectDatabase()` for clean shutdown; repeated disconnection is safe.
- On a failed connection, logs a sanitized failure, cleans up the failed connection, and throws a safe `DatabaseConnectionError` so startup cannot silently continue.

On `SIGINT` or `SIGTERM`, the server stops accepting new HTTP connections, closes the HTTP server gracefully, disconnects from MongoDB, logs each stage, and then exits. Duplicate shutdown requests do not run the shutdown sequence twice.

## Transactions

`src/config/transactions.js` exports `runInTransaction(work, transactionOptions)`:

```js
import { runInTransaction } from "./src/config/transactions.js";

const result = await runInTransaction(async (session) => {
  // Pass { session } to every Mongoose operation that must be atomic.
  return "result";
});
```

Behavior:

- Starts a Mongoose session and transaction using snapshot read concern, majority write concern, and primary read preference by default.
- Awaits the async callback and commits when it resolves.
- Aborts when the callback or commit fails.
- Always ends the session, including after commit or failure.
- Propagates errors to the caller and never falls back to non-transactional writes.

MongoDB transactions require a replica set or sharded cluster. Standalone MongoDB deployments do not support multi-document transactions, and transaction errors are not hidden. Keep transactions short, use the provided `session` for every operation in the transaction, and do not call external services while a transaction is open.

`src/services/session.service.js` uses `runInTransaction` for refresh-token rotation, logout, logout-all, account-disabled revocation, and reuse revocation. It never falls back to non-transactional writes when a transaction fails. Rotation rollback or write conflicts reject safely with a generic authentication error; logout and logout-all transaction failures surface as `503 SERVICE_UNAVAILABLE` without clearing cookies.

## Durable outbox, jobs, and background worker

Stage 4 adds MongoDB-backed background processing on the existing approved `outboxEvents` and `jobRecords` collections. **No new collections, dependencies, environment variables, or public HTTP endpoints** are added, and existing authentication/session behavior is unchanged. Full field and index definitions are in `DATABASE_SCHEMA.md` §§27, 28, and 33.

### Running the worker

```bash
npm run worker       # node src/worker.js
npm run worker:dev   # node --watch src/worker.js
```

- `src/worker.js` is a separate process entry point. It never imports `src/app.js`, never opens an HTTP listener, and connects/disconnects MongoDB through `src/config/database.js`. It can be deployed as an independent Render background worker or run alongside the API process on a schedule.
- Worker environment uses the existing validated `loadEnv()` (`MONGODB_URI`, `MONGODB_DB_NAME`, pool sizes, `LOG_LEVEL`, `NODE_ENV`). Because `loadEnv()` validates shared settings, outside `NODE_ENV=test` the environment must still supply `JWT_ACCESS_SECRET` and `CSRF_SECRET` (and `MONGODB_URI` in production); no worker-specific environment variables exist. Lease, timeout, and retry tuning are validated constructor options on `createWorkerRunner` / `startWorkerProcess` (with `DEFAULT_WORKER_OPTIONS` defaults), not environment variables.
- Before starting the poll loop, startup runs `createIndexes()` on both models (creates missing schema indexes only; never calls `syncIndexes()` or drops indexes).
- Logs use Pino with `base.service: "greenbasket-worker"` (and `environment`, `workerId`), `pino-pretty` in non-silent development only.

### Transactional outbox (`src/services/outbox.service.js`)

`enqueueOutboxEvent` requires an active MongoDB transaction session by default so business changes and their outbox events commit or abort atomically:

```js
import { runInTransaction } from "./src/config/transactions.js";
import { createOutboxService } from "./src/services/outbox.service.js";

const outboxService = createOutboxService();

const result = await runInTransaction(async (session) => {
  const businessDoc = await BusinessModel.create([fields], { session });
  const event = await outboxService.enqueueOutboxEvent(
    {
      eventType: "checkout.created",
      aggregateType: "checkout",
      aggregateId: businessDoc[0]._id,
      payload: { checkoutId: String(businessDoc[0]._id) },
      deduplicationKey: `checkout.created:${businessDoc[0]._id}`,
    },
    { session },
  );
  return { businessDoc, event };
});
```

- Without `session.inTransaction()`, `enqueueOutboxEvent` throws `OutboxTransactionRequiredError` unless `requireTransaction: false` is explicitly requested for standalone (non-business-coupled) inserts. Never set `requireTransaction: false` for business writes; it never falls back silently.
- Uncommitted outbox rows are invisible to workers on other sessions. Duplicate `deduplicationKey` **inside** a transaction propagates `11000` and aborts the whole transaction (never catching and continuing on an aborted session); **outside** a transaction, identical event identity returns the existing event while a key mismatch throws `OutboxDeduplicationConflictError`.
- `TransactionCommitError.outcome === "failed"` means commit definitely failed (rolled back); `"unknown"` means commit outcome is unconfirmed — reconcile via idempotent business constraints/deduplication keys rather than blind non-idempotent retries.
- `payload` must be a plain JSON object (≤ 16 KB serialized, depth ≤ 6, ≤ 100 keys per object, no `$`-prefixed or `.`-containing keys, no credential-named keys or credential-shaped values such as JWTs, argon2/bcrypt hashes, or Bearer tokens).

### Durable jobs (`src/services/job.service.js`)

- `scheduleJob({ jobType, referenceId?, payload?, scheduledAt?, deduplicationKey?, maxAttempts? }, { session? })` returns `{ job, created }`.
- Without `session`, single-document insert is atomic in MongoDB and `deduplicationKey` gives idempotent enqueue (`created: false` for an existing matching `jobType`/`referenceId`; `JobDeduplicationConflictError` if the key belongs to a different job).
- When a job is coupled to a business change (for example a reservation-expiry job created with a checkout), pass the transaction `session` (must be `session.inTransaction()` or `JobTransactionRequiredError` is thrown) so the job commits or rolls back with the business write. Duplicate keys inside a transaction abort that transaction.
- `scheduledAt` is the **current due/next-attempt time**: initial run time on creation and moved forward on retry (there is no separate `nextAttemptAt` on jobs). `referenceId` is nullable so global sweep jobs without a single reference document are supported; `{ jobType, referenceId }` is non-unique.

### Claim, lease, retry, and recovery model

Both queues share the lease state machine in `src/background/lease-queue.js`:

- **Claim:** one atomic `findOneAndUpdate` per document (never `updateMany` for claims) over either due `pending` rows (`dueField <= now`, `attempts < maxAttempts`, ordered by due field then `_id`) or expired-lease `processing` rows (`leaseExpiresAt <= now`, `attempts < maxAttempts`). Claims set `lockedBy` (unique `worker_<hostname>_<pid>_<uuid>` per process start), `lockedAt`, `leaseExpiresAt`, a fresh per-claim `leaseToken` (UUID), and `$inc` `attempts`. Alternating queue and due-vs-expired preference prevents starvation. MongoDB's write-lock filter re-check makes concurrent workers safe.
- **Lease & fencing:** while a handler runs, heartbeats extend `leaseExpiresAt` every `heartbeatIntervalMs` only when `leaseToken` matches and `leaseExpiresAt > now`. `complete` and `failOrRetry` also require matching `_id`, `status: "processing"`, `leaseToken`, and `leaseExpiresAt > now`. A stale worker whose lease expired or was reclaimed cannot overwrite state (`applied: false`, logged as fenced). `processing` always has all four lease fields non-null; all other statuses have them `null`.
- **Retry & backoff:** `attempts` counts started attempts (incremented at claim). Default `maxAttempts` is **8** total attempts. Retry delay uses exponential backoff with **equal jitter**: `exp = min(maxBackoffMs, baseDelayMs * 2^(attempt - 1))`, `delay = floor(exp/2 + random() * exp/2)` with `baseDelayMs` 30s and `maxBackoffMs` 15 min (ranges for failed attempts 1–7: 15–30s, 30–60s, 60–120s, 120–240s, 240–480s, 450–900s, 450–900s). Non-retryable errors (`PermanentHandlerError` or `error.retryable === false`), invalid payloads, and unregistered handler types (`HANDLER_NOT_REGISTERED`) go straight to `failed` on that attempt.
- **Terminal `failed`:** `failed` is the absorbing terminal/dead-letter state (status enums are unchanged). Rows in `failed` are never claimed, reopened, or TTL-deleted. Crash loops consume attempt budget because `attempts` increments at claim; an expired-lease reaper marks rows with `attempts >= maxAttempts` as `failed` (`lastErrorCode: "MAX_ATTEMPTS_EXHAUSTED"`) only if their lease is still expired at write time.
- **No transactions in workers:** claims, heartbeats, completions, failure updates, and reaping are atomic single-document updates (or bounded re-checked `updateMany` for reaping) without sessions or multi-document transactions. **Handlers never receive a Mongoose `session` or `leaseToken`.** Context passed to handlers is `{ id, type, payload, deduplicationKey, attempt, maxAttempts, workerId, now, signal }`.

### Default worker options

| Option                | Default  | Meaning                                                                           |
| --------------------- | -------- | --------------------------------------------------------------------------------- |
| `maxAttempts`         | `8`      | Default attempt budget stored on new records (must be 1–100)                      |
| `baseDelayMs`         | `30000`  | Base retry backoff (30s)                                                          |
| `maxBackoffMs`        | `900000` | Max retry backoff cap (15 minutes)                                                |
| `leaseDurationMs`     | `60000`  | Lease lifetime per claim / heartbeat extension (60s)                              |
| `heartbeatIntervalMs` | `20000`  | Heartbeat period while handler runs (must be `< leaseDurationMs`)                 |
| `handlerTimeoutMs`    | `120000` | Hard per-handler timeout; aborts `signal` and records retryable `HANDLER_TIMEOUT` |
| `concurrency`         | `5`      | Shared in-process concurrent handler cap across outbox + jobs (1–100)             |
| `pollIntervalMs`      | `1000`   | Idle poll interval (1s), abortable on shutdown                                    |
| `maxPollBackoffMs`    | `30000`  | Cap on jittered poll backoff after consecutive MongoDB poll errors                |
| `shutdownTimeoutMs`   | `10000`  | Graceful drain window (10s)                                                       |
| `reaperBatchSize`     | `50`     | Max exhausted rows per reaper pass                                                |

### Handler registry, idempotency, and event-to-job flow

- `src/background/handler-registry.js` (`createHandlerRegistry`) is an explicit allowlist: `register(type, handler)` validates type syntax and requires a function, and **throws on duplicate registration**. `resolve`, `has`, and `listTypes` are read-only lookups. No filesystem discovery or dynamic `import()` from database strings occurs. Unregistered types on claimed records fail immediately with `HANDLER_NOT_REGISTERED`.
- Execution is **at-least-once**. Event handlers can perform an idempotent side effect directly or schedule a durable follow-up job with `scheduleJob` using a deterministic `deduplicationKey` (for example `<outboxId>:<step>`) so outbox retries never create duplicate jobs. Outbox `published` means its dispatch completed; job `completed` means the job handler completed.
- Handlers must make side effects idempotent using stable effect keys (unique partial index + `$setOnInsert` upsert or conditional status transitions as in `session.service.js`) and stable `idempotencyKey`s for external effects. Lease fencing prevents stale concurrent DB overwrites but **cannot** undo an email already handed to a provider: a crash after external send but before `published` is persisted can re-run the handler after lease expiry. Without provider-side idempotency, duplicate external email delivery remains a documented limitation.

### Provider-neutral email adapter

- Contract in `src/infrastructure/email/email-adapter.js`: `send(message, { signal } = {}) -> Promise<{ providerMessageId: string }>`. Messages are strictly validated (`emailMessageSchema`): `{ to, subject, text, html?, replyTo?, idempotencyKey, metadata? }` — arbitrary `headers` fields are rejected to prevent header injection, and `subject` rejects CR/LF.
- `EmailAdapterError` carries `code` and `retryable`. Codes: `EMAIL_INVALID_MESSAGE` (false), `EMAIL_INVALID_RECIPIENT` (false), `EMAIL_PROVIDER_REJECTED` (false), `EMAIL_TRANSIENT_PROVIDER_ERROR` (true), `EMAIL_PROVIDER_UNAVAILABLE` (true), `EMAIL_TIMEOUT` (true), `EMAIL_RATE_LIMITED` (true), `EMAIL_ABORTED` (abort handling).
- `createEmailSendHandler` (`src/background/handlers/email.handler.js`) handles outbox `eventType: "email.send"` with payload `{ to, subject, text, html?, replyTo? }`. Invalid payloads fail non-retryably with `INVALID_PAYLOAD`. It calls `emailAdapter.send` outside any transaction with a deterministic `idempotencyKey` equal to the outbox `deduplicationKey` or the outbox `_id`.
- `createFakeEmailAdapter` (`src/infrastructure/email/fake-email.adapter.js`) performs **zero network I/O**: it records every attempt (`getCalls()`) separately from accepted deliveries (`getAcceptedMessages()`), supports `queueFailure`/`queueSuccess`/`initialFailures` scripting, honors `AbortSignal`, and exposes `getUniqueAcceptedByIdempotencyKey()` / `reset()`.
- Default worker wiring (`createWorkerComposition` / `startWorkerProcess`) uses the fake adapter automatically in `development` and `test`. In **`production`**, default startup **fails fast** with `WorkerConfigurationError` (`WORKER_EMAIL_PROVIDER_NOT_CONFIGURED`), disconnects MongoDB, and never fake-sends email until a real provider adapter is explicitly supplied. Custom handler sets can be wired via `registerHandlers(registry, { emailAdapter, outboxService, jobService })`, which replaces the default `email.send` registration (call `registerDefaultEmailHandler(registry, { emailAdapter })` inside it if you also want `email.send`).

### Worker shutdown, observability, and external-call boundaries

- `SIGINT`/`SIGTERM` (or `controller.shutdown(reason)` / `runner.stop(reason)`) trigger a single-flight shutdown:
  1. Stop claiming immediately (wakes the poll sleep via `AbortSignal`); a claim already in flight during shutdown is immediately released back to `pending` with due time `now`.
  2. Let in-flight handlers finish up to `shutdownTimeoutMs` (10s) and persist their normal completion/retry state.
  3. On drain timeout, abort remaining handler `AbortSignal`s and stop their heartbeats, but **leave DB lease fields intact** so leases expire naturally — an uncooperative external call is never overlapped by releasing its lock early.
  4. Disconnect from MongoDB only after loop/drain settle.
- Terminal failures are observable without public endpoints: `listFailedOutboxEvents({ limit, cursor })` / `countFailedOutboxEvents()` and `listFailedJobs({ limit, cursor })` / `countFailedJobs()` (using the `status` index prefix), plus structured Pino logs (`outbox.terminal_failure`, `job.terminal_failure`, `outbox.retry_scheduled`, `job.retry_scheduled`, `outbox.published`, `job.completed`, `worker.started`, `worker.stopping`, `worker.stopped`). Logs include only allowlisted metadata, sanitized error codes/messages (≤500 chars; redacts MongoDB URIs, passwords/URLs with credentials, Bearer tokens, JWTs, password hashes, emails, and `key=value` secrets), and truncated `providerMessageId` — never `payload`, `leaseToken`, or raw stacks.
- MongoDB transactions are strictly bounded to database work (`runInTransaction` aborts and never falls back to non-transactional writes). External provider calls (`emailAdapter.send`) always run outside transactions, after claims complete and outside any Mongoose session. Future handlers performing DB side effects must use their own short `runInTransaction` before or after (never around) external calls. `runInTransaction` does not auto-retry write conflicts (`112`) — callers must design conditional/idempotent retries when needed.
- Stage 6 persists checkout `Idempotency-Key` and request hashes on the parent checkout; this is separate from outbox `deduplicationKey` and handler idempotency.

## Public marketplace (Stage 5)

The public read APIs are mounted under `/api/v1` and require neither authentication nor CSRF. They use strict query/ID validation, a shared public-read request limit, safe presenter allowlists, and database-backed catalogue data. Prices are integer poisha.

| Method | Path                                     | Purpose                                                                                                  |
| ------ | ---------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `GET`  | `/home`                                  | Three marketing slides plus bounded category, featured-product, special-offer, and active-store sections |
| `GET`  | `/categories`, `/categories/:categoryId` | Active category browse and detail                                                                        |
| `GET`  | `/products`                              | Search/filter/sort/paginate canonical products using eligible active store offers                        |
| `GET`  | `/products/:productId`                   | Canonical product and eligible public offers                                                             |
| `GET`  | `/products/:productId/offers`            | Eligible store offers and price comparison metrics                                                       |
| `GET`  | `/products/:productId/compare`           | Only compatible products in the same comparison group                                                    |
| `GET`  | `/stores`, `/stores/:storeId`            | Paginated active stores and safe public details                                                          |

`GET /home` accepts no query parameters and returns `data: { heroSlides, categories, featuredProducts, specialOffers, stores }`. Empty sections are arrays. The categories, products, and stores use the same public presenters and eligibility rules as their corresponding list endpoints. See `API_SPEC.md` §7 for full response fields, filtering semantics, comparison eligibility, pagination, and rate-limit details.

The development fixture and full seeded public browse journey are documented in [Development marketplace seed](#development-marketplace-seed).

## Customer cart and checkout (Stage 6)

Authenticated customer routes are mounted under `/api/v1`; cart, checkout, and order responses are `Cache-Control: no-store`. The backend reloads the customer's cart, canonical products, active store offers/stores, current integer-poisha prices, and available stock on every quote and create request. Client totals are never accepted as authoritative.

| Method   | Path                                         | Purpose                                                                                                                         |
| -------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/cart`                                      | Read the authenticated customer's current cart with live prices and availability                                                |
| `POST`   | `/cart/items`                                | Add a current active store offer and quantity                                                                                   |
| `PATCH`  | `/cart/items/:storeProductId`                | Change an item's quantity                                                                                                       |
| `DELETE` | `/cart/items/:storeProductId`, `/cart/items` | Remove an item or clear the cart                                                                                                |
| `POST`   | `/checkouts/quote`                           | Revalidate and group the cart by store without reserving inventory                                                              |
| `POST`   | `/checkouts`                                 | Atomically reserve inventory and create one parent checkout plus one child order per store; requires `Idempotency-Key` and CSRF |
| `GET`    | `/checkouts`, `/checkouts/:checkoutId`       | List or read only the authenticated customer's checkouts                                                                        |
| `GET`    | `/orders`, `/orders/:orderId`                | List or read only the authenticated customer's child orders                                                                     |
| `POST`   | `/orders/:orderId/cancel`                    | Cancel one pending, unpaid child order and release only its active reservations                                                 |

Checkout numbers contain a generated public reference. Idempotency and canonical request hashes are stored on `checkouts` using a unique `{ userId, idempotencyKeyHash }` index; raw idempotency keys are not persisted. MongoDB transaction work includes stock reservation, checkout/orders, cart clearing, reservation records, expiry job, and outbox events. Reservation expiry runs through `inventory.reservation.expire` in the existing worker. Payment remains pending; Stage 6 never contacts a gateway or records a successful payment.

For this Stage 6 implementation, delivery is explicitly free (`deliveryFee: 0`) and coupon application is deferred: any supplied coupon code is rejected with `COUPON_NOT_APPLICABLE`; coupon capacity is not reserved or consumed. Reservation lifetime defaults to 15 minutes and is configurable through the checkout service factory. A pending order may be customer-cancelled; a paid checkout is never released by the expiry handler.

## Endpoints

Base path: `http://localhost:4000/api/v1`

| Method | Path               | Purpose                                                                                        |
| ------ | ------------------ | ---------------------------------------------------------------------------------------------- |
| `GET`  | `/health`          | Liveness check; returns `200` while the process is running, regardless of MongoDB availability |
| `GET`  | `/home`            | Public homepage sections                                                                       |
| `GET`  | `/categories`      | Public active categories                                                                       |
| `GET`  | `/products`        | Public product catalogue                                                                       |
| `GET`  | `/stores`          | Public active stores                                                                           |
| `GET`  | `/cart`            | Authenticated customer's current cart                                                          |
| `POST` | `/checkouts/quote` | Authenticated checkout quote                                                                   |
| `POST` | `/checkouts`       | Idempotent inventory reservation and parent/child order creation                               |
| `GET`  | `/checkouts`       | Authenticated customer's checkout history                                                      |
| `GET`  | `/orders`          | Authenticated customer's child orders                                                          |
| `GET`  | `/ready`           | Readiness check; returns `200` only when the app is initialized and MongoDB is connected       |
| `POST` | `/auth/register`   | Register a customer account and auto-login                                                     |
| `POST` | `/auth/login`      | Email/password login                                                                           |
| `POST` | `/auth/refresh`    | Rotate the refresh token and issue a new access session                                        |
| `POST` | `/auth/logout`     | Revoke the current session family                                                              |
| `POST` | `/auth/logout-all` | Revoke all active sessions for the authenticated user                                          |
| `GET`  | `/auth/me`         | Return the current safe user and fresh CSRF tokens                                             |

See [Authentication HTTP endpoints](#authentication-http-endpoints) for request bodies, CSRF requirements, cookies, errors, and rate limits.

When connected, `GET /api/v1/ready` returns:

```json
{
  "success": true,
  "data": {
    "status": "ready",
    "database": "connected"
  }
}
```

When MongoDB is disconnected or unavailable, `GET /api/v1/ready` returns HTTP `503` with the standard error envelope:

```json
{
  "success": false,
  "error": {
    "code": "SERVICE_UNAVAILABLE",
    "message": "Service is not ready.",
    "requestId": "req_..."
  }
}
```

The unready response does not expose connection strings, database names, driver errors, stack traces, or credentials. `/health` continues to return `200` while MongoDB is unavailable.

Success response:

```json
{ "success": true, "data": { "status": "ok" } }
```

Other error response example:

```json
{
  "success": false,
  "error": {
    "code": "RESOURCE_NOT_FOUND",
    "message": "The requested resource was not found.",
    "requestId": "req_..."
  }
}
```

## Testing

```bash
npm test
```

- Tests use Vitest, Supertest, and `mongodb-memory-server`.
- The database integration tests start an isolated in-memory MongoDB replica set using the pinned MongoDB `7.0.14` binary. No real Atlas credentials or external database are required.
- The first run may download the MongoDB binary for `mongodb-memory-server`; it is cached for later runs. If the download cannot complete, database integration tests cannot run and the failure must be reported rather than hidden.
- Integration tests use an isolated test database, run sequentially, and clean up the database, connection, and replica set after tests.
- Tests never open the production HTTP listener; Supertest exercises the separately importable Express app.
- Authentication tests cover JWT signing/verification and key rotation, refresh-token generation and hashing, session lifecycle and reuse detection, CSRF purpose separation and expiry, cookie helpers, and authentication/role middleware.
- Stage 3.4 route integration tests exercise registration, login failures and dummy Argon2id verification, refresh rotation and reuse, logout and logout-all, `/me`, validation, CSRF, rate limits, proxy/IPv6 keying, privacy-safe logging, and partial failure handling against the real in-memory replica set.
- Real concurrency tests against `MongoMemoryReplSet` cover refresh versus family logout, refresh versus logout-all, and both commit orders, confirming transactional revocation with no non-transactional fallback.
- Stage 6 integration tests verify multi-store totals and snapshots, strict cart/checkout contracts, owner isolation, key replay/mismatch, stock contention/rollback, child cancellation, and reservation expiry through the durable worker against `MongoMemoryReplSet`.
- Run `npm run check` to execute ESLint, Prettier's formatting check, and all tests together.

## Database architecture notes

- Express application setup lives in `src/app.js`; database connectivity is isolated in `src/config/database.js`.
- The app module does not connect to MongoDB or listen on a port when imported.
- Startup order is: load and validate environment, initialize the app, connect to MongoDB, then start listening.
- Connection state is read via `getDatabaseState()` so readiness reflects the real Mongoose connection rather than a faked database check.
- Mongoose models cover users, authentication sessions, OAuth accounts, audit logs, categories, canonical products, stores, store-specific offers, carts, checkouts, orders, inventory reservations, outbox events (`OutboxEvent` / `outboxEvents`), and job records (`JobRecord` / `jobRecords`). Authentication, cart, checkout, category, product, store, home, and upload routes live under `src/modules/`; background processing primitives and handlers live under `src/background/`, with the standalone worker entry at `src/worker.js`. Gateway payments, seller onboarding, Store Manager operations, and later engagement/Admin workflows are not included yet.

## Current scope

- Helmet security headers
- Strict allow-list CORS
- Bounded JSON request bodies
- Cookie parsing and centralized authentication cookie helpers
- Pino and Pino HTTP request logging
- Centralized 404 and error handling
- Validated MongoDB configuration and Mongoose connection lifecycle
- MongoDB-backed readiness checks with liveness unaffected by database availability
- Reusable MongoDB transaction helper
- Graceful HTTP and database shutdown on `SIGINT` and `SIGTERM`
- Validated authentication environment configuration and explicit trust-proxy wiring
- User, auth session, OAuth account, and audit log Mongoose models
- HS256 access-token signing/verification, refresh-token hashing and rotation, transactional session-family revocation, ordinary and refresh-purpose CSRF tokens, and authentication/role middleware
- Stage 3.4 email/password authentication HTTP endpoints: customer registration with auto-login, login, refresh rotation, logout, logout-all, and current-user lookup
- Per-endpoint in-memory authentication rate limiting with trusted-proxy and IPv6-safe client keying
- Privacy-safe authentication audit logs and no-store responses for all authentication routes
- Stage 5 category, canonical-product, store, and store-offer models with indexes and database-driven public catalogue read APIs
- Public product filtering, pagination, price comparisons, compatible-product comparison groups, and active-store allowlisted presenters
- Public `GET /api/v1/home` contract with bounded sections; the end-to-end seed journey checks that its catalogue sections match their list endpoints
- Audited Admin category/product management and constrained Cloudinary asset verification/signing interfaces
- Idempotent, production-guarded development marketplace seed (`npm run seed:dev`)
- Stage 6 cart APIs, current-price checkout quotes, multi-store parent/child orders, request-hash idempotency, and transaction-scoped inventory reservation/cancellation
- Durable 15-minute reservation-expiry jobs, same-transaction outbox events, and a worker expiry handler that will not release a paid checkout
- Explicit Stage 6 decisions: free delivery, no coupon application/reservation, pending unpaid checkout; payment execution remains Phase 7
- `OutboxEvent` and `JobRecord` models on the approved `outboxEvents` and `jobRecords` collections with lease, retry, and sparse unique `deduplicationKey` indexes
- Transactional `outbox.service.js` (same-transaction enqueue enforced by default) and durable `job.service.js` (transactional or standalone scheduling)
- Standalone worker process (`src/worker.js`, `npm run worker`) with atomic claims, leases/fencing, heartbeats, bounded exponential backoff with equal jitter, crash recovery reaper, handler registry, graceful shutdown, and sanitized structured logs
- Provider-neutral email adapter interface and deterministic in-memory fake email adapter (`email.send` handler in dev/test; production startup fails fast without a real adapter)
- **Not implemented yet:** real email provider integration, public outbox/job HTTP endpoints, wiring Stage 3 auth or later business workflows to emit outbox events, Google sign-in, email verification, password recovery/reset, admin provisioning, distributed rate-limit storage, wishlist, coupon application/reservation, SSLCommerz/COD processing, seller onboarding, Store Manager operations, and later engagement/AI/Admin workflows
