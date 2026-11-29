/**
 * The browser bridge — how an official Oxy web app joins the browser's ONE
 * DeviceSession (ADR 0029 D2).
 *
 * Different domains share no storage, so the browser's Oxy session lives on
 * auth.oxy.so. The first time a person presses sign-in in an app that holds no
 * device credential, the app opens `auth.oxy.so/bridge` from that press:
 *
 *   1. the bridge loads auth.oxy.so's own holder credential — or registers a new,
 *      empty device when it has none ({@link DeviceJoinService.registerDevice});
 *   2. proves it and asks for a one-use code bound to the app, its exact
 *      registered redirect URI and the app's PKCE challenge
 *      ({@link DeviceJoinService.issueJoinCode});
 *   3. posts the code to the app's window (only to that redirect URI's origin)
 *      and closes;
 *   4. the app redeems it with its PKCE verifier and receives its OWN holder
 *      credential for the same device ({@link DeviceJoinService.redeemJoinCode}).
 *
 * Only OFFICIAL applications (`isTrustedApplication`) may join: a third party is
 * never given a credential for the browser's shared device, and keeps the
 * isolated per-(user, client) device `/oauth/token` gives it.
 *
 * {@link resolveProvenDeviceId} is the other half: a sign-in that carries a
 * device proof puts its new session on that device, so every holder sees the
 * account at once.
 */

import * as crypto from 'crypto';
import { and, eq, gt, isNotNull, isNull } from 'drizzle-orm';
import type { DeviceProof } from '@oxy.so/contracts';
import { getDb, type DatabaseOrTransaction } from '../config/postgres';
import { applicationCredentials } from '../db/schema/applicationCredentials';
import { applications } from '../db/schema/applications';
import { deviceJoinCodes } from '../db/schema/deviceJoinCodes';
import { deviceCredentials } from '../db/schema/deviceCredentials';
import { deviceSessions } from '../db/schema/deviceSessions';
import { isCredentialUsable } from '../utils/credentialUsability';
import { logger } from '../utils/logger';
import { isAllowedRedirectUri } from '../utils/oauthRedirect';
import { normaliseOrigin } from '../utils/origin';
import { isTrustedApplication } from '../utils/trustedApplication';
import deviceSessionService from './deviceSession.service';
import {
  base64UrlEncode,
  canonicalizeOAuthRedirectUri,
  sha256Hex,
  timingSafeStringEqual,
} from './oauthCode.service';

/** A join code lives about a minute; the bridge window closes in well under a second. */
export const DEVICE_JOIN_CODE_TTL_MS = 60 * 1000;
const DEVICE_JOIN_CODE_BYTES = 32;

export type IssueJoinCodeOutcome =
  | { ok: true; code: string; expiresIn: number }
  | { ok: false; reason: 'invalid_device_secret' | 'invalid_client' | 'invalid_redirect_uri' };

export type IssueTransferCodeOutcome =
  | { ok: true; code: string; expiresIn: number }
  | { ok: false; reason: 'invalid_device_secret' | 'origin_not_allowed' | 'invalid_redirect_uri' };

export type RedeemJoinCodeOutcome =
  | { ok: true; deviceId: string; deviceSecret: string }
  | { ok: false; reason: 'invalid_grant' | 'invalid_client' };

/** The official application a `clientId` names, or null. */
async function resolveOfficialApplication(
  clientId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<{ id: string; redirectUris: string[] } | null> {
  const [row] = await db
    .select({
      id: applications.id,
      type: applications.type,
      isOfficial: applications.isOfficial,
      isInternal: applications.isInternal,
      redirectUris: applications.redirectUris,
      status: applicationCredentials.status,
      expiresAt: applicationCredentials.expiresAt,
    })
    .from(applicationCredentials)
    .innerJoin(applications, eq(applications.id, applicationCredentials.applicationId))
    .where(and(eq(applicationCredentials.publicKey, clientId), eq(applications.status, 'active')))
    .limit(1);
  if (!row || !isCredentialUsable(row) || !isTrustedApplication(row)) return null;
  return { id: row.id, redirectUris: row.redirectUris ?? [] };
}

/** The web origins an application's redirect URIs name (http and https only). */
function registeredOrigins(redirectUris: string[]): Set<string> {
  const origins = new Set<string>();
  for (const uri of redirectUris) {
    try {
      const url = new URL(uri);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;
      const origin = normaliseOrigin(url.origin);
      if (origin) origins.add(origin);
    } catch {
      // Not a URL: it names no origin.
    }
  }
  return origins;
}

function pkceS256(verifier: string): string {
  return base64UrlEncode(crypto.createHash('sha256').update(verifier).digest());
}

export class DeviceJoinService {
  /** A new, empty browser device with auth.oxy.so's holder credential. */
  registerDevice(): Promise<{ deviceId: string; deviceSecret: string }> {
    return deviceSessionService.registerDevice();
  }

  /**
   * Prove auth.oxy.so's device and mint a one-use join code for an official
   * application. The raw code is returned exactly once; only its hash is stored.
   */
  async issueJoinCode(input: {
    deviceId: string;
    deviceSecret: string;
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
  }): Promise<IssueJoinCodeOutcome> {
    const state = await deviceSessionService.getStateBySecret(input.deviceId, input.deviceSecret);
    if (!state) return { ok: false, reason: 'invalid_device_secret' };

    const app = await resolveOfficialApplication(input.clientId);
    if (!app) return { ok: false, reason: 'invalid_client' };
    if (!isAllowedRedirectUri(app, input.redirectUri))
      return { ok: false, reason: 'invalid_redirect_uri' };

    const code = await this.mintCode(input, app.id);
    if (!code) return { ok: false, reason: 'invalid_device_secret' };
    return { ok: true, code, expiresIn: Math.round(DEVICE_JOIN_CODE_TTL_MS / 1000) };
  }

  /**
   * The same-application ORIGIN TRANSFER: an official app's page on one of its
   * registered origins (mention.earth) hands its device to another registered
   * origin of the SAME application (mention.org), whose storage it cannot reach.
   *
   * The code is a bridge code in every way — one use, ~60 s, PKCE S256, bound to
   * the target's exact registered redirect URI and redeemed by `POST /join` from
   * that URI's origin only, for a credential on the SAME device — and adds one
   * rule: the requesting page's `Origin` (browser-set) must itself be one of
   * that application's registered redirect origins, and differ from the
   * target's. No other application, and no non-browser caller, can ask.
   *
   * It grants nothing the proven secret does not already: whoever holds the
   * secret can mint for the device. What it adds is a way to give the browser's
   * other origin of the same app ITS OWN credential without the secret ever
   * travelling, in a URL or otherwise.
   */
  async issueTransferCode(input: {
    deviceId: string;
    deviceSecret: string;
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    requesterOrigin: string;
  }): Promise<IssueTransferCodeOutcome> {
    // Application and origins first, before the secret is looked at, and one
    // answer for every way they fail: an unofficial, unknown or retired
    // application, or a page that is not one of its origins.
    const app = await resolveOfficialApplication(input.clientId);
    const requester = normaliseOrigin(input.requesterOrigin);
    if (!app || !requester || !registeredOrigins(app.redirectUris).has(requester))
      return { ok: false, reason: 'origin_not_allowed' };
    if (!isAllowedRedirectUri(app, input.redirectUri))
      return { ok: false, reason: 'invalid_redirect_uri' };
    const target = normaliseOrigin(input.redirectUri);
    if (!target || target === requester) return { ok: false, reason: 'invalid_redirect_uri' };

    const state = await deviceSessionService.getStateBySecret(input.deviceId, input.deviceSecret);
    if (!state) return { ok: false, reason: 'invalid_device_secret' };
    const code = await this.mintCode(input, app.id);
    if (!code) return { ok: false, reason: 'invalid_device_secret' };
    return { ok: true, code, expiresIn: Math.round(DEVICE_JOIN_CODE_TTL_MS / 1000) };
  }

  /**
   * Store one code for the proven holder, under the device lock signout takes.
   * Returns the raw code (only its hash is stored), or null when the holder is
   * not a live credential of the device.
   */
  private async mintCode(
    input: { deviceId: string; deviceSecret: string; redirectUri: string; codeChallenge: string },
    applicationId: string,
  ): Promise<string | null> {
    const code = base64UrlEncode(crypto.randomBytes(DEVICE_JOIN_CODE_BYTES));
    const issued = await getDb().transaction(async (tx) => {
      // Signout holds the same device lock before revoking holders and codes.
      const [device] = await tx
        .select({ id: deviceSessions.id })
        .from(deviceSessions)
        .where(eq(deviceSessions.deviceId, input.deviceId))
        .for('update');
      if (!device) return false;
      const [credential] = await tx
        .select({ id: deviceCredentials.id })
        .from(deviceCredentials)
        .where(
          and(
            eq(deviceCredentials.deviceSessionId, device.id),
            eq(deviceCredentials.secretHash, sha256Hex(input.deviceSecret)),
            // A pending platform credential (R8) proves nothing.
            isNull(deviceCredentials.pendingUntil),
          ),
        )
        .limit(1);
      if (!credential) return false;
      await tx.insert(deviceJoinCodes).values({
        codeHash: sha256Hex(code),
        deviceSessionId: device.id,
        issuerCredentialId: credential.id,
        applicationId,
        redirectUri: canonicalizeOAuthRedirectUri(input.redirectUri),
        codeChallenge: input.codeChallenge,
        expiresAt: new Date(Date.now() + DEVICE_JOIN_CODE_TTL_MS),
      });
      return true;
    });
    return issued ? code : null;
  }

  /**
   * Redeem a join code: unused, unexpired, issued to this application for this
   * exact redirect URI, and the verifier matches its challenge. The code is
   * spent by ONE conditional update, so two concurrent redemptions cannot both
   * succeed — and it is spent even when the checks after the lookup fail, so a
   * guessed verifier gets exactly one try. Returns a NEW holder credential.
   */
  async redeemJoinCode(input: {
    code: string;
    codeVerifier: string;
    clientId: string;
    redirectUri: string;
  }): Promise<RedeemJoinCodeOutcome> {
    const db = getDb();
    // This first read takes no row lock and rejects known spent/expired codes
    // without locking the device. Legacy or old-server codes without an issuer
    // cannot prove a live holder. The claim repeats every condition after the
    // device lock: this preliminary result can change while the lock is awaited.
    const [candidate] = await db
      .select({ id: deviceJoinCodes.id, deviceSessionId: deviceJoinCodes.deviceSessionId })
      .from(deviceJoinCodes)
      .where(
        and(
          eq(deviceJoinCodes.codeHash, sha256Hex(input.code)),
          isNotNull(deviceJoinCodes.issuerCredentialId),
          isNull(deviceJoinCodes.usedAt),
          gt(deviceJoinCodes.expiresAt, new Date()),
        ),
      )
      .limit(1);
    if (!candidate) return { ok: false, reason: 'invalid_grant' };
    return db.transaction(async (tx): Promise<RedeemJoinCodeOutcome> => {
      // Signout takes the same device -> code lock order.
      const [device] = await tx
        .select({ deviceId: deviceSessions.deviceId })
        .from(deviceSessions)
        .where(eq(deviceSessions.id, candidate.deviceSessionId))
        .for('update');
      if (!device) return { ok: false, reason: 'invalid_grant' };
      const now = new Date();
      const [claimed] = await tx
        .update(deviceJoinCodes)
        .set({ usedAt: now })
        .where(
          and(
            eq(deviceJoinCodes.id, candidate.id),
            eq(deviceJoinCodes.deviceSessionId, candidate.deviceSessionId),
            eq(deviceJoinCodes.codeHash, sha256Hex(input.code)),
            isNotNull(deviceJoinCodes.issuerCredentialId),
            isNull(deviceJoinCodes.usedAt),
            gt(deviceJoinCodes.expiresAt, now),
          ),
        )
        .returning({
          applicationId: deviceJoinCodes.applicationId,
          redirectUri: deviceJoinCodes.redirectUri,
          codeChallenge: deviceJoinCodes.codeChallenge,
        });
      if (!claimed) return { ok: false, reason: 'invalid_grant' };

      const app = await resolveOfficialApplication(input.clientId, tx);
      if (!app || app.id !== claimed.applicationId) return { ok: false, reason: 'invalid_client' };
      if (
        !timingSafeStringEqual(
          claimed.redirectUri,
          canonicalizeOAuthRedirectUri(input.redirectUri),
        ) ||
        !timingSafeStringEqual(claimed.codeChallenge, pkceS256(input.codeVerifier))
      )
        return { ok: false, reason: 'invalid_grant' };

      const deviceSecret = await deviceSessionService.issueDeviceSecretInTransaction(
        tx,
        device.deviceId,
      );
      if (!deviceSecret) return { ok: false, reason: 'invalid_grant' };
      return { ok: true, deviceId: device.deviceId, deviceSecret };
    });
  }
}

/**
 * The device a sign-in's optional proof names, when the proof is valid — or
 * null. Never throws: an invalid, stale or unverifiable proof leaves the sign-in
 * exactly as it was without one (its own device), because a person must never
 * fail to sign in over the browser-sharing optimisation.
 */
export async function resolveProvenDeviceId(
  proof: DeviceProof | undefined | null,
): Promise<string | null> {
  return (await resolveProvenDevice(proof))?.deviceId ?? null;
}

/**
 * The proven device's id and the accounts signed in on it, or null — same
 * rules as {@link resolveProvenDeviceId}.
 */
export async function resolveProvenDevice(
  proof: DeviceProof | undefined | null,
): Promise<{ deviceId: string; accountIds: string[] } | null> {
  if (!proof) return null;
  try {
    const state = await deviceSessionService.getStateBySecret(proof.deviceId, proof.deviceSecret);
    return state
      ? { deviceId: state.deviceId, accountIds: state.accounts.map((account) => account.accountId) }
      : null;
  } catch (error) {
    logger.warn('deviceJoin.resolveProvenDeviceId: proof check failed', { error });
    return null;
  }
}

export const deviceJoinService = new DeviceJoinService();
export default deviceJoinService;
