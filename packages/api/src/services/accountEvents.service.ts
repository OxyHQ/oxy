/**
 * Account events for relying parties (OxyHQ/Mention#1169).
 *
 * When a person deletes their Oxy account, every application that may hold
 * their data has to hear about it and erase. This module records the event in
 * the deletion's own transaction, signs it as a Security Event Token, and serves
 * the pull feed. Delivery lives in `accountEventWebhook.worker.ts`. The design,
 * contract and verification recipe are in `docs/identity/account-events.md`.
 */

import type { AppProfileField } from '@oxy.so/contracts';
import { and, asc, eq, gt, inArray, lt, sql } from '@oxy.so/db/drizzle';
import { getDb, type DatabaseOrTransaction, type Transaction } from '../config/postgres';
import { signServiceTokenEd25519 } from '../config/serviceTokenSigning';
import {
  accountEventDeliveries,
  accountEvents,
  type AccountEventType,
} from '../db/schema/accountEvents';
import { appGrants } from '../db/schema/appGrants';
import { applications } from '../db/schema/applications';
import { sessions } from '../db/schema/sessions';

/** The `iss` every Oxy-signed token carries (the service-token issuer). */
export const ACCOUNT_EVENT_ISSUER = 'oxy-auth';

/** The SET `events` member for an account deletion. */
export const ACCOUNT_DELETED_EVENT_URI = 'https://oxy.so/events/account.deleted';

/**
 * The SET `events` member for a profile change: the profile an application shows
 * for a person changed in some presentation fields (OxyHQ/oxy#2602).
 */
export const PROFILE_UPDATED_EVENT_URI = 'https://oxy.so/events/profile.updated';

/**
 * Applications that hear about every account deletion regardless of history.
 * First-party, internal and system applications serve every Oxy account without
 * a per-user grant (a first-party sign-in does not always record which app a
 * session belongs to), so a history test would miss exactly the apps most
 * likely to hold data — Mention among them. Third-party applications hear only
 * about people who granted them access or signed in to them: telling an app
 * that some stranger deleted their account would disclose the stranger.
 */
const ALWAYS_NOTIFIED_APPLICATION_TYPES = ['first_party', 'internal', 'system'] as const;

/**
 * Events younger than this are not served by the pull feed. Event ids are
 * uuidv7, ordered by creation time, but a transaction that began earlier can
 * commit later; a consumer that advanced its cursor past an id before an older
 * one committed would skip it forever. Holding back the tail by far longer than
 * any deletion transaction runs closes that window.
 */
export const ACCOUNT_EVENT_FEED_SETTLE_MS = 30_000;

export const ACCOUNT_EVENT_FEED_MAX_LIMIT = 200;

export interface RecordedAccountEvent {
  eventId: string;
  recipients: number;
}

/**
 * Record that `userId` deleted their account, with one delivery row per
 * recipient application. MUST run inside the transaction that deletes or
 * archives the account, and BEFORE the `users` row is removed: the recipient
 * query reads the account's grants and sessions, which cascade with it.
 */
export async function recordAccountDeletedEvent(
  tx: Transaction,
  input: { userId: string; username: string | null; retained: boolean },
): Promise<RecordedAccountEvent> {
  const [event] = await tx
    .insert(accountEvents)
    .values({
      type: 'account.deleted',
      userId: input.userId,
      username: input.username,
      retained: input.retained,
    })
    .returning({ id: accountEvents.id });
  if (!event) throw new Error('account event insert returned no row');

  const typeList = sql.join(
    ALWAYS_NOTIFIED_APPLICATION_TYPES.map((type) => sql`${type}`),
    sql`, `,
  );
  const recipients = await tx
    .select({ id: applications.id })
    .from(applications)
    .where(
      and(
        eq(applications.status, 'active'),
        sql`(
          ${applications.type} in (${typeList})
          or exists (
            select 1 from ${appGrants}
            where ${appGrants.applicationId} = ${applications.id}
              and ${appGrants.userId} = ${input.userId}
          )
          or exists (
            select 1 from ${sessions}
            where ${sessions.userId} = ${input.userId}
              and ${sessions.applicationId} = ${applications.id}
          )
        )`,
      ),
    );
  if (recipients.length > 0) {
    await tx
      .insert(accountEventDeliveries)
      .values(
        recipients.map((application) => ({ eventId: event.id, applicationId: application.id })),
      );
  }

  return { eventId: event.id, recipients: recipients.length };
}

/**
 * One `profile.updated` event for ONE application: `fields` are the fields whose
 * EFFECTIVE value changed for it. Each target gets its own event row so a row can
 * never name a field of, or a relationship with, any other application.
 */
export interface ProfileUpdatedTarget {
  applicationId: string;
  fields: readonly AppProfileField[];
}

/**
 * Record `profile.updated` events for `userId`, one event row and one delivery row
 * per target, addressed to that application alone. Targets with no fields are
 * skipped (nothing changed for them). Returns the ids it created, in target order.
 *
 * Unlike a deletion this is recorded AFTER the profile write committed, by a
 * best-effort caller (`appProfileEvents.service.ts`), so it opens its own
 * transaction (a savepoint inside a caller's): every event row and its delivery
 * row commit together or not at all. The row carries no username, no values and no other
 * application. It is addressed only to applications that already know the account.
 */
export async function recordProfileUpdatedEvents(
  db: DatabaseOrTransaction,
  input: { userId: string; targets: readonly ProfileUpdatedTarget[] },
): Promise<RecordedAccountEvent[]> {
  const targets = input.targets.filter((target) => target.fields.length > 0);
  if (targets.length === 0) return [];
  const write = async (tx: Transaction): Promise<RecordedAccountEvent[]> => {
    const recorded: RecordedAccountEvent[] = [];
    for (const target of targets) {
      const [event] = await tx
        .insert(accountEvents)
        .values({
          type: 'profile.updated',
          userId: input.userId,
          username: null,
          retained: false,
          fields: [...new Set(target.fields)],
        })
        .returning({ id: accountEvents.id });
      if (!event) throw new Error('account event insert returned no row');
      await tx
        .insert(accountEventDeliveries)
        .values({ eventId: event.id, applicationId: target.applicationId });
      recorded.push({ eventId: event.id, recipients: 1 });
    }
    return recorded;
  };
  return db.transaction(write);
}

export interface AccountEventForToken {
  id: string;
  type: AccountEventType;
  userId: string;
  username: string | null;
  retained: boolean;
  /** `profile.updated` only: the fields that changed for the addressed application. */
  fields: readonly string[] | null;
  createdAt: Date;
}

/** Thrown when Oxy has no Ed25519 signing key bound and cannot sign an event. */
export class AccountEventSigningUnavailableError extends Error {
  constructor() {
    super('Oxy has no Ed25519 signing key configured; account events cannot be signed');
    this.name = 'AccountEventSigningUnavailableError';
  }
}

/**
 * The SET `events` object for one event: exactly one member, by type. A
 * `profile.updated` member is `{ userId, fields, occurredAt }` and nothing else:
 * no username, no values, no other application.
 */
function accountEventMember(event: AccountEventForToken): Record<string, object> {
  if (event.type === 'profile.updated') {
    if (!event.fields || event.fields.length === 0) {
      throw new Error(`profile.updated event ${event.id} names no fields`);
    }
    return {
      [PROFILE_UPDATED_EVENT_URI]: {
        userId: event.userId,
        fields: [...event.fields],
        occurredAt: event.createdAt.toISOString(),
      },
    };
  }
  return {
    [ACCOUNT_DELETED_EVENT_URI]: {
      userId: event.userId,
      username: event.username,
      occurredAt: event.createdAt.toISOString(),
      retained: event.retained,
    },
  };
}

/**
 * The Security Event Token for one event, addressed to one application. `aud`
 * is the receiving application id, so a token captured from one relying party
 * cannot be replayed at another.
 */
export function signAccountEventToken(event: AccountEventForToken, applicationId: string): string {
  const token = signServiceTokenEd25519(
    {
      iss: ACCOUNT_EVENT_ISSUER,
      aud: applicationId,
      iat: Math.floor(event.createdAt.getTime() / 1000),
      jti: event.id,
      events: accountEventMember(event),
    },
    'secevent+jwt',
  );
  if (!token) throw new AccountEventSigningUnavailableError();
  return token;
}

export interface AccountDeletedFeedItem {
  eventId: string;
  type: 'account.deleted';
  userId: string;
  username: string | null;
  occurredAt: string;
  retained: boolean;
  token: string;
}

export interface ProfileUpdatedFeedItem {
  eventId: string;
  type: 'profile.updated';
  userId: string;
  fields: string[];
  occurredAt: string;
  token: string;
}

export type AccountEventFeedItem = AccountDeletedFeedItem | ProfileUpdatedFeedItem;

/**
 * What the pull feed serves when the caller names no `types`: deletions only, the
 * original contract. A consumer written before `profile.updated` existed (its
 * verifier throws on an unknown event) must never be handed one it cannot parse.
 */
export const DEFAULT_ACCOUNT_EVENT_FEED_TYPES: readonly AccountEventType[] = ['account.deleted'];

export interface AccountEventFeedPage {
  events: AccountEventFeedItem[];
  nextCursor: string | null;
}

/**
 * One page of the pull feed: events addressed to `applicationId`, after the
 * `after` cursor (an event id), oldest first, excluding the unsettled tail.
 */
export async function listAccountEventsForApplication(
  applicationId: string,
  options: {
    after?: string;
    limit?: number;
    now?: Date;
    types?: readonly AccountEventType[];
  } = {},
): Promise<AccountEventFeedPage> {
  const limit = Math.min(Math.max(options.limit ?? 100, 1), ACCOUNT_EVENT_FEED_MAX_LIMIT);
  const settledBefore = new Date(
    (options.now ?? new Date()).getTime() - ACCOUNT_EVENT_FEED_SETTLE_MS,
  );
  const types =
    options.types && options.types.length > 0 ? options.types : DEFAULT_ACCOUNT_EVENT_FEED_TYPES;
  const rows = await getDb()
    .select({
      id: accountEvents.id,
      type: accountEvents.type,
      userId: accountEvents.userId,
      username: accountEvents.username,
      retained: accountEvents.retained,
      fields: accountEvents.fields,
      createdAt: accountEvents.createdAt,
    })
    .from(accountEventDeliveries)
    .innerJoin(accountEvents, eq(accountEvents.id, accountEventDeliveries.eventId))
    .where(
      and(
        eq(accountEventDeliveries.applicationId, applicationId),
        inArray(accountEvents.type, [...types]),
        lt(accountEvents.createdAt, settledBefore),
        options.after ? gt(accountEventDeliveries.eventId, options.after) : undefined,
      ),
    )
    .orderBy(asc(accountEventDeliveries.eventId))
    .limit(limit);

  const events = rows.map((row): AccountEventFeedItem => {
    const token = signAccountEventToken(row, applicationId);
    if (row.type === 'profile.updated') {
      return {
        eventId: row.id,
        type: 'profile.updated',
        userId: row.userId,
        fields: [...(row.fields ?? [])],
        occurredAt: row.createdAt.toISOString(),
        token,
      };
    }
    return {
      eventId: row.id,
      type: 'account.deleted',
      userId: row.userId,
      username: row.username,
      occurredAt: row.createdAt.toISOString(),
      retained: row.retained,
      token,
    };
  });
  return {
    events,
    nextCursor: events.at(-1)?.eventId ?? options.after ?? null,
  };
}
