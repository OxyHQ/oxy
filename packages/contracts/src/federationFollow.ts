/**
 * The follow feed of the federation connector (Oxy ADR 0069): what Mention reads
 * to keep the follow each remote network holds in step with Oxy's follow graph.
 * Only Mention's own attested workload is answered.
 */

import { z } from 'zod';
import { integerCheck } from './numberChecks';
import { utf16MaxLength, utf16MinLength } from './stringChecks';

/** Changes one page of the feed scans, at most. */
export const FEDERATION_FOLLOW_CHANGES_MAX_LIMIT = 200;
/** Pairs one state read answers, at most. */
export const FEDERATION_FOLLOW_STATES_MAX_PAIRS = 100;
/** Edges one page of the edge walk scans, at most. */
export const FEDERATION_FOLLOW_EDGES_MAX_LIMIT = 1000;
/** `after` value that asks for the current end of the feed instead of a page. */
export const FEDERATION_FOLLOW_CHANGES_HEAD = 'head';

const id = z.string().check(utf16MinLength(1)).check(utf16MaxLength(128));

const pageLimit = (max: number) =>
  z.coerce.number().check(integerCheck()).min(1).max(max).optional();

export const federationFollowChangesQuerySchema = z.object({
  /**
   * A cursor this endpoint returned, or `head` to start at the current end.
   * Required, so leaving it out never starts a replay by accident. It is not a
   * limit on history: an old cursor is answered with everything after it that
   * the log still holds.
   */
  after: z.union([z.literal(FEDERATION_FOLLOW_CHANGES_HEAD), z.uuid()]),
  limit: pageLimit(FEDERATION_FOLLOW_CHANGES_MAX_LIMIT),
});

export const federationFollowChangeSchema = z.object({
  /** The follow event's id; stable across reads, so a consumer may dedupe on it. */
  id,
  type: z.enum(['follow.created', 'follow.removed']),
  cause: z.enum(['user_action', 'expired', 'reconciliation', 'migration']),
  followerId: id,
  targetId: id,
  occurredAt: z.iso.datetime(),
});

export const federationFollowChangesResponseSchema = z.object({
  /**
   * Changes of a local account's follow of a remote one (or of an account that no
   * longer exists), oldest first to the millisecond. Follows a remote server told
   * Oxy about are never here. Which way the change went says nothing about the
   * follow NOW: read it with `follow-states`.
   */
  changes: z.array(federationFollowChangeSchema),
  /** `after` for the next page of THIS pass. Never persist it. */
  nextCursor: id,
  /**
   * The furthest point a consumer may persist: nothing newer than the settle
   * window (60 s), so an event committed late is still read by the next pass.
   * It can be behind `after`; persist the later of this and the stored cursor.
   * An event that commits more than the window after its id was made can fall
   * behind a persisted cursor and never be answered: only comparing states over
   * the edge walk and the connector's own follows finds it.
   */
  safeCursor: id,
  /** Whether another page is waiting now. A page may hold no change and still say so. */
  hasMore: z.boolean(),
});

export const federationFollowPairSchema = z.object({ followerId: id, targetId: id });

export const federationFollowStatesRequestSchema = z.object({
  pairs: z.array(federationFollowPairSchema).min(1).max(FEDERATION_FOLLOW_STATES_MAX_PAIRS),
});

const accountStatus = z.enum(['active', 'archived', 'missing']);

export const federationFollowActorSchema = z.object({
  actorUri: z.string().check(utf16MinLength(1)),
  /**
   * The external account this actor is one transport of. Actors sharing it are
   * the same account; `null` for an actor Oxy holds only on the account row.
   */
  canonicalAcct: z.string().nullable(),
  /** How Oxy observed it (`activitypub`, `atproto`, `instagram-graph`); `null` with it. */
  protocol: z.string().nullable(),
});

/**
 * What the target of a pair is now, judged over its whole identity group.
 *
 * - `remote`: every account of the group is a remote one. The remote network
 *   mirrors `following`.
 * - `moved`: the group holds a remote account and an Oxy one (a verified Move).
 *   Never send a Follow, whatever `following` says. Only the remote accounts
 *   are answered about.
 * - `local`: the group holds no remote account. Nothing is owed to a remote
 *   network.
 * - `deleted`: Oxy holds no account with this id (deleted, or never one). A
 *   remote follow still held for it is owed its Undo.
 */
export const federationFollowTargetKindSchema = z.enum(['remote', 'moved', 'local', 'deleted']);

export const federationFollowStateSchema = z.object({
  followerId: id,
  targetId: id,
  /**
   * Whether an Oxy account of the follower's identity group follows a REMOTE
   * account of the target's group now; a follow of the account here that a
   * `moved` target moved to is not counted. Always `false` for a `local` or
   * `deleted` target and for a remote follower, whose follows are its own
   * network's.
   */
  following: z.boolean(),
  /**
   * A block between them, in either direction; a block does not remove a follow.
   * Answered for a `remote` target of a local follower only, the one case where a
   * Follow may be sent; `false` otherwise, which then says nothing about blocks.
   */
  blocked: z.boolean(),
  follower: z.object({
    /**
     * `null` unless the target is `remote` and the follower is not itself remote:
     * not answered for this pair.
     */
    status: accountStatus.nullable(),
    /** A remote account: its follows come from its own network and are never sent back. */
    federated: z.boolean(),
  }),
  target: z.object({
    kind: federationFollowTargetKindSchema,
    /** `null` when not answered for this pair, as `follower.status`. */
    status: accountStatus.nullable(),
    /**
     * The requested id and every remote account equivalent to it, redirected ones
     * included; never an account here that was not asked about. Only the
     * requested id when nothing else is answered for this pair.
     */
    userIds: z.array(id),
    /**
     * The actor those remote accounts' profile is served with; `null` when Oxy
     * holds none, or when not answered for this pair.
     */
    primaryActorUri: z.string().nullable(),
    /** Every actor of those remote accounts; empty when not answered for this pair. */
    actors: z.array(federationFollowActorSchema),
  }),
});

export const federationFollowStatesResponseSchema = z.object({
  /** One state per requested pair, in request order. */
  states: z.array(federationFollowStateSchema),
});

export const federationFollowEdgesQuerySchema = z.object({
  /** A `nextCursor` this endpoint returned; absent starts the walk. */
  after: id.optional(),
  limit: pageLimit(FEDERATION_FOLLOW_EDGES_MAX_LIMIT),
});

export const federationFollowEdgesResponseSchema = z.object({
  /** Follows of a remote account by a local one that this page of the walk holds. */
  edges: z.array(z.object({ followerId: id, targetId: id, createdAt: z.iso.datetime() })),
  /** `null` once the walk is over. A page may hold no edge and still continue. */
  nextCursor: id.nullable(),
});

export type FederationFollowChange = z.infer<typeof federationFollowChangeSchema>;
export type FederationFollowChangesResponse = z.infer<typeof federationFollowChangesResponseSchema>;
export type FederationFollowPair = z.infer<typeof federationFollowPairSchema>;
export type FederationFollowTargetKind = z.infer<typeof federationFollowTargetKindSchema>;
export type FederationFollowState = z.infer<typeof federationFollowStateSchema>;
export type FederationFollowStatesResponse = z.infer<typeof federationFollowStatesResponseSchema>;
export type FederationFollowEdgesResponse = z.infer<typeof federationFollowEdgesResponseSchema>;
