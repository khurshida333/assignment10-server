// server/src/middleware/authenticate.js
import { loadEnv } from "../config/env.js";
import { createAccessTokenService } from "../services/access-token.service.js";
import { createSessionService } from "../services/session.service.js";
import { AuthenticationError } from "../shared/auth-errors.js";
import { ACCESS_COOKIE_NAME, readCookie } from "../shared/cookies.js";

export function createAuthenticateMiddleware({
  config = loadEnv(),
  accessTokenService,
  sessionService,
  now,
} = {}) {
  const tokens =
    accessTokenService ?? createAccessTokenService({ config, now });
  const sessions = sessionService ?? createSessionService({ config, now });

  return async function authenticate(req, _res, next) {
    let context;

    try {
      const accessToken = readCookie(req, ACCESS_COOKIE_NAME);

      if (!accessToken) {
        next(new AuthenticationError());
        return;
      }

      const verified = await tokens.verifyAccessToken(accessToken);
      context = await sessions.authenticateSession({
        userId: verified.userId,
        tokenFamilyId: verified.tokenFamilyId,
      });
    } catch {
      next(new AuthenticationError());
      return;
    }

    req.auth = {
      user: context.user,
      session: context.session,
    };
    req.user = context.user;

    next();
  };
}

let defaultAuthenticate;

export function authenticate(req, res, next) {
  if (!defaultAuthenticate) {
    defaultAuthenticate = createAuthenticateMiddleware();
  }

  return defaultAuthenticate(req, res, next);
}

export default authenticate;
