/**
 * The profile an application is shown (OxyHQ/oxy#2602, ADR 0073): every route that answers public user DTOs
 * answers a verified calling application with ITS OWN override laid over each of them, through this one function,
 * so a profile by handle, by id, in a batch by ids, in a search, a follow list or a recommendation can never
 * disagree for the same application and account (Mention's profile header showed its own avatar while its posts,
 * hydrated by `POST /users/by-ids`, showed the Oxy default).
 *
 * An anonymous or unverified caller, an application with no profile surface and an account with no override are
 * answered exactly as before. No other application's value or hint is ever shown (privacy rule 2): the application
 * is the verified credential's, never a request value.
 */

import type { Response } from 'express';
import type { OptionalUserOrServiceRequest } from '../middleware/optionalAuth';
import { loadAppProfileOverlays } from '../services/profileResolution.service';
import {
  type AppliedProfileOverrides,
  type OverlayTarget,
  overlayAppProfile,
} from './appProfileOverlay';

/**
 * The application a VERIFIED credential on this request stands for: a live service
 * principal (`serviceApp`, checked against the registry by the optional auth) or a user
 * bearer bound to an application (`oxyToken.applicationId`, from the session row).
 * Never a path, query, body or header value; `undefined` for an anonymous or unverified
 * caller, who is shown the Oxy default.
 */
export function verifiedCallerApplicationId(req: OptionalUserOrServiceRequest): string | undefined {
  if (req.serviceApp) return req.serviceApp.appId;
  return req.user && req.oxyToken?.applicationId ? req.oxyToken.applicationId : undefined;
}

/** A public user DTO: its account id and the fields an override can replace. */
type ShownUser = OverlayTarget & { id?: string | null };

/**
 * The overrides the request's verified application shows for `userIds`, or none to apply. The answer then
 * differs by caller, so it marks the response `Vary: Authorization` (no shared cache may serve one caller's
 * answer to another).
 */
export async function callerAppProfileOverlays(
  req: OptionalUserOrServiceRequest,
  res: Response,
  userIds: readonly string[],
): Promise<Map<string, AppliedProfileOverrides>> {
  res.vary('Authorization');
  const applicationId = verifiedCallerApplicationId(req);
  if (!applicationId) return new Map();
  return loadAppProfileOverlays(userIds, applicationId);
}

/** `user` with `overlays`' values for its account laid over it (the same object when none apply). */
export function shownWith<T extends ShownUser>(
  user: T,
  overlays: Map<string, AppliedProfileOverrides>,
): T {
  const applied = user.id ? overlays.get(user.id) : undefined;
  return applied ? overlayAppProfile(user, applied) : user;
}

/** `users` as the request's verified application shows them: one read for all of them. */
export async function showAsCallerApplication<T extends ShownUser>(
  req: OptionalUserOrServiceRequest,
  res: Response,
  users: readonly T[],
): Promise<T[]> {
  const ids = users
    .map((user) => user.id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
  const overlays = await callerAppProfileOverlays(req, res, ids);
  return users.map((user) => shownWith(user, overlays));
}
