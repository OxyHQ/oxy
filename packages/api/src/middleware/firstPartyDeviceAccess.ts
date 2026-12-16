/**
 * Refuse a bearer that belongs to a THIRD-PARTY application (issue #937,
 * Phase 6).
 *
 * Everything behind this guard operates on the shared Oxy device: reading who is
 * signed in on it, activating the globally active context, adding or removing an
 * account, minting a long-lived background credential. Those are the device's own controls, and a third-party OAuth client
 * must not hold any of them — a leaked third-party token must not let an
 * attacker change what every other Oxy app on that device is signed in as, nor
 * enumerate the people on it.
 *
 * The decision is the REGISTRY's, re-read per request rather than frozen into
 * the token: flipping an application out of official status must lock it out
 * immediately, and an application row that has gone away must fail closed rather
 * than read as "unbound, therefore first-party". `application_id` is NULL for
 * every shared device session, so the ordinary path does no query at all.
 *
 * An application token a platform minted (ADR 0058, `req.oxyToken.host`) is
 * refused too, with `app_token_device_access_denied`: it is a five-minute view
 * of the shared session for ONE application, and the device's controls are the
 * platform's.
 */

import type { Response } from 'express';
import { APP_TOKEN_DEVICE_ACCESS_DENIED } from '@oxy.so/contracts';
import { eq } from '@oxy.so/db/drizzle';
import { getDb } from '../config/postgres';
import { applications } from '../db/schema/applications';
import type { AuthRequest } from './auth';
import { isTrustedApplication } from '@oxy.so/contracts';
import { asyncHandler } from '../utils/asyncHandler';
import { logger } from '../utils/logger';

/**
 * Refuse an APPLICATION token (ADR 0058, `req.oxyToken.host`) with
 * `403 app_token_device_access_denied`, and let every other bearer through.
 *
 * For the routes outside `/session/device/*` that end, list, rename or create
 * sessions or devices: signing out (one session, everywhere, a device),
 * listing a person's sessions and devices, approving a sign-in elsewhere
 * (`/auth/session/authorize-code`, OAuth authorization), switching into
 * a managed account. An application token is a five-minute view of the
 * platform's session for one application; the session, the devices and the
 * person's other sessions are the platform's (ADR 0058 decision 1). Mount it
 * after `authMiddleware`.
 */
export function refuseApplicationToken(req: AuthRequest, res: Response, next: () => void): void {
  if (req.oxyToken?.host) {
    logger.warn('session.lane.app_token_refused', {
      platform: req.oxyToken.host.platform,
      applicationId: req.oxyToken.host.applicationId,
      path: req.path,
    });
    res.status(403).json({ error: APP_TOKEN_DEVICE_ACCESS_DENIED });
    return;
  }
  next();
}

/**
 * Refuse every bearer that is not the person's shared Oxy session: an
 * application token (ADR 0058, `req.oxyToken.host`) with
 * `403 app_token_device_access_denied`, and a session bound to one application
 * (`req.oxyToken.applicationId`, a third-party OAuth isolated session) with
 * `403 third_party_session_access_denied`.
 *
 * For the routes that APPROVE something on the person's behalf (an MCP
 * authorization, adding the account to an MCP connection): the approval is the
 * person's, made in Oxy's own UI on the shared session, and a third-party token
 * holding it could grant itself (or anyone) access with no consent screen. Own
 * and trusted Oxy apps exchange onto the shared session, whose `applicationId`
 * is NULL, so they pass. `refuseApplicationToken` stays the looser guard for the
 * routes an app-bound session may still use on itself (ADR 0029: signing out
 * only itself, listing only its own session). Mount it after `authMiddleware`.
 */
export function requireSharedSession(req: AuthRequest, res: Response, next: () => void): void {
  if (req.oxyToken?.host) {
    refuseApplicationToken(req, res, next);
    return;
  }
  const applicationId = req.oxyToken?.applicationId;
  if (applicationId) {
    logger.warn('session.lane.app_session_refused', { applicationId, path: req.path });
    res.status(403).json({ error: 'third_party_session_access_denied' });
    return;
  }
  next();
}

/**
 * `requireFirstPartyDeviceAccess` for the account's OWN security writes
 * (`/users/me` reauth, password, authenticator, email, sign-in methods), with
 * one exception (ADR 0058): an application token naming the platform's own
 * application (`host.self`, OxyOS's Settings) may make them, as a Mac's System
 * Settings changes the Apple Account's password. The platform's Settings is the
 * account UI on a host. Every other application token is refused, and the
 * reauth freshness rule of each write applies unchanged.
 */
export function requireAccountSecurityAccess(
  req: AuthRequest,
  res: Response,
  next: () => void,
): void {
  if (req.oxyToken?.host?.self) {
    next();
    return;
  }
  requireFirstPartyDeviceAccess(req, res, next);
}

export const requireFirstPartyDeviceAccess = asyncHandler(
  async (req: AuthRequest, res: Response, next: () => void) => {
    // An APPLICATION token (ADR 0058) names one application on the shared
    // session; the device and the account's controls are the platform's. No
    // directory, switch, sign-out, add, state or background credential for it,
    // and none of the account-level writes this guard also protects (sign-in
    // methods, linking, keys, deletion), whatever its application.
    if (req.oxyToken?.host) {
      refuseApplicationToken(req, res, next);
      return;
    }
    const applicationId = req.oxyToken?.applicationId;
    if (!applicationId) {
      next();
      return;
    }

    const [app] = await getDb()
      .select({
        status: applications.status,
        type: applications.type,
        isOfficial: applications.isOfficial,
        isInternal: applications.isInternal,
      })
      .from(applications)
      .where(eq(applications.id, applicationId))
      .limit(1);

    if (!app || app.status !== 'active' || !isTrustedApplication(app)) {
      logger.warn('device.lane.third_party_refused', {
        applicationId,
        path: req.path,
      });
      res.status(403).json({ error: 'third_party_device_access_denied' });
      return;
    }

    next();
  },
);
