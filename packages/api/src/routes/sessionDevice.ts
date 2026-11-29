import { Router, type NextFunction, type Request, type Response } from 'express';
import type { DeviceActivateResponse, DeviceSessionState } from '@oxy.so/contracts';
import {
  deviceActivateRequestSchema,
  deviceActivateResponseSchema,
  deviceAppTokenRequestSchema,
  deviceAppTokenResponseSchema,
  deviceBackgroundTokenRequestSchema,
  deviceContextTokenV1RequestSchema,
  deviceContextTokenV1ResponseSchema,
  holderContextEvidenceV1RequestSchema,
  holderContextEvidenceV1ResponseSchema,
  deviceJoinCodeRequestSchema,
  deviceJoinCodeResponseSchema,
  deviceJoinRequestSchema,
  deviceJoinResponseSchema,
  deviceRegisterResponseSchema,
  deviceTokenMintRequestSchema,
  devicePlatformConfirmRequestSchema,
  devicePlatformConfirmResponseSchema,
  type DevicePlatformConfirmRequest,
  devicePlatformRequestSchema,
  type DevicePlatformRequest,
  type DevicePlatformWindows,
} from '@oxy.so/contracts';
import { authMiddleware, type AuthRequest } from '../middleware/auth';
import { requireFirstPartyDeviceAccess } from '../middleware/firstPartyDeviceAccess';
import { requireSameSiteOrigin } from '../middleware/originGuard';
import { decodeToken, extractTokenFromRequest } from '../middleware/authUtils';
import { sendRateLimited } from '../middleware/errorHandler';
import { rateLimit } from '../middleware/rateLimiter';
import { validate } from '../middleware/validate';
import { resolvePlatformClient } from '../services/platformClient.service';
import {
  PromotionRateLimitedError,
  invalidDeviceProof,
  isRecordedRedemption,
  redeemDeviceProof,
  redemptionWindow,
} from '../services/platformPromotion.service';
import { holderContextEvidenceBudget } from '../middleware/security';
import {
  clearFailures,
  type LockoutCheck,
  releaseAttempt,
  reserveAttempt,
} from '../services/loginLockout.service';
import {
  mintApplicationToken,
  provePlatformCredential,
  resolveAttestedApplication,
} from '../services/platformAppToken.service';
import deviceSessionService from '../services/deviceSession.service';
import deviceJoinService from '../services/deviceJoin.service';
import sessionService from '../services/session.service';
import { broadcastDeviceState, broadcastSessionAccountsChanged } from '../utils/socket';
import { asyncHandler } from '../utils/asyncHandler';
import { RateLimitedError } from '../utils/error';
import { logger } from '../utils/logger';
import { isAuthWebOrigin, isBrowserClient, normaliseOrigin } from '../utils/origin';
import { hashedIpKey } from '../utils/ipKey';
// biome-ignore lint/correctness/noUnusedImports: schemas consumed by OpenAPI generator annotations
import {
  deviceContextTokenV1EnvelopeSchema,
  deviceContextTokenV1ErrorSchema,
} from '../schemas/deviceContextToken.schemas';
// biome-ignore lint/correctness/noUnusedImports: schemas consumed by OpenAPI generator annotations
import {
  deviceAppTokenEnvelopeSchema,
  deviceAppTokenErrorSchema,
} from '../schemas/deviceAppToken.schemas';
// biome-ignore lint/correctness/noUnusedImports: schemas consumed by OpenAPI generator annotations
import {
  holderContextEvidenceV1EnvelopeSchema,
  holderContextEvidenceV1ErrorSchema,
} from '../schemas/holderContextEvidence.schemas';

const router = Router();

/** Lockout scope for the public deviceSecret mint (per-deviceId sliding window). */
const DEVICE_TOKEN_LOCKOUT_SCOPE = 'device-token';
/**
 * Mint attempts are reserved atomically BEFORE the secret is checked, per
 * (device, requester) — the requester is the hashed IP, kept only in the
 * lockout store — and a proven secret resets the bucket. A stranger who knows
 * a deviceId locks only their own bucket, never the browser's mint. The cap is
 * above the default five because the official apps of one browser share an IP
 * and may mint for one device at the same instant. There is deliberately NO
 * per-device ceiling: a 256-bit secret cannot be guessed, and a ceiling
 * strangers could fill would only be a way to lock someone's browser out.
 */
const DEVICE_TOKEN_MAX_ATTEMPTS = 20;

function mintRequesterKey(deviceId: string, req: Request): string {
  return `${deviceId}|${hashedIpKey(req)}`;
}

function reserveMintAttempt(scope: string, deviceId: string, req: Request) {
  return reserveAttempt({
    scope,
    identifier: mintRequesterKey(deviceId, req),
    maxAttempts: DEVICE_TOKEN_MAX_ATTEMPTS,
  });
}

/** A locked-out device secret is refused like every other limit (`sendRateLimited`). */
function refuseLockedOut(res: Response, lockout: LockoutCheck): void {
  sendRateLimited(
    res,
    new RateLimitedError('Too many attempts', { retryAfterSeconds: lockout.retryAfterSeconds }),
  );
}

async function clearMintAttempts(scope: string, deviceId: string, req: Request): Promise<void> {
  await clearFailures({ scope, identifier: mintRequesterKey(deviceId, req) });
}

const deviceTokenLimiter = rateLimit({
  prefix: 'rl:session:device-token:',
  windowMs: 60_000,
  max: 30,
});

const backgroundTokenLimiter = rateLimit({
  prefix: 'rl:session:background-token:',
  windowMs: 60_000,
  max: 30,
});

/** Lockout scope for the public background-token mint (per-deviceId). */
const BACKGROUND_TOKEN_LOCKOUT_SCOPE = 'background-token';

/**
 * POST /session/device/token — the phase-2c zero-cookie mint.
 *
 * PUBLIC by design and mounted ABOVE the router-wide
 * `requireSameSiteOrigin, authMiddleware` below: it carries NO bearer and NO
 * cookies. The client presents the `deviceId` it stored first-party plus the
 * opaque `deviceSecret`; possession of the secret IS the ownership proof, so the
 * mint can be initiated from any registered cross-apex origin over normal CORS.
 *
 * On a valid secret it mints a short access token for the device's active
 * account. The successful response carries the same secret back as
 * `nextDeviceSecret`: each holder (`auth.oxy.so`, every official web app that
 * joined the browser's device, a native app group) has its own stable
 * credential for the ONE shared DeviceSession (ADR 0029 D2), so they refresh
 * concurrently without invalidating one another. A dead/absent active session returns
 * `no_active_session` WITHOUT changing the credential — the client must
 * re-authenticate and keeps its still-valid secret. Per-device lockout + rate
 * limiting blunt online secret-guessing.
 *
 * An optional `accountId` PINS the mint to one account of that device instead of
 * whichever one is currently active. It exists for identity-bound clients
 * (Commons), whose authenticated user is fixed by a local cryptographic key and
 * must not follow an account switch made by another app sharing the same
 * `DeviceSession`. A pinned mint is READ-ONLY with respect to device state: it
 * never writes `activeAccountId`, never bumps `revision` and never broadcasts —
 * the returned `state` therefore still reports the device's TRUE active account.
 * A pin that names an account which is not on the device, or whose session is
 * dead, answers `account_not_on_device`; the credential stays valid.
 */
router.post(
  '/token',
  deviceTokenLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = deviceTokenMintRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'deviceId and deviceSecret are required' });
      return;
    }
    const { deviceId, deviceSecret, accountId } = parsed.data;

    // Reserved atomically BEFORE the secret is checked, so parallel guesses
    // share one budget; a proven secret resets it.
    const lockout = await reserveMintAttempt(DEVICE_TOKEN_LOCKOUT_SCOPE, deviceId, req);
    if (lockout.locked) {
      refuseLockedOut(res, lockout);
      return;
    }

    let state = await deviceSessionService.getStateBySecret(deviceId, deviceSecret);
    if (!state) {
      res.status(401).json({ error: 'invalid_device_secret' });
      return;
    }

    // The secret matched — clear the failure counter regardless of whether the
    // device currently has a live active session.
    await clearMintAttempts(DEVICE_TOKEN_LOCKOUT_SCOPE, deviceId, req);

    // A pinned mint resolves the named account instead of the active one. The
    // resolver returns null both when the account is not registered on this
    // device and when its session is dead — deliberately indistinguishable: the
    // secret is already proven at this point, so a pinned miss must not become
    // an account-existence oracle.
    let mintedToken = accountId
      ? await deviceSessionService.resolveTokenForAccount(state, accountId)
      : await deviceSessionService.resolveActiveToken(state);
    if (!mintedToken && !accountId) {
      // A different holder may have switched or signed out the active context
      // after our snapshot. Reauthenticate this SAME holder before following
      // exactly one newer revision. The resolver still rechecks token/state
      // coherence, and a second transition fails closed without another retry.
      // Pins never follow a replacement account.
      const refreshed = await deviceSessionService.getStateBySecret(deviceId, deviceSecret);
      if (!refreshed) {
        res.status(401).json({ error: 'invalid_device_secret' });
        return;
      }
      if (refreshed.revision !== state.revision) {
        state = refreshed;
        mintedToken = await deviceSessionService.resolveActiveToken(state);
      }
    }
    if (!mintedToken) {
      // Known device, but nothing live to mint for. The client re-authenticates
      // (or drops its pin) and keeps its still-valid secret.
      res.status(401).json({ error: accountId ? 'account_not_on_device' : 'no_active_session' });
      return;
    }

    // Telemetry carries the lane and the pin discriminator only — never the
    // pinned accountId, the secret, or any other user-identifying value.
    logger.info('device.token.mint', {
      mint_source: 'secret',
      deviceId,
      ...(accountId ? { pinned: true } : {}),
    });
    res.json({
      data: {
        accessToken: mintedToken.accessToken,
        expiresAt: mintedToken.expiresAt,
        // The proven credential is stable; nothing rotates on a mint.
        nextDeviceSecret: deviceSecret,
        // The device's TRUE state — a pin never rewrites `activeAccountId`, and
        // the response must not pretend otherwise.
        state,
      },
    });
  }),
);

/**
 * Opt-in account-mode mint with the active context bound to the bearer.
 * Identity-pinned clients keep using `/token` with their explicit accountId.
 * Directory/permission data is not frozen by this response.
 *
 * @requestBody deviceContextTokenV1RequestSchema
 * @response 200 deviceContextTokenV1EnvelopeSchema Holder-proven active context and bearer.
 * @response 400 deviceContextTokenV1ErrorSchema Invalid request body.
 * @response 401 deviceContextTokenV1ErrorSchema Invalid device secret.
 * @response 409 deviceContextTokenV1ErrorSchema Active context binding unavailable.
 * @response 429 Error Rate limited; Retry-After may be present.
 */
router.post(
  '/context-token-v1',
  deviceTokenLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    const parsed = deviceContextTokenV1RequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'deviceId and deviceSecret are required' });
      return;
    }
    const { deviceId, deviceSecret } = parsed.data;
    const lockout = await reserveMintAttempt(DEVICE_TOKEN_LOCKOUT_SCOPE, deviceId, req);
    if (lockout.locked) {
      refuseLockedOut(res, lockout);
      return;
    }
    if (!(await deviceSessionService.getStateBySecret(deviceId, deviceSecret))) {
      res.status(401).json({ error: 'invalid_device_secret' });
      return;
    }
    await clearMintAttempts(DEVICE_TOKEN_LOCKOUT_SCOPE, deviceId, req);
    const result = await deviceSessionService.resolveHolderContextToken(deviceId, deviceSecret);
    if (!result) {
      res.status(409).json({ error: 'binding_unavailable' });
      return;
    }
    res.json({ data: deviceContextTokenV1ResponseSchema.parse({ version: 1, ...result }) });
  }),
);

/**
 * Opt-in observation of the active shared-device context and the exact bearer
 * presented by its holder. This route mints nothing and does not authorize any
 * subsequent operation. It is unavailable until its independent budget and
 * Redis are provisioned. Only personal, first-party sessions are supported;
 * delegated, OAuth, legacy and supervised contexts are unavailable. Evidence
 * observes the active context, without asserting the calling client's mode.
 * It is not a lease or permission grant and does not assert bearer scopes.
 *
 * @requestBody holderContextEvidenceV1RequestSchema
 * @response 200 holderContextEvidenceV1EnvelopeSchema Writer-observed bearer and active holder context.
 * @response 400 holderContextEvidenceV1ErrorSchema Invalid request body.
 * @response 401 holderContextEvidenceV1ErrorSchema Missing or invalid bearer.
 * @response 403 holderContextEvidenceV1ErrorSchema Unsupported bearer lane.
 * @response 409 holderContextEvidenceV1ErrorSchema Holder or active binding unavailable.
 * @response 429 Error Rate limited; Retry-After may be present.
 * @response 503 holderContextEvidenceV1ErrorSchema Session authority unavailable.
 */
router.post(
  '/context-evidence-v1',
  holderContextEvidenceBudget,
  asyncHandler(async (req: Request, res: Response) => {
    const authorizationHeaders = req.rawHeaders.filter(
      (_value, index) =>
        index % 2 === 0 && req.rawHeaders[index]?.toLowerCase() === 'authorization',
    );
    const authorization = req.headers.authorization;
    if (
      authorizationHeaders.length !== 1 ||
      typeof authorization !== 'string' ||
      !/^Bearer [^\s]+$/.test(authorization)
    ) {
      res.status(401).json({ error: 'invalid_bearer' });
      return;
    }
    const parsed = holderContextEvidenceV1RequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    try {
      const result = await deviceSessionService.resolveHolderContextEvidence(
        parsed.data.deviceId,
        parsed.data.deviceSecret,
        authorization.slice(7),
      );
      if (result.status === 'invalid_bearer') {
        res.status(401).json({ error: 'invalid_bearer' });
        return;
      }
      if (result.status === 'unsupported_bearer') {
        res.status(403).json({ error: 'unsupported_bearer' });
        return;
      }
      if (result.status === 'binding_unavailable') {
        res.status(409).json({ error: 'binding_unavailable' });
        return;
      }
      res.json({ data: holderContextEvidenceV1ResponseSchema.parse(result.evidence) });
    } catch (error: unknown) {
      // Do not log a query, its parameters or the bearer: this is a holder
      // credential endpoint. An unconfirmed failure is never a logout verdict.
      logger.warn('holder context evidence unavailable', {
        component: 'DeviceSession',
        reason: error instanceof Error ? error.name : 'unknown',
      });
      res.status(503).json({ error: 'evidence_unavailable' });
    }
  }),
);

// ---------------------------------------------------------------------------
// The browser bridge (ADR 0029 D2)
// ---------------------------------------------------------------------------
//
// The browser's ONE Oxy session lives on auth.oxy.so, the only origin every app
// can reach. The first time a person presses sign-in in an app that holds no
// device credential, the app opens `auth.oxy.so/bridge` from that press. The
// bridge loads (or registers) auth.oxy.so's device, asks for a one-use code
// bound to the app, its exact redirect URI and its PKCE challenge, posts it to
// the app's window only, and closes. The app redeems the code for its own
// holder credential. See `services/deviceJoin.service.ts`.

/** auth.oxy.so (and loopback): the only origin that holds the browser's device. */
function requireAuthWebOrigin(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || !isAuthWebOrigin(origin)) {
    res.status(403).json({ error: 'auth_origin_required' });
    return;
  }
  next();
}

// A browser registers a device once, and again only after its device ended with
// nobody signed in. The ceiling only has to stop a script from filling the table.
const deviceRegisterLimiter = rateLimit({
  prefix: 'rl:session:device-register:',
  windowMs: 60 * 60 * 1000,
  max: 30,
  keyGenerator: (req) => `device-register:ip:${hashedIpKey(req)}`,
});

const deviceJoinCodeLimiter = rateLimit({
  prefix: 'rl:session:device-join-code:',
  windowMs: 60_000,
  max: 30,
  keyGenerator: (req) => `device-join-code:ip:${hashedIpKey(req)}`,
});

const deviceJoinLimiter = rateLimit({
  prefix: 'rl:session:device-join:',
  windowMs: 60_000,
  max: 30,
  keyGenerator: (req) => `device-join:ip:${hashedIpKey(req)}`,
});

/**
 * Register the browser's device (auth.oxy.so only).
 *
 * No bearer, no body. A new, EMPTY DeviceSession with a server-chosen id and one holder credential.
 * The bridge calls it when auth.oxy.so holds no credential, or its credential
 * answers `invalid_device_secret` (the device ended with nobody signed in).
 */
router.post(
  '/register',
  requireAuthWebOrigin,
  deviceRegisterLimiter,
  asyncHandler(async (_req: Request, res: Response) => {
    const credential = await deviceJoinService.registerDevice();
    logger.info('device.bridge.register', { deviceId: credential.deviceId });
    res.status(201).json({ data: deviceRegisterResponseSchema.parse(credential) });
  }),
);

/**
 * Mint a one-use code for an official app to join the browser's device.
 *
 * auth.oxy.so only (the bridge window). Proves auth.oxy.so's device with one of its holder secrets and mints a
 * one-use, ~60 s code for an OFFICIAL application, bound to one of its exact
 * registered redirect URIs and to the app's PKCE S256 challenge. A wrong secret
 * counts toward the same per-device lockout as the mint.
 *
 * @requestBody deviceJoinCodeRequestSchema
 */
router.post(
  '/join-code',
  requireAuthWebOrigin,
  deviceJoinCodeLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = deviceJoinCodeRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    const { deviceId } = parsed.data;

    // Reserved atomically BEFORE the secret is checked, so parallel guesses
    // share one budget; a proven secret resets it.
    const lockout = await reserveMintAttempt(DEVICE_TOKEN_LOCKOUT_SCOPE, deviceId, req);
    if (lockout.locked) {
      refuseLockedOut(res, lockout);
      return;
    }

    const outcome = await deviceJoinService.issueJoinCode(parsed.data);
    if (!outcome.ok) {
      if (outcome.reason === 'invalid_device_secret') {
        res.status(401).json({ error: 'invalid_device_secret' });
        return;
      }
      res.status(400).json({ error: outcome.reason });
      return;
    }
    await clearMintAttempts(DEVICE_TOKEN_LOCKOUT_SCOPE, deviceId, req);
    res.json({
      data: deviceJoinCodeResponseSchema.parse({
        code: outcome.code,
        expiresIn: outcome.expiresIn,
      }),
    });
  }),
);

// A browser asks once, when a person reaches the app's other origin; ten a
// minute per IP is far above that and far below anything worth automating.
const deviceTransferCodeLimiter = rateLimit({
  prefix: 'rl:session:device-transfer-code:',
  windowMs: 60_000,
  max: 10,
  keyGenerator: (req) => `device-transfer-code:ip:${hashedIpKey(req)}`,
});

/**
 * Mint a one-use code that moves an official app's device to ANOTHER registered
 * origin of the same application (mention.earth → mention.org).
 *
 * Called by the app's own page on one of its registered origins (the browser's
 * `Origin`, required), holding a device credential. The code is a bridge code:
 * one use, ~60 s, PKCE S256 to a challenge the TARGET page generated, bound to
 * the target's exact registered redirect URI, redeemed at `POST /join` from that
 * origin only, for the target's own credential on the SAME device. Any other
 * application, or a page that is not one of this application's origins, gets one
 * generic 403 before the secret is looked at. A wrong secret counts toward the
 * same per-device lockout as the mint. The secret never leaves this request.
 *
 * @requestBody deviceJoinCodeRequestSchema
 */
router.post(
  '/transfer-code',
  deviceTransferCodeLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    const origin = req.headers.origin;
    if (typeof origin !== 'string' || !isBrowserOrigin(origin)) {
      res.status(403).json({ error: 'origin_not_allowed' });
      return;
    }
    const parsed = deviceJoinCodeRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    const { deviceId } = parsed.data;

    const lockout = await reserveMintAttempt(DEVICE_TOKEN_LOCKOUT_SCOPE, deviceId, req);
    if (lockout.locked) {
      refuseLockedOut(res, lockout);
      return;
    }

    const outcome = await deviceJoinService.issueTransferCode({
      ...parsed.data,
      requesterOrigin: origin,
    });
    if (!outcome.ok) {
      if (outcome.reason === 'invalid_device_secret') {
        res.status(401).json({ error: 'invalid_device_secret' });
        return;
      }
      // Refused before the secret was looked at: not a guess, so not counted.
      await releaseAttempt({
        scope: DEVICE_TOKEN_LOCKOUT_SCOPE,
        identifier: mintRequesterKey(deviceId, req),
      });
      if (outcome.reason === 'origin_not_allowed') {
        res.status(403).json({ error: 'origin_not_allowed' });
        return;
      }
      res.status(400).json({ error: outcome.reason });
      return;
    }
    await clearMintAttempts(DEVICE_TOKEN_LOCKOUT_SCOPE, deviceId, req);
    logger.info('device.transfer.issue', { deviceId });
    res.json({
      data: deviceJoinCodeResponseSchema.parse({
        code: outcome.code,
        expiresIn: outcome.expiresIn,
      }),
    });
  }),
);

/** A real web origin a browser would send (not `null`, not an opaque value). */
function isBrowserOrigin(origin: string): boolean {
  const normalised = normaliseOrigin(origin);
  return normalised !== null && /^https?:\/\//.test(normalised);
}

/**
 * Join the browser's device with a bridge code.
 *
 * Called by the app's own origin, no bearer. Redeems a bridge code with the PKCE verifier only the app holds: unused,
 * unexpired, issued to this application for this exact redirect URI. Returns a
 * NEW holder credential for the browser's device; the app then mints through
 * `POST /session/device/token` like every other holder. A browser caller must
 * be the redirect URI's own origin.
 *
 * @requestBody deviceJoinRequestSchema
 */
router.post(
  '/join',
  deviceJoinLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = deviceJoinRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    const origin = req.headers.origin;
    if (
      typeof origin === 'string' &&
      normaliseOrigin(origin) !== normaliseOrigin(new URL(parsed.data.redirectUri).origin)
    ) {
      res.status(403).json({ error: 'origin_mismatch' });
      return;
    }

    const outcome = await deviceJoinService.redeemJoinCode(parsed.data);
    if (!outcome.ok) {
      res.status(400).json({ error: outcome.reason });
      return;
    }
    logger.info('device.bridge.join', { deviceId: outcome.deviceId });
    res.json({
      data: deviceJoinResponseSchema.parse({
        deviceId: outcome.deviceId,
        deviceSecret: outcome.deviceSecret,
      }),
    });
  }),
);

/**
 * POST /session/device/background-token — bearer-less mint for native background
 * code. Possession of the provisioned background secret IS the proof; the secret
 * is NEVER rotated (unlike `POST /token`). Returns only the short access token,
 * its expiry, and the account it belongs to — no device state.
 */
router.post(
  '/background-token',
  backgroundTokenLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = deviceBackgroundTokenRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'deviceId and secret are required' });
      return;
    }
    const { deviceId, secret } = parsed.data;

    // Reserved atomically BEFORE the secret is checked (see above).
    const lockout = await reserveMintAttempt(BACKGROUND_TOKEN_LOCKOUT_SCOPE, deviceId, req);
    if (lockout.locked) {
      refuseLockedOut(res, lockout);
      return;
    }

    const outcome = await deviceSessionService.mintFromBackgroundSecret(deviceId, secret);
    if (!outcome.ok) {
      if (outcome.reason !== 'background_credential_invalid') {
        // The credential was proven — a dead bound account must not count as
        // secret guessing.
        await clearMintAttempts(BACKGROUND_TOKEN_LOCKOUT_SCOPE, deviceId, req);
      }
      res.status(401).json({ error: outcome.reason });
      return;
    }

    await clearMintAttempts(BACKGROUND_TOKEN_LOCKOUT_SCOPE, deviceId, req);
    logger.info('device.token.mint', { mint_source: 'background', deviceId });
    res.json({
      data: {
        accessToken: outcome.accessToken,
        expiresAt: outcome.expiresAt,
        accountId: outcome.accountId,
      },
    });
  }),
);

// ---------------------------------------------------------------------------
// An application's token, for the platform that holds the session (ADR 0058)
// ---------------------------------------------------------------------------

const appTokenLimiter = rateLimit({
  prefix: 'rl:session:device-app-token:',
  windowMs: 60_000,
  max: 120,
});

/** Mints one platform credential may make in 15 minutes, across its applications. */
const APP_TOKEN_CREDENTIAL_BUDGET = 120;
/** Mints per platform credential and application in 15 minutes: a 5-minute token needs three. */
const APP_TOKEN_APPLICATION_BUDGET = 12;
const APP_TOKEN_BUDGET_WINDOW_SECONDS = 15 * 60;

/**
 * An application's token, minted with a platform credential (ADR 0058 2.2).
 *
 * Public like `/token`: no bearer, possession of a PLATFORM credential is the
 * proof, and it answers only a request with no browser context, a platform's
 * own native service (`oxyos-accountd`, Astro's browser process), never a page.
 * The checks and their order are `services/platformAppToken.service.ts`'s; a
 * wrong secret counts toward the same per-device lockout as `/token`. Each
 * mint is logged with the platform, the platform credential, the application
 * and the device — never the account, the secret or an IP.
 *
 * @requestBody deviceAppTokenRequestSchema
 * @response 200 deviceAppTokenEnvelopeSchema The application's token.
 * @response 400 deviceAppTokenErrorSchema `invalid_request`.
 * @response 401 deviceAppTokenErrorSchema `invalid_device_secret`, `no_active_session` or `account_not_on_device`.
 * @response 403 deviceAppTokenErrorSchema `browser_not_allowed` or `application_not_recognised`.
 * @response 429 Error Rate limited; Retry-After may be present.
 */
router.post(
  '/app-token',
  appTokenLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    if (isBrowserClient(req.headers)) {
      res.status(403).json({ error: 'browser_not_allowed' });
      return;
    }
    const parsed = deviceAppTokenRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    const { deviceId, deviceSecret, accountId } = parsed.data;

    const lockout = await reserveMintAttempt(DEVICE_TOKEN_LOCKOUT_SCOPE, deviceId, req);
    if (lockout.locked) {
      refuseLockedOut(res, lockout);
      return;
    }
    const proven = await provePlatformCredential(deviceId, deviceSecret);
    if (proven.status === 'missing') {
      res.status(401).json({ error: 'invalid_device_secret' });
      return;
    }
    // The secret is a real credential of the device: not a guess.
    await clearMintAttempts(DEVICE_TOKEN_LOCKOUT_SCOPE, deviceId, req);
    if (proven.status === 'not_platform') {
      res.status(401).json({ error: 'invalid_device_secret' });
      return;
    }
    const { credential } = proven;

    const perCredential = await reserveAttempt({
      scope: 'device-app-token:credential',
      identifier: credential.id,
      maxAttempts: APP_TOKEN_CREDENTIAL_BUDGET,
      windowSeconds: APP_TOKEN_BUDGET_WINDOW_SECONDS,
    });
    if (perCredential.locked) {
      refuseLockedOut(res, perCredential);
      return;
    }
    const application = await resolveAttestedApplication(credential, parsed.data);
    if (!application) {
      logger.info('device.app_token.refused', {
        platform: credential.platform,
        credentialId: credential.id,
        deviceId,
        reason: 'application_not_recognised',
      });
      res.status(403).json({ error: 'application_not_recognised' });
      return;
    }
    const perApplication = await reserveAttempt({
      scope: 'device-app-token:application',
      identifier: `${credential.id}|${application.applicationId}`,
      maxAttempts: APP_TOKEN_APPLICATION_BUDGET,
      windowSeconds: APP_TOKEN_BUDGET_WINDOW_SECONDS,
    });
    if (perApplication.locked) {
      refuseLockedOut(res, perApplication);
      return;
    }

    const outcome = await mintApplicationToken({
      deviceId,
      deviceSecret,
      ...(accountId ? { accountId } : {}),
      credential,
      application,
    });
    if (!outcome.ok) {
      res.status(401).json({ error: outcome.reason });
      return;
    }
    logger.info('device.app_token.mint', {
      platform: credential.platform,
      credentialId: credential.id,
      applicationId: application.applicationId,
      deviceId,
    });
    res.json({
      data: deviceAppTokenResponseSchema.parse({
        accessToken: outcome.accessToken,
        expiresAt: outcome.expiresAt,
        applicationId: outcome.applicationId,
        accountId: outcome.accountId,
      }),
    });
  }),
);

// ---------------------------------------------------------------------------
// A platform's credential from the QR approval (ADR 0058 2.1, amended)
// ---------------------------------------------------------------------------

/**
 * The device-proof route's budgets against GUESSING (ADR 0058 R8). Each window
 * is the QR's own ten minutes, so a Retry-After never outlasts a claim, and
 * each rate is at least as strict as before R8 (per minute: IP 1.3 for 1.33,
 * device id 0.3 for 0.33, account 0.6 for 0.67). A request that proves
 * something is not a guess: the IP limiter counts refusals only, a proven
 * redemption gives its device-id attempt back, and a repetition with its key
 * ({@link isRecordedRedemption}) is not budgeted by device or account at all.
 */
const DEVICE_PLATFORM_WINDOW_SECONDS = 10 * 60;
/** Per hashed IP: refusals in ten minutes. */
const DEVICE_PLATFORM_IP_BUDGET = 13;
/** Unproven redemptions one device id may be asked for in ten minutes, known or not. */
const DEVICE_PLATFORM_DEVICE_BUDGET = 3;
/** First redemptions one account may make in ten minutes, across its devices. */
const DEVICE_PLATFORM_ACCOUNT_BUDGET = 6;
const devicePlatformLimiter = rateLimit({
  prefix: 'rl:session:device-platform:',
  windowMs: DEVICE_PLATFORM_WINDOW_SECONDS * 1000,
  max: DEVICE_PLATFORM_IP_BUDGET,
  skipSuccessfulRequests: true,
  keyGenerator: (req: Request) => `session:device-platform:ip:${hashedIpKey(req)}`,
});

/**
 * A platform's credential from the QR approval it just claimed
 * (`services/platformPromotion.service.ts`).
 *
 * Public like `/token`: no bearer; the claim's holder credential is the proof,
 * spent once. `platformClient` is resolved first, from the request and the
 * registry alone (no browser context, the registry's `platformHost`), and an
 * unhonoured one is the ordinary invalid-request answer before anything is
 * looked up. Then the device id's own budget (counted whether or not the
 * device exists), the proof, the account's budget (before the proof is spent)
 * and the platform's sign-in, exactly as the password sign-in issues it. Every
 * proof that is not redeemable gets the same 401; nothing logged carries a
 * secret.
 *
 * `redemptionKey` (R7): sent with the first redemption by the platform service
 * alone, it lets the same proof and the same key be redeemed again within the
 * claim's ten minutes, each repetition revoking the platform credential the
 * previous one issued. Without it, or with another, a spent proof is the same
 * 401.
 *
 * R8: a repetition with its key is budgeted by neither the device id nor the
 * account, a proven redemption gives its device-id attempt back, and the IP
 * limiter counts refusals only (see the budgets above); a platform that
 * confirms (`platformClient.confirms`) receives the credential pending until
 * `POST /session/device/platform/confirm`.
 *
 * Answers 200 with the password sign-in's `LoginResult`, its `deviceSecret`
 * the platform credential, and the windows (R9): `redemptionWindow`, when the
 * claim's ten minutes end, and to a platform that confirms, `confirmWindow`,
 * when its pending credential must be confirmed by, each `{ expiresAt,
 * expiresInSeconds }` counted as the answer leaves. A 429 of the account's
 * budget (the proof known) carries `redemptionWindow` too; the device id's and
 * the IP's (the proof not looked at) and every 401 carry nothing of it.
 *
 * @response 400 Error Not the contract's body, or a platform client that is not honoured.
 * @response 401 Error `invalid_grant`: the proof is not redeemable.
 * @response 429 Error Rate limited; Retry-After may be present, and `redemptionWindow` once the proof is known.
 */
router.post(
  '/platform',
  devicePlatformLimiter,
  validate({ body: devicePlatformRequestSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    const body = req.body as DevicePlatformRequest;
    const client = await resolvePlatformClient(req, body.platformClient);
    if (!client) throw invalidDeviceProof();

    // A repetition with its key presents two 256-bit secrets: not a guess, and
    // budgeted by neither the device id nor the account (R8). Everything else
    // is counted before any proof is looked up, as before.
    const repetition = body.redemptionKey
      ? await isRecordedRedemption(body.device, client, body.redemptionKey)
      : false;
    const deviceScope = { scope: 'device-platform:device', identifier: body.device.deviceId };
    if (!repetition) {
      const perDevice = await reserveAttempt({
        ...deviceScope,
        maxAttempts: DEVICE_PLATFORM_DEVICE_BUDGET,
        windowSeconds: DEVICE_PLATFORM_WINDOW_SECONDS,
      });
      if (perDevice.locked) {
        refuseLockedOut(res, perDevice);
        return;
      }
    }

    let accountBudget: LockoutCheck | null = null;
    let redeemed: Awaited<ReturnType<typeof redeemDeviceProof>>;
    try {
      redeemed = await redeemDeviceProof(body.device, client, {
        ...(body.redemptionKey ? { redemptionKey: body.redemptionKey } : {}),
        ...(repetition
          ? {}
          : {
              admitAccount: async (userId: string) => {
                accountBudget = await reserveAttempt({
                  scope: 'device-platform:account',
                  identifier: userId,
                  maxAttempts: DEVICE_PLATFORM_ACCOUNT_BUDGET,
                  windowSeconds: DEVICE_PLATFORM_WINDOW_SECONDS,
                });
                return !accountBudget.locked;
              },
            }),
      });
    } catch (error) {
      if (error instanceof PromotionRateLimitedError && accountBudget) {
        // The proof is known here: its window is told beside the wait (R9).
        const refusal = new RateLimitedError('Too many attempts', {
          retryAfterSeconds: (accountBudget as LockoutCheck).retryAfterSeconds,
        });
        if (refusal.retryAfterSeconds !== undefined) {
          res.setHeader('Retry-After', String(refusal.retryAfterSeconds));
        }
        res.status(refusal.statusCode).json({
          ...refusal.toJSON(),
          redemptionWindow: redemptionWindow(error.windowEndsAt),
        });
        return;
      }
      throw error;
    }
    // The proof was real: its device-id attempt was no guess, and is given back.
    if (!repetition) await releaseAttempt(deviceScope);

    // Loaded here, not at the top: the sign-in service reaches the session
    // controller and through it the whole app (`server.ts`), which this router
    // must not pull into every importer (and its tests).
    const { mintSignInSession } = await import('../services/signInSession.service.js');
    const signedIn = await mintSignInSession(
      req,
      { id: redeemed.userId, username: redeemed.username, avatar: redeemed.avatar },
      { platformClient: client, redemption: redeemed.redemption },
      redeemed.deviceId,
    );
    // The windows, counted as the answer leaves (R9): the claim's, and the
    // pending credential's confirmation's for a platform that confirms (R8).
    const now = new Date();
    const windows: DevicePlatformWindows = {
      redemptionWindow: redemptionWindow(redeemed.redemption.pendingUntil, now),
      ...(client.confirms
        ? { confirmWindow: redemptionWindow(redeemed.redemption.pendingUntil, now) }
        : {}),
    };
    res.status(200).json({ ...signedIn, ...windows });
  }),
);

// ---------------------------------------------------------------------------
// The platform confirms the credential it received (ADR 0058 R8)
// ---------------------------------------------------------------------------

/** Per hashed IP: refused confirmations in ten minutes (a platform confirms once, retried). */
const devicePlatformConfirmLimiter = rateLimit({
  prefix: 'rl:session:device-platform-confirm:',
  windowMs: 10 * 60_000,
  max: 13,
  skipSuccessfulRequests: true,
  keyGenerator: (req: Request) => `session:device-platform-confirm:ip:${hashedIpKey(req)}`,
});
/** Refused confirmations one device id may be asked for in ten minutes, known or not. */
const DEVICE_PLATFORM_CONFIRM_DEVICE_BUDGET = 3;
const DEVICE_PLATFORM_CONFIRM_WINDOW_SECONDS = 10 * 60;

/**
 * A pending platform credential confirmed by its holder
 * (`deviceSession.service.ts` `confirmPlatformCredential`).
 *
 * Public like `/token`: no bearer; the credential itself is the proof, and the
 * only thing a pending credential can do is this. Confirming clears its
 * pending state and retires the credential it replaces (the sign-in's device
 * proof), in one transaction under the device's row lock. Idempotent: a
 * credential already confirmed is the same answer. Every other proof
 * (unknown, expired, an ordinary holder's, another device's) is one 401
 * `invalid_grant`. A refusal counts against the device id's budget and the
 * IP's; a confirmation gives its attempt back.
 *
 * @response 400 Error Not the contract's body.
 * @response 401 Error `invalid_grant`: nothing to confirm.
 * @response 429 Error Rate limited; Retry-After present.
 */
router.post(
  '/platform/confirm',
  devicePlatformConfirmLimiter,
  validate({ body: devicePlatformConfirmRequestSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    const body = req.body as DevicePlatformConfirmRequest;
    const deviceScope = { scope: 'device-platform-confirm:device', identifier: body.deviceId };
    const perDevice = await reserveAttempt({
      ...deviceScope,
      maxAttempts: DEVICE_PLATFORM_CONFIRM_DEVICE_BUDGET,
      windowSeconds: DEVICE_PLATFORM_CONFIRM_WINDOW_SECONDS,
    });
    if (perDevice.locked) {
      refuseLockedOut(res, perDevice);
      return;
    }
    const confirmed = await deviceSessionService.confirmPlatformCredential(
      body.deviceId,
      body.deviceSecret,
    );
    if (!confirmed) throw invalidDeviceProof();
    await releaseAttempt(deviceScope);
    logger.info('device.platform_credential.confirmed', {
      deviceId: body.deviceId.substring(0, 8),
    });
    res.status(200).json(devicePlatformConfirmResponseSchema.parse({ confirmed: true }));
  }),
);

function withoutActiveToken(state: DeviceSessionState) {
  // Bearer-authenticated device routes authorize the device, not every account
  // registered on it. Returning another account's token here would let any
  // account on the device disclose that token after changing activeAccountId.
  // Token minting remains available only through /token, where the caller must
  // prove possession of the device secret.
  return { state, activeToken: null };
}

function resolveCallerDeviceId(req: AuthRequest): string | null {
  const token = extractTokenFromRequest(req);
  const decoded = token ? decodeToken(token) : null;
  return decoded?.deviceId ?? null;
}

function resolveCallerSession(req: AuthRequest): { deviceId: string; sessionId: string } | null {
  const token = extractTokenFromRequest(req);
  const decoded = token ? decodeToken(token) : null;
  if (!decoded?.deviceId || !decoded?.sessionId) return null;
  return { deviceId: decoded.deviceId, sessionId: decoded.sessionId };
}

const backgroundCredentialLimiter = rateLimit({
  prefix: 'rl:session:background-credential:',
  windowMs: 60_000,
  max: 10,
  keyGenerator: (req) => {
    const deviceId = resolveCallerDeviceId(req as AuthRequest);
    const userId = (req as AuthRequest).user?._id?.toString();
    if (deviceId && userId) {
      return `bg-cred:${deviceId}:${userId}`;
    }
    return `bg-cred:ip:${hashedIpKey(req)}`;
  },
});

/**
 * Per-device budgets for the two ADR 0002 endpoints.
 *
 * Keyed on the caller's own device rather than their IP: several official apps
 * share one device and one directory, and an office behind one NAT is not one
 * client. The IP fallback only catches a request whose bearer carried no
 * deviceId, which the handlers reject anyway.
 *
 * Each carries its OWN `prefix`. Two limiters sharing one Redis key double-count
 * every request that passes through both (`ERR_ERL_DOUBLE_COUNT`) and silently
 * halve the budget — the factory requires the field for exactly that reason.
 */
function perDeviceKey(scope: string) {
  return (req: Request) => {
    const deviceId = resolveCallerDeviceId(req as AuthRequest);
    const userId = (req as AuthRequest).user?._id?.toString();
    if (deviceId && userId) return `${scope}:${deviceId}:${userId}`;
    return `${scope}:ip:${hashedIpKey(req)}`;
  };
}

// The directory is read on every cold boot, every switcher open and every
// `session_state` push, by each official app on the device independently.
const directoryLimiter = rateLimit({
  prefix: 'rl:session:device-directory:',
  windowMs: 60_000,
  max: 120,
  keyGenerator: perDeviceKey('device-directory'),
});

// Activation is a deliberate human action; the ceiling only has to sit above a
// user impatiently switching back and forth.
const activateLimiter = rateLimit({
  prefix: 'rl:session:device-activate:',
  windowMs: 60_000,
  max: 30,
  keyGenerator: perDeviceKey('device-activate'),
});

// Everything below this line operates on the shared Oxy device, so a
// third-party OAuth bearer is refused outright — see the middleware's own
// docblock for why the verdict is the registry's and re-read per request.
router.use(requireSameSiteOrigin, authMiddleware, requireFirstPartyDeviceAccess);

/**
 * POST /session/device/background-credential — provision a non-rotating
 * background credential for the caller's account on this device. Bearer required;
 * NO body. The raw secret is returned exactly once for native background code to
 * store — JS never mints from it. Browser callers are refused: native HTTP
 * clients send no `Origin`/`Sec-Fetch-Site`; credentialed browser fetch always
 * does, and a long-lived non-rotating secret must not be mintable from a web
 * origin even with a valid bearer.
 */
router.post(
  '/background-credential',
  backgroundCredentialLimiter,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    if (isBrowserClient(req.headers)) {
      res.status(403).json({ error: 'browser_not_allowed' });
      return;
    }

    const deviceId = resolveCallerDeviceId(req);
    const accountId = req.user?._id?.toString();
    if (!deviceId || !accountId) {
      res.status(401).json({ error: 'No device' });
      return;
    }

    const credential = await deviceSessionService.issueBackgroundCredential(deviceId, accountId);
    if (!credential) {
      res.status(401).json({ error: 'account_not_on_device' });
      return;
    }

    logger.info('device.background.credential.issued', { deviceId });
    res.json({ data: credential });
  }),
);

// GET /state returns the DEVICE subset (this device's registered accounts). The
// RP client additionally unions the org/shared account graph from `GET /accounts`;
// that extra graph is legitimate and is NOT part of the device subset — do not
// try to mirror it here.
router.get(
  '/state',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const deviceId = resolveCallerDeviceId(req);
    if (!deviceId) {
      res.status(401).json({ error: 'No device' });
      return;
    }

    res.json({ data: withoutActiveToken(await deviceSessionService.getState(deviceId)) });
  }),
);

/**
 * GET /session/device/directory
 *
 * The one server-authoritative read model an account switcher renders.
 *
 * Issue #937, ADR 0002.
 * `/state` above is the FLAT compatibility projection of the same device and
 * stays exactly as it is. This one adds what that shape structurally cannot
 * carry: who each account is reachable THROUGH, and whether it is reachable at
 * all right now. Switchability is an authorization question, and a client on a
 * device holding two people can only ever answer it for one of them — it holds
 * ONE caller's account graph and cannot enumerate the other principals'.
 */
router.get(
  '/directory',
  directoryLimiter,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const deviceId = resolveCallerDeviceId(req);
    if (!deviceId) {
      res.status(401).json({ error: 'No device' });
      return;
    }

    res.json({ data: await deviceSessionService.getDirectory(deviceId) });
  }),
);

/**
 * POST /session/device/activate
 *
 * The one write of ADR 0002 — make one `principal acting as account` active.
 *
 * Takes a `contextId` and NOTHING else. An `accountId` cannot name what to
 * activate on a device where two people can both reach the same organization,
 * and resolving that ambiguity server-side would mean guessing inside an
 * authorization path — so a body carrying one is refused outright rather than
 * quietly falling back to `/switch`'s semantics under a new endpoint's name.
 *
 * `/switch` remains, unchanged, as the compatibility path for clients that have
 * not moved yet.
 */
router.post(
  '/activate',
  activateLimiter,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const deviceId = resolveCallerDeviceId(req);
    if (!deviceId) {
      res.status(401).json({ error: 'No device' });
      return;
    }

    const body: unknown = req.body ?? {};
    if (typeof body === 'object' && body !== null && 'accountId' in body) {
      res.status(400).json({ error: 'accountId_not_accepted' });
      return;
    }
    const parsed = deviceActivateRequestSchema.safeParse(body);
    if (!parsed.success) {
      res.status(400).json({ error: 'contextId required' });
      return;
    }

    const outcome = await deviceSessionService.activateContext(
      deviceId,
      parsed.data.contextId,
      req,
    );
    if (!outcome.ok) {
      if (outcome.reason === 'superseded') {
        if (outcome.changed && outcome.state) {
          broadcastDeviceState(outcome.state);
          broadcastSessionAccountsChanged(outcome.accountId, outcome.state.revision, 'switch');
        }
        res.status(409).json({ error: 'context_superseded' });
        return;
      }
      if (outcome.reason === 'unauthorized') {
        // The target was stale or revoked and has been healed out of the device.
        // Broadcast the healed state so the device's other apps drop it too, then
        // reject — exactly what `/switch` does on the same class of failure.
        broadcastDeviceState(outcome.state);
        broadcastSessionAccountsChanged(outcome.accountId, outcome.state.revision, 'revoke');
        res.status(403).json({ error: 'Context not authorized' });
        return;
      }
      res.status(404).json({ error: 'Context not on this device' });
      return;
    }

    // An idempotent activation changed nothing — no revision moved, so there is
    // nothing for the other apps on this device to converge on.
    if (outcome.changed) {
      broadcastDeviceState(outcome.state);
      broadcastSessionAccountsChanged(outcome.accountId, outcome.state.revision, 'switch');
    }
    const dto: DeviceActivateResponse = {
      directory: outcome.directory,
      activeToken: outcome.activeToken,
    };
    res.json({ data: deviceActivateResponseSchema.parse(dto) });
  }),
);

router.post(
  '/add',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const session = resolveCallerSession(req);
    const accountId = req.user?._id?.toString();
    if (!session?.deviceId || !accountId || !session.sessionId) {
      res.status(401).json({ error: 'Invalid session' });
      return;
    }
    // The bearer JWT does not carry `operatedByUserId` (it is session-doc-only),
    // so a managed-account sign-in must be resolved from the session record
    // itself to bind the device-session entry to its operator.
    const sessionDoc = await sessionService.getSession(session.sessionId, true);
    // The session record must still be active. `getSession` returns null for an
    // expired/revoked session (JWT not yet expired but the session doc
    // deactivated) — such a session must NOT be re-added to the device set.
    if (!sessionDoc) {
      res.status(401).json({ error: 'Invalid session' });
      return;
    }
    // `sessions.operated_by_user_id` is a plain text id, NULL for an ordinary
    // personal session. That NULL is the whole distinction between a delegated
    // (`account:act_as`) entry and a personal one, so it is mapped to `undefined`
    // and the key is then OMITTED below rather than sent as an empty value.
    const operatedByUserId = sessionDoc.operatedByUserId ?? undefined;

    const { state, changed } = await deviceSessionService.addAccount(session.deviceId, {
      accountId,
      sessionId: session.sessionId,
      ...(operatedByUserId ? { operatedByUserId } : {}),
    });
    // An idempotent re-register (reload handoff) changes nothing — do not broadcast.
    if (changed) {
      broadcastDeviceState(state);
      // Also signal the added account's user across their other apps/devices.
      broadcastSessionAccountsChanged(accountId, state.revision, 'add');
    }
    res.json({ data: withoutActiveToken(state) });
  }),
);

router.post(
  '/switch',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const deviceId = resolveCallerDeviceId(req);
    const { accountId } = req.body ?? {};
    if (!deviceId) {
      res.status(401).json({ error: 'No device' });
      return;
    }
    if (!accountId) {
      res.status(400).json({ error: 'accountId required' });
      return;
    }
    const outcome = await deviceSessionService.switchActive(deviceId, accountId);
    if (!outcome.ok) {
      if (outcome.reason === 'unauthorized') {
        // The target session was revoked; `switchActive` healed the device set by
        // removing the dead account. Broadcast the healed state so the device's
        // other tabs drop it too, then reject the switch.
        broadcastDeviceState(outcome.state);
        // The dropped account was revoked — signal its user to refetch.
        broadcastSessionAccountsChanged(accountId, outcome.state.revision, 'revoke');
        res.status(403).json({ error: 'Account not authorized' });
        return;
      }
      res.status(404).json({ error: 'Account not on this device' });
      return;
    }
    broadcastDeviceState(outcome.state);
    broadcastSessionAccountsChanged(accountId, outcome.state.revision, 'switch');
    res.json({ data: withoutActiveToken(outcome.state) });
  }),
);

/**
 * POST /session/device/signout
 *
 * The four `/signout` shapes, and why they are four.
 *
 * `docs/auth/principals-and-account-contexts.md` states five distinct meanings
 * of "sign out"; conflating any two of them is a bug. This route serves
 * meanings 2, 3 and 4:
 *
 *  - `{ contextId }`   — remove ONE `principal → account` pair. Never the
 *                        account across the device: the same organization
 *                        reached through a second person is a different
 *                        session, a different audit actor and a different
 *                        revocation path, and it stays.
 *  - `{ principalId }` — remove ONE PERSON and every context they reach, and
 *                        NOBODY ELSE'S — including when another principal
 *                        independently operates the same account.
 *  - `{ accountId }`   — the FLAT compatibility meaning: that account, however
 *                        it is reached, plus the operator cascade. Unchanged.
 *  - `{ all: true }`   — the whole device, every holder's credential included.
 *
 * The device is the browser's ONE shared DeviceSession (ADR 0029 D2), so every
 * removal applies to every official app on it at once: the `session_state`
 * broadcast below reaches them all. Holder credentials survive while any
 * account remains, and are all revoked when none does.
 *
 * The first two elect a replacement active context in the documented order
 * (same principal's personal, then another of that principal's, then the next
 * principal's personal, then none).
 */
router.post(
  '/signout',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const deviceId = resolveCallerDeviceId(req);
    if (!deviceId) {
      res.status(401).json({ error: 'No device' });
      return;
    }
    const { accountId, all, contextId, principalId } = req.body ?? {};

    if (typeof contextId === 'string' || typeof principalId === 'string') {
      if (typeof contextId === 'string' && typeof principalId === 'string') {
        res.status(400).json({ error: 'contextId and principalId are different operations' });
        return;
      }
      const outcome =
        typeof contextId === 'string'
          ? await deviceSessionService.removeContext(deviceId, contextId)
          : await deviceSessionService.removePrincipal(deviceId, String(principalId));
      if (!outcome.ok) {
        res.status(404).json({ error: 'Not on this device' });
        return;
      }
      broadcastDeviceState(outcome.state);
      broadcastSessionAccountsChanged(outcome.removedAccountIds, outcome.state.revision, 'signout');
      res.json({ data: { directory: outcome.directory, ...withoutActiveToken(outcome.state) } });
      return;
    }

    const target = all === true ? { all: true as const } : accountId ? { accountId } : null;
    if (!target) {
      res.status(400).json({ error: 'accountId, contextId, principalId or all required' });
      return;
    }
    // Capture the account set BEFORE signout so we can signal every user actually
    // removed — this covers `all`, a single account, AND the operator-cascade
    // (signing out an operator removes their managed accounts too).
    const before = await deviceSessionService.getState(deviceId);
    const state = await deviceSessionService.signout(deviceId, target);
    broadcastDeviceState(state);
    const remaining = new Set(state.accounts.map((a) => a.accountId));
    const removedUserIds = before.accounts
      .map((a) => a.accountId)
      .filter((id) => !remaining.has(id));
    broadcastSessionAccountsChanged(removedUserIds, state.revision, 'signout');
    res.json({ data: withoutActiveToken(state) });
  }),
);

export default router;
