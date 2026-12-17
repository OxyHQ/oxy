/**
 * Signing in and creating an account, mounted under `/auth`:
 *
 *  - `POST /signin/email/start`    `{ identifier, device? }` → `{ requestId, requestSecret, expiresAt }`
 *  - `POST /signin/email/confirm`  `{ requestId, requestSecret, code, device? }` → session | second factor | choose account
 *  - `POST /signin/email/link`     auth.oxy.so: `{ token, device }` → `{ approved: true }`
 *  - `POST /signin/email/collect`  `{ requestId, requestSecret, device? }` → pending | session | second factor | choose account
 *  - `POST /signin/email/choose`   `{ requestId, requestSecret, userId, device? }` → session | second factor
 *  - `POST /signin/password`       `{ identifier, password, device?, platformClient? }` → session | second factor
 *  - `POST /signin/second-factor`  `{ challengeId, code, device?, platformClient? }` → session
 *
 * `platformClient` is a platform's own sign-in (ADR 0058,
 * `services/platformClient.service.ts`): decided before anything else, and
 * when honoured the device credential returned is a platform credential.
 *  - `POST /signup`                `{ username, email, emailTicket, device? }` → session
 *
 * Only official Oxy apps and auth.oxy.so may call them (`requireOfficialOrigin`;
 * the link, auth.oxy.so only). Every limiter is keyed by the HASHED IP
 * (`hashedIpKey`); no IP is ever stored. Nothing here says whether an account
 * exists: an unknown identifier gets the same answer, the same work and the
 * same lockout as a known one. Codes, secrets and passwords are never logged.
 */
import { Router, type Request, type Response } from 'express';
import { and, count, eq, isNull, sql } from '@oxy.so/db/drizzle';
import {
  EMAIL_ACCOUNTS_MAX,
  SIGN_IN_ERROR_CODES,
  emailSignInChooseRequestSchema,
  emailSignInCollectRequestSchema,
  emailSignInConfirmRequestSchema,
  emailSignInLinkRequestSchema,
  emailSignInStartRequestSchema,
  passwordSignInRequestSchema,
  secondFactorSignInRequestSchema,
  signUpRequestSchema,
  type EmailSignInChooseRequest,
  type EmailSignInCollectRequest,
  type EmailSignInConfirmRequest,
  type EmailSignInLinkRequest,
  type EmailSignInStartRequest,
  type PasswordSignInRequest,
  type SecondFactorSignInRequest,
  type SignUpRequest,
} from '@oxy.so/contracts';
import { getDb } from '../config/postgres';
import { users } from '../db/schema/users';
import { requireAuthWebOrigin, requireOfficialOrigin } from '../middleware/officialOrigin';
import { rateLimit } from '../middleware/rateLimiter';
import { validate } from '../middleware/validate';
import { spendSignupTicket } from '../services/accountEmail.service';
import type { AccountRow } from '../services/account.service';
import {
  UsernameTakenError,
  canonicalUsername,
  createPersonalAccount,
  welcomeNewAccount,
} from '../services/accountCreation.service';
import {
  approveEmailSignInLink,
  chooseEmailSignInAccount,
  collectEmailSignIn,
  confirmEmailSignIn,
  startEmailSignIn,
} from '../services/emailSignIn.service';
import { clearFailures, reserveAttempt } from '../services/loginLockout.service';
import { readPasswordHash, verifyPasswordOrDummy } from '../services/password.service';
import {
  resolvePlatformClient,
  type ResolvedPlatformClient,
} from '../services/platformClient.service';
import { PASSWORD_LOCKOUT_SCOPE, identifierLockoutKey } from '../services/reauth.service';
import {
  completeFirstFactor,
  completeSecondFactor,
  mintSignInSession,
} from '../services/signInSession.service';
import { asyncHandler } from '../utils/asyncHandler';
import { ApiError, RateLimitedError } from '../utils/error';
import { hashEmail } from '../utils/contactHash';
import { hashedIpKey } from '../utils/ipKey';
import { normalizeSignInIdentifier } from '../utils/signInIdentifier';

const router = Router();

function ipLimiter(name: string, windowMs: number, max: number) {
  return rateLimit({
    prefix: `rl:auth:signin:${name}:`,
    windowMs,
    max,
    message: 'Too many attempts. Please try again later.',
    keyGenerator: (req: Request): string => `auth:signin:${name}:ip:${hashedIpKey(req)}`,
  });
}

const HOUR = 60 * 60 * 1000;
const startLimiter = ipLimiter('email-start', HOUR, 20);
const confirmLimiter = ipLimiter('email-confirm', HOUR, 60);
const linkLimiter = ipLimiter('email-link', HOUR, 30);
/** The dialog polls every 2 s for the link's 15 minutes. */
const collectLimiter = ipLimiter('email-collect', HOUR, 1200);
const chooseLimiter = ipLimiter('email-choose', HOUR, 60);
const passwordLimiter = ipLimiter('password', 15 * 60 * 1000, 30);
const secondFactorLimiter = ipLimiter('second-factor', 15 * 60 * 1000, 30);
const signupLimiter = ipLimiter('signup', HOUR, 10);

function envelopeOf(
  body: {
    deviceName?: string;
    deviceFingerprint?: string;
    device?: { deviceId: string; deviceSecret: string };
  },
  platformClient: ResolvedPlatformClient | null = null,
) {
  return {
    ...(body.deviceName ? { deviceName: body.deviceName } : {}),
    ...(body.deviceFingerprint ? { deviceFingerprint: body.deviceFingerprint } : {}),
    ...(body.device ? { device: body.device } : {}),
    ...(platformClient ? { platformClient } : {}),
  };
}

router.post(
  '/signin/email/start',
  requireOfficialOrigin,
  startLimiter,
  validate({ body: emailSignInStartRequestSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    res
      .status(200)
      .json(await startEmailSignIn(req.body as EmailSignInStartRequest, hashedIpKey(req)));
  }),
);

router.post(
  '/signin/email/confirm',
  requireOfficialOrigin,
  confirmLimiter,
  validate({ body: emailSignInConfirmRequestSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as EmailSignInConfirmRequest;
    const outcome = await confirmEmailSignIn({ ...body, requesterKey: hashedIpKey(req) });
    if ('choice' in outcome) {
      res.status(200).json(outcome.choice);
      return;
    }
    res.status(200).json(await completeFirstFactor(req, outcome.userId, envelopeOf(body)));
  }),
);

router.post(
  '/signin/email/link',
  requireAuthWebOrigin,
  linkLimiter,
  validate({ body: emailSignInLinkRequestSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    await approveEmailSignInLink(req.body as EmailSignInLinkRequest);
    res.status(200).json({ approved: true });
  }),
);

router.post(
  '/signin/email/collect',
  requireOfficialOrigin,
  collectLimiter,
  validate({ body: emailSignInCollectRequestSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as EmailSignInCollectRequest;
    const outcome = await collectEmailSignIn(body);
    if ('status' in outcome) {
      res.status(200).json(outcome);
      return;
    }
    if ('choice' in outcome) {
      res.status(200).json(outcome.choice);
      return;
    }
    res.status(200).json(await completeFirstFactor(req, outcome.userId, envelopeOf(body)));
  }),
);

/** The account, of those a proven email holds, the person chose. */
router.post(
  '/signin/email/choose',
  requireOfficialOrigin,
  chooseLimiter,
  validate({ body: emailSignInChooseRequestSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as EmailSignInChooseRequest;
    const userId = await chooseEmailSignInAccount(body);
    res.status(200).json(await completeFirstFactor(req, userId, envelopeOf(body)));
  }),
);

/**
 * A personal, active account WITHOUT a Commons key the identifier names — the
 * only kind a password signs in. A Commons account signs in with Commons
 * (linking deleted its password); it is answered exactly like an unknown name.
 * So is an email holding several such accounts: which one the password is for
 * cannot be told, and the username can (the same one query runs either way).
 */
async function passwordAccount(identifier: string): Promise<string | null> {
  // The same normalisation the lockout key uses; outside it, no account (the
  // same one query still runs, against a value nothing matches).
  const normalized = normalizeSignInIdentifier(identifier);
  const lookup = normalized ?? '';
  const match = lookup.includes('@')
    ? sql`lower(btrim(${users.email})) = ${lookup}`
    : sql`lower(btrim(${users.username})) = ${lookup}`;
  const rows = await getDb()
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        match,
        eq(users.kind, 'personal'),
        eq(users.accountStatus, 'active'),
        isNull(users.publicKey),
      ),
    )
    .limit(2);
  return rows.length === 1 ? rows[0].id : null;
}

router.post(
  '/signin/password',
  requireOfficialOrigin,
  passwordLimiter,
  validate({ body: passwordSignInRequestSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as PasswordSignInRequest;
    // A platform's own sign-in (ADR 0058) is decided FIRST, from the request
    // and the registry alone: an unhonoured `platformClient` is the ordinary
    // invalid-request answer before any account lookup, lockout or hashing,
    // identical for every identifier.
    const platformClient = await resolvePlatformClient(req, body.platformClient);
    const userId = await passwordAccount(body.identifier);
    // Keyed by the identifier AS TYPED, whether or not it names an account,
    // so the lockout behaves identically for both and says nothing. The
    // attempt is reserved atomically BEFORE the check, so parallel guesses
    // share one budget. A locked identifier is answered before any hashing —
    // that depends only on the identifier's own count, never on whether an
    // account exists, and a flood of locked guesses costs no scrypt work.
    // Below the cap the same query and the same scrypt work run whether or
    // not there is an account or a password, so the time says nothing either.
    const key = identifierLockoutKey(body.identifier);
    const reservation = await reserveAttempt({ scope: PASSWORD_LOCKOUT_SCOPE, identifier: key });
    if (reservation.locked) {
      throw new RateLimitedError('Too many wrong attempts. Try again later.', {
        code: SIGN_IN_ERROR_CODES.locked,
        retryAfterSeconds: reservation.retryAfterSeconds,
      });
    }
    const stored = await readPasswordHash(userId ?? '00000000-0000-0000-0000-000000000000');
    const ok = await verifyPasswordOrDummy(body.password, userId ? stored : null);
    if (!ok || !userId) {
      throw new ApiError(
        401,
        'That username, email or password is not right. When several accounts use this email, sign in with the username.',
        SIGN_IN_ERROR_CODES.invalidCredentials,
      );
    }
    await clearFailures({ scope: PASSWORD_LOCKOUT_SCOPE, identifier: key });
    res.status(200).json(await completeFirstFactor(req, userId, envelopeOf(body, platformClient)));
  }),
);

router.post(
  '/signin/second-factor',
  requireOfficialOrigin,
  secondFactorLimiter,
  validate({ body: secondFactorSignInRequestSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as SecondFactorSignInRequest;
    const platformClient = await resolvePlatformClient(req, body.platformClient);
    res.status(200).json(
      await completeSecondFactor(req, {
        challengeId: body.challengeId,
        code: body.code,
        ...envelopeOf(body, platformClient),
      }),
    );
  }),
);

/**
 * A new account: the username, and the email its `signup` ticket confirmed.
 * No key and no password — those (and an authenticator) are added later from the account's
 * settings. The ticket is spent in the transaction that creates the account,
 * so a failed creation leaves it usable.
 */
router.post(
  '/signup',
  requireOfficialOrigin,
  signupLimiter,
  validate({ body: signUpRequestSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as SignUpRequest;
    const username = canonicalUsername(body.username, 'personal');

    let account: AccountRow;
    try {
      account = await getDb().transaction(async (tx) => {
        await spendSignupTicket(tx, body.emailTicket, body.email);
        // One address holds at most EMAIL_ACCOUNTS_MAX accounts. Serialised per
        // address, so two sign-ups cannot both see room for one more.
        const emailHash = hashEmail(body.email);
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${emailHash}, 0))`);
        const [held] = await tx
          .select({ n: count() })
          .from(users)
          .where(eq(users.hashedEmail, emailHash));
        if ((held?.n ?? 0) >= EMAIL_ACCOUNTS_MAX) {
          throw new ApiError(
            409,
            'This email already holds as many accounts as it can.',
            SIGN_IN_ERROR_CODES.emailAccountsFull,
          );
        }
        return createPersonalAccount(
          tx,
          username,
          { email: body.email },
          {
            languages: body.languages,
            campaignAttribution: body.campaignAttribution,
            dateOfBirth: body.dateOfBirth,
          },
        );
      });
    } catch (error) {
      // The unique index decides, not a probe: losing the name to an earlier
      // account and losing a race for it are the same 409.
      if (error instanceof UsernameTakenError) {
        throw new ApiError(409, 'Username already taken', SIGN_IN_ERROR_CODES.usernameTaken);
      }
      throw error;
    }

    await welcomeNewAccount(account.id);

    res.status(200).json(await mintSignInSession(req, account, envelopeOf(body)));
  }),
);

export default router;
