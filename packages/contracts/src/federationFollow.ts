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
   * A cursor this endpoint returned, or `head`. Required: there is no way to ask
   * for the whole history, so a consumer cannot replay it by leaving it out.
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
   * window, so an event committed late is still read by the next pass. It can be
   * behind `after`; persist the later of this and the stored cursor.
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

export const federationFollowStateSchema = z.object({
  followerId: id,
  targetId: id,
  /** Whether the follow edge exists now, across every equivalent identity of both. */
  following: z.boolean(),
  /** A block between them, in either direction. A block does not remove a follow. */
  blocked: z.boolean(),
  follower: z.object({
    status: accountStatus,
    /** A remote account: its follows come from its own network and are never sent back. */
    federated: z.boolean(),
  }),
  target: z.object({
    status: accountStatus,
    /**
     * Every account in the target's identity group is a remote one. `false` once
     * the group holds an Oxy account (a verified Move), so nothing is owed to a
     * remote network.
     */
    federated: z.boolean(),
    /** The target and every account equivalent to it, redirected ones included. */
    userIds: z.array(id),
    /** The actor the target's profile is served with; `null` when Oxy holds none. */
    primaryActorUri: z.string().nullable(),
    /** Every actor of the identity group. */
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
export type FederationFollowState = z.infer<typeof federationFollowStateSchema>;
export type FederationFollowStatesResponse = z.infer<typeof federationFollowStatesResponseSchema>;
export type FederationFollowEdgesResponse = z.infer<typeof federationFollowEdgesResponseSchema>;
