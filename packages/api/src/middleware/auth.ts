import {
  hasExternalMcpMediaProof,
  resolveExternalMcpMediaRequest,
  type ExternalMcpMediaOperation,
} from '../services/externalMcpMediaRequester.service';
import type { RequesterAccounts } from './firstPartyRequester';
import type { NamedRouteParams } from '../types/routeParams';
import { ForbiddenError } from '../utils/error';
import { resolveServiceRequester } from '../services/serviceRequester.service';
import type { ServiceRequesterBinding } from '../services/foregroundCapabilityRequester.service';
import { resolveLiveServiceTokenAuthority } from '../services/liveServiceTokenAuthority.service';
import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { logger } from '../utils/logger';
import sessionService from '../services/session.service';
import type { AccountDocument } from '../services/user.service';
import type { AccessTokenIdentity } from '../utils/sessionUtils';
import { verifyServiceToken, type ServiceTokenPayload } from './serviceToken';
import { decodeToken, type TokenDecoded } from './authUtils';
import { requestPathOf, resolveApplicationTokenAccess } from './applicationTokenRoutes';
import { sendIfDatabaseReadOnly } from '../utils/databaseReadOnly';

/**
 * Interface for requests with full user object.
 *
 * ## `req.user._id` is KEPT, and it is the account id
 *
 * `_id` here is a REAL property carrying the account id string — the value
 * `userService.readAccountDocument` writes as `_id: row.id`. It is not a getter
 * and not an alias computed at the middleware; nothing about the row's shape is
 * misrepresented.
 *
 * It is kept rather than every call site moving to `id` because on the account
 * document those two mean DIFFERENT THINGS. `AccountDocument.id` reproduces the
 * old model's `id` virtual, `publicKey ?? _id` — so for every account holding a
 * Commons identity key, the document's `id` is the PUBLIC KEY while `_id` is
 * the account id. `_id` is the field that means "the account id" unconditionally,
 * on `req.user` and on every `readAccountDocument` response alike; `id` only
 * means it here because the handler below pins it. Migrating the `_id` readers
 * onto `id` would make every ownership check depend on that pinning continuing
 * to exist, which is strictly more fragile than reading the field that is
 * already unambiguous.
 *
 * `_id` is also not baggage on this value. `users.id` holds a legacy 24-char
 * hex id verbatim for older accounts, and carrying `_id` beside `id` on this
 * document is the documented contract
 * (`@oxy.so/contracts` `resolveUserId` = `user.id ?? user._id`).
 *
 * ## The cast is gone, which is the other half of the change
 *
 * This used to be `IUser & Document`, populated through
 * `const fullUser = user as IUser & Document`. The cast meant `tsc` checked
 * NONE of the reads that flow from here — a wrong shape would have surfaced as
 * "not authenticated", API-wide, with a clean compile. The type is now exactly
 * what `sessionService.validateSession` returns and there is no cast, so every
 * `req.user.<field>` read is checked against the real document.
 */
/**
 * `P` is the request's params: a route's named segments by default. A callback
 * that a library invokes with a plain `Request` (an `express-rate-limit`
 * `keyGenerator`) declares `AuthRequest<Request['params']>`.
 */
export interface AuthRequest<P = NamedRouteParams> extends Request<P> {
  user?: AccountDocument;
  /**
   * The VERIFIED session this request authenticated with.
   *
   * Exposed because the follow graph has to know which application is acting,
   * and the authorization record that answers that is keyed on the session id.
   * Taking it from the token again downstream would mean parsing a credential
   * twice and trusting the second read; taking it from a header or a body field
   * would mean trusting the caller. This is the value the middleware already
   * checked.
   */
  sessionId?: string;
  /**
   * What the bearer resolved to once its claims were checked against the
   * session row (issue #937, Phase 6): subject and actor kept apart, plus the
   * application, device context and scopes the session is bound to.
   *
   * This is the ONE place a route may learn which application is behind a user
   * bearer. The token's own claims are never read again downstream — `req.user`
   * answers "who", this answers "as whom, through what, with which scopes".
   */
  oxyToken?: AccessTokenIdentity;
  /**
   * Set when the bearer is a THIRD-PARTY application's (an application-bound
   * session the registry does not trust), to that application's id: the routes
   * declared for it let it through `authMiddleware`, and the guards behind it
   * (`requireStaff`) still refuse it on their own.
   */
  thirdPartyApplicationId?: string;
}

/**
 * Interface for requests with just user ID
 */
export interface SimpleAuthRequest extends Request<NamedRouteParams> {
  user?: {
    id: string;
  };
}

/**
 * Reject requests that carry a bearer token in the URL query string
 * (`?token=` / `?access_token=`).
 *
 * Tokens in URLs leak into proxy/ALB access logs, browser history, and
 * Referer headers. Session-establishment endpoints (e.g. POST /auth/session)
 * must accept the bearer token ONLY via the Authorization header, so this
 * guard fails loudly with a 400 instead of silently processing the leaked
 * credential.
 */
export const rejectQueryToken = (req: Request, res: Response, next: NextFunction) => {
  if (req.query.token !== undefined || req.query.access_token !== undefined) {
    return res.status(400).json({
      error: 'Token in URL not allowed',
      message:
        'This endpoint accepts the bearer token only via the Authorization header. Remove the token/access_token query parameter.',
    });
  }
  next();
};

/**
 * Authentication middleware that validates JWT tokens and attaches the full user object to the request
 *
 * Optimized for high-scale usage:
 * - Uses session-based tokens only
 * - Uses session service with caching to minimize database queries
 * - Eliminates redundant user fetches by using populated user from validation
 *
 * @param req - Express request object
 * @param res - Express response object
 * @param next - Express next function
 */
/** New product APIs opt into the shared nested error contract without intercepting responses. */
function sendAuthFailure(res: Response, status: number, body: { error: string; message: string }) {
  if (res.locals.apiErrorFormat === 'nested') {
    return res.status(status).json({
      error: {
        code:
          status === 401
            ? 'unauthorized'
            : status === 403
              ? 'forbidden'
              : status === 503
                ? 'service_unavailable'
                : 'internal_error',
        message: body.message,
      },
    });
  }
  return res.status(status).json(body);
}

export const authMiddleware = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith('Bearer ')) {
      return sendAuthFailure(res, 401, {
        error: 'Authentication required',
        message: 'Invalid or missing authorization header',
      });
    }

    const token = authHeader.split(' ')[1];

    if (!process.env.ACCESS_TOKEN_SECRET) {
      logger.error('ACCESS_TOKEN_SECRET not configured');
      return sendAuthFailure(res, 500, {
        error: 'Server configuration error',
        message: 'Server configuration error',
      });
    }

    try {
      // Decode token to check if it's session-based
      const decoded = decodeToken(token);

      if (!decoded) {
        return sendAuthFailure(res, 401, {
          error: 'Invalid token',
          message: 'Token could not be decoded',
        });
      }

      if (process.env.NODE_ENV === 'development') {
        logger.debug('Token decoded', {
          hasSessionId: !!decoded.sessionId,
          sessionId: decoded.sessionId,
          userId: decoded.userId,
          exp: decoded.exp,
        });
      }

      // Only session-based tokens are supported
      if (!decoded.sessionId) {
        return sendAuthFailure(res, 401, {
          error: 'Invalid token',
          message: 'Token must be session-based (include a sessionId claim).',
        });
      }

      // Session-based token - validate session using service layer
      if (process.env.NODE_ENV === 'development') {
        logger.debug('Validating session-based token', { sessionId: decoded.sessionId });
      }

      try {
        // Use session service for optimized validation with caching
        const validationResult = await sessionService.validateSession(token, {
          allowSupervisedPolicyEvaluation: res.locals.supervisedSelfOperation === true,
          throwOnError: res.locals.supervisedSelfOperation === true,
        });

        if (!validationResult) {
          if (process.env.NODE_ENV === 'development') {
            logger.debug('Session validation failed', { sessionId: decoded.sessionId });
          }
          return sendAuthFailure(res, 401, {
            error: 'Invalid session',
            message: 'Session not found or expired',
          });
        }

        const { user } = validationResult;

        if (!user) {
          return sendAuthFailure(res, 401, {
            error: 'Invalid session',
            message: 'User not found',
          });
        }

        // A third-party application's token reaches only the routes declared
        // for it, with the scope each needs (`applicationTokenRoutes.ts`).
        const access = await resolveApplicationTokenAccess(
          validationResult.token,
          req.method,
          requestPathOf(req),
        );
        if (!access.ok) {
          logger.warn('auth.application_token.refused', {
            applicationId: validationResult.token?.applicationId,
            reason: access.reason,
            method: req.method,
            path: requestPathOf(req),
          });
          res.set(
            'WWW-Authenticate',
            access.reason === 'scope_not_granted'
              ? `Bearer error="insufficient_scope", scope="${access.scope}"`
              : 'Bearer error="insufficient_scope"',
          );
          return sendAuthFailure(res, 403, {
            error: 'insufficient_scope',
            message:
              access.reason === 'scope_not_granted'
                ? `This application has not been granted ${access.scope}`
                : 'This endpoint is not available to third-party applications',
          });
        }

        // Use user from validationResult — it is already the full account
        // document, which eliminates a redundant database query on every
        // authenticated request.
        //
        // `id` is pinned to the account id, exactly as before: on THIS object
        // `id` and `_id` have always both been the account id, and 43 call
        // sites read `req.user.id` as one (`profiles.ts`, `users.ts`,
        // `userData.ts`, the notification controller…). The document's own `id`
        // is `publicKey ?? _id`, so leaving it alone would silently hand those
        // sites a PUBLIC KEY for every account holding a Commons identity —
        // a change of value, not of name, at ownership checks.
        //
        // A SHALLOW COPY, not a mutation. `user` is the object held in
        // `userCache` and shared by every concurrent request for this account;
        // the `fullUser.id = …` this replaces wrote through to the cache entry.
        req.user = { ...user, id: user._id };
        (req as AuthRequest).sessionId = decoded.sessionId;
        if (access.thirdPartyApplicationId) {
          req.thirdPartyApplicationId = access.thirdPartyApplicationId;
        }
        req.oxyToken = validationResult.token;

        next();
      } catch (dbError) {
        if (sendIfDatabaseReadOnly(res, dbError)) return;
        logger.error(
          'Database error during session lookup',
          dbError instanceof Error ? dbError : new Error(String(dbError)),
          {
            component: 'auth',
            method: 'authMiddleware',
          },
        );
        return sendAuthFailure(res, res.locals.supervisedSelfOperation === true ? 503 : 500, {
          error: 'Database error',
          message: 'Error validating session',
        });
      }
    } catch (error) {
      // A read-only database is not a bad token: answering 401 here would
      // tell the client its session is gone.
      if (sendIfDatabaseReadOnly(res, error)) return;
      logger.error(
        'Token verification error',
        error instanceof Error ? error : new Error(String(error)),
        {
          component: 'auth',
          method: 'authMiddleware',
        },
      );

      if (error instanceof jwt.TokenExpiredError) {
        return sendAuthFailure(res, 401, {
          error: 'Token expired',
          message: 'Your session has expired. Please log in again.',
        });
      }

      if (error instanceof jwt.JsonWebTokenError) {
        return sendAuthFailure(res, 401, {
          error: 'Invalid token',
          message: 'The provided authentication token is invalid',
        });
      }

      return sendAuthFailure(res, 401, {
        error: 'Authentication error',
        message: 'An error occurred while authenticating your request',
      });
    }
  } catch (error) {
    if (sendIfDatabaseReadOnly(res, error)) return;
    logger.error(
      'Auth middleware error',
      error instanceof Error ? error : new Error(String(error)),
      {
        component: 'auth',
        method: 'authMiddleware',
      },
    );
    return sendAuthFailure(res, 500, {
      error: 'Server error',
      message: 'An error occurred while authenticating your request',
    });
  }
};

/**
 * Request augmented by `serviceAuthMiddleware` with the verified service
 * principal. Routes use verified authority and resource ownership to gate sensitive
 * actions.
 */
export interface ServiceAuthRequest extends Request<NamedRouteParams> {
  serviceApp?: ServiceTokenPayload;
  serviceRequester?: ServiceRequesterBinding;
  serviceExternalMedia?: ExternalMcpMediaOperation;
  /** What `firstPartyRequesterFor` resolved for this request, per area and effect (ADR 0066). */
  serviceDelegations?: Map<string, RequesterAccounts>;
  /** The account `requesterAuthMiddleware` resolved for a service caller. */
  serviceActingFor?: RequesterAccounts;
}

/**
 * Service token authentication middleware
 *
 * Validates workload and external credential service JWTs (type: 'service').
 * User sessions use the separate session middleware. Workload registry identity
 * and requester session/task context are resolved live before reaching a route.
 *
 * Attaches the live service principal to `req.serviceApp`. First-party workloads
 * use identity and requester session/task proof; external credentials keep scopes.
 *
 * @param req - Express request object
 * @param res - Express response object
 * @param next - Express next function
 */
export const serviceAuthMiddleware = async (
  req: ServiceAuthRequest,
  res: Response,
  next: NextFunction,
) => {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    return sendAuthFailure(res, 401, {
      error: 'Authentication required',
      message: 'Invalid or missing authorization header',
    });
  }

  const token = authHeader.split(' ')[1];

  const verification = verifyServiceToken(token);
  if (verification.ok) {
    try {
      const live = await resolveLiveServiceTokenAuthority(verification.payload);
      if (!live) return res.status(401).json({ error: 'invalid_service_identity' });
      const externalMedia = hasExternalMcpMediaProof(req.headers);
      if (externalMedia && verification.payload.authority !== 'first_party')
        throw new ForbiddenError('The registered resource workload is required.');
      if (verification.payload.authority === 'first_party') {
        const principal = live.principal;
        if (externalMedia)
          req.serviceExternalMedia = await resolveExternalMcpMediaRequest(principal, req);
        else
          req.serviceRequester = await resolveServiceRequester(
            principal,
            req.headers,
            ['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? 'read' : 'write',
          );
      }
      req.serviceApp = live.payload;
    } catch (error) {
      if (error instanceof ForbiddenError)
        return sendAuthFailure(res, 403, { error: 'Forbidden', message: error.message });
      return sendAuthFailure(res, 503, {
        error: 'Unavailable',
        message: 'Account authority could not be verified',
      });
    }
    return next();
  }

  if (verification.reason === 'expired') {
    return sendAuthFailure(res, 401, {
      error: 'Token expired',
      message: 'Service token has expired',
    });
  }
  if (verification.reason === 'not_service') {
    return sendAuthFailure(res, 403, {
      error: 'Forbidden',
      message: 'This endpoint requires a service token',
    });
  }
  return sendAuthFailure(res, 401, {
    error: 'Invalid token',
    message: 'The provided service token is invalid',
  });
};

/**
 * Simplified authentication middleware that only validates the token and attaches the user ID
 *
 * Optimized for high-scale usage - lighter weight than full authMiddleware.
 * Uses session-based tokens only.
 * Use this when you only need the user ID, not the full user object.
 *
 * @param req - Express request object
 * @param res - Express response object
 * @param next - Express next function
 */
export const simpleAuthMiddleware = async (
  req: SimpleAuthRequest,
  res: Response,
  next: NextFunction,
) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({
        error: 'Authentication required',
        message: 'Invalid or missing authorization header',
      });
    }

    const token = authHeader.split(' ')[1];
    const accessTokenSecret = process.env.ACCESS_TOKEN_SECRET;
    if (!accessTokenSecret) {
      logger.error('ACCESS_TOKEN_SECRET not configured');
      return res.status(500).json({
        error: 'Server configuration error',
        message: 'Server configuration error',
      });
    }

    try {
      // Decode token to check if it's session-based
      const decoded = jwt.verify(token, accessTokenSecret) as TokenDecoded;

      // Only session-based tokens are supported
      if (!decoded.sessionId) {
        return res.status(401).json({
          error: 'Invalid token',
          message: 'Token must be session-based (include a sessionId claim).',
        });
      }

      // Session-based token - validate session using service layer
      const validationResult = await sessionService.validateSession(token);

      if (!validationResult) {
        return res.status(401).json({
          error: 'Invalid session',
          message: 'Session not found or expired',
        });
      }

      if (
        !(
          await resolveApplicationTokenAccess(
            validationResult.token,
            req.method,
            requestPathOf(req),
          )
        ).ok
      ) {
        return res.status(403).json({
          error: 'insufficient_scope',
          message: 'This endpoint is not available to third-party applications',
        });
      }

      // Set user ID. Both sides are `text` columns now, so the `.toString()`
      // calls that coerced an ObjectId are gone; the fallback to the session's
      // own `user_id` remains, since it is the same id by foreign key.
      const userId = validationResult.user?._id || validationResult.session.userId;
      req.user = { id: userId };
      next();
    } catch (error) {
      // A read-only database is not a bad token: answering 401 here would
      // tell the client its session is gone.
      if (sendIfDatabaseReadOnly(res, error)) return;
      logger.error(
        'Token verification error',
        error instanceof Error ? error : new Error(String(error)),
        {
          component: 'auth',
          method: 'simpleAuthMiddleware',
        },
      );

      if (error instanceof jwt.TokenExpiredError) {
        return res.status(401).json({
          error: 'Token expired',
          message: 'Your session has expired. Please log in again.',
        });
      }

      if (error instanceof jwt.JsonWebTokenError) {
        return res.status(401).json({
          error: 'Invalid token',
          message: 'The provided authentication token is invalid',
        });
      }

      return res.status(401).json({
        error: 'Authentication error',
        message: 'An error occurred while authenticating your request',
      });
    }
  } catch (error) {
    if (sendIfDatabaseReadOnly(res, error)) return;
    logger.error(
      'Unexpected auth error',
      error instanceof Error ? error : new Error(String(error)),
      {
        component: 'auth',
        method: 'simpleAuthMiddleware',
      },
    );
    return res.status(500).json({
      error: 'Server error',
      message: 'An error occurred while authenticating your request',
    });
  }
};
