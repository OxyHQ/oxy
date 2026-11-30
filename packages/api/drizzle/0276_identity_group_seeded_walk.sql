-- oxy:deploy-phase=pre
--
-- `external_identity_group_members` walks the graph FROM THE SEEDS instead of
-- deriving every proven link in the database on every call. Same signature,
-- same rows: both images call it the same way and get the same answer.
--
-- ## Why
--
-- The function (0161) is read on nearly every user read: the canonical id of a
-- profile, its external identities, the viewer relationship, users by id and
-- follow checks. `GET /profiles/username/:username` calls it three times, two
-- of them one after another. Its recursive step joined the members to `linked`,
-- a CTE of EVERY mutual, fresh claim pair and every verified Meta proof in the
-- database, on `linked.a = member OR linked.b = member`. Postgres cannot push a
-- member into that CTE through the `OR`, so each call rebuilt the whole edge set:
-- a scan of the `linked` claims, hash-joined to a sequential scan of
-- `external_identities` (~1M rows in production). The cost grew with the number
-- of claims in the database, not with the size of the group asked for.
--
-- Measured locally (Postgres 17; 1M users, 950k identities and actors, 25k
-- claims of which 15k linked, 200 Meta proofs), one plain seed:
--   before  ~300 ms, 74.7k + 8.5k buffers (Parallel Seq Scan on external_identities)
--   after   0.07 ms execution, 9 buffers (index probes from the seed only)
-- `GET /profiles/username/:username` end to end, same data: ~890 ms -> ~25 ms.
--
-- ## The rewrite, and why it returns the same rows
--
-- The recursive step now reads the neighbours of each member through a LATERAL
-- subquery, driven by the indexes the old body already joined through:
-- `external_identities_user_id_idx` from the member to its identities, the actor
-- by `external_identity_actors_canonical_acct_idx`, its claims by the claims
-- primary key `(actor_uri, target_acct)`, the target by its primary key, and the
-- reverse claim exactly as before. Every predicate of the old `linked` is kept
-- word for word.
--
-- * Claim links: the old step took `b` from an edge `(a, b)` with `a` the
--   member, and `a` from an edge with `b` the member. A claim edge is symmetric:
--   `(a, b)` needs claim C (a's actor names b's acct, a's and b's stable ids, a's
--   actor fresh) and its reverse R (b's actor names a's acct, the stable ids
--   swapped, b's actor fresh), both `linked`. R satisfies every condition of a
--   claim with C as ITS reverse, so `(b, a)` is an edge exactly when `(a, b)` is.
--   The neighbours through edges where the member is `b` are therefore the
--   neighbours through edges where it is `a`, and the step reads only those.
-- * Meta proofs are one-way (instagram -> threads), so both directions are read:
--   a proof whose instagram OR threads identity belongs to the member, and the
--   same `CASE` picks the other end (the threads side when the instagram side is
--   the member, as before).
-- * The first step (the seed, through its redirect) and the final `UNION` are
--   unchanged, so duplicates collapse the same way and the walk ends the same way.
--
-- Checked locally over 42,936 seeds (every account the synthetic graph touches,
-- 2,000 random ones, redirects into pairs, chains of 50 links joined to a Meta
-- pair, one-way claims, stale actors, an unknown id): the old and the new
-- function return the same 52,052 (root_id, user_id) rows, none more, none fewer.
-- `identityGroupEquivalence.test.ts` keeps the old body as its reference.
--
-- ## The plan cache
--
-- PL/pgSQL keeps the plan of its query for the life of the connection (the
-- reason for 0161). With the auto plan-cache mode Postgres keeps planning a
-- custom plan per call when the generic plan's estimate looks worse; for this
-- body it always does (the generic plan assumes a ten-element seed array), and
-- planning it costs ~3.5 ms locally against 0.07 ms of execution. The generic
-- plan is the right one for every seed count (one index probe chain per member),
-- so the function pins it: `SET plan_cache_mode = force_generic_plan`, which
-- applies only while the function runs. Locally, one plain seed through pgbench:
-- auto 3.6 ms per call, pinned 0.47 ms; the old body 324 ms.
--
-- ## Locks
--
-- CREATE OR REPLACE FUNCTION takes no lock on the tables its body names and
-- returns at once. A call already running finishes on the old body; the next
-- call compiles the new one.
CREATE OR REPLACE FUNCTION external_identity_group_members(seed_user_ids text[])
RETURNS TABLE (root_id text, user_id text)
LANGUAGE plpgsql STABLE
SET plan_cache_mode = force_generic_plan
AS $$
BEGIN
  RETURN QUERY
  WITH RECURSIVE members(member_root_id, member_user_id) AS (
    SELECT seed.id, coalesce(redirect.canonical_user_id, seed.id)
    FROM unnest(seed_user_ids) AS seed(id)
    LEFT JOIN canonical_user_redirects redirect ON redirect.user_id = seed.id
    UNION
    SELECT members.member_root_id, edge.linked_user_id
    FROM members CROSS JOIN LATERAL (
      SELECT target.user_id FROM external_identities source
      JOIN external_identity_actors actor ON actor.canonical_acct = source.canonical_acct
      JOIN external_identity_claims claim ON claim.actor_uri = actor.actor_uri
      JOIN external_identities target ON target.canonical_acct = claim.target_acct
      WHERE source.user_id = members.member_user_id
        AND claim.state = 'linked' AND claim.source_stable_id = source.stable_id
        AND claim.target_stable_id = target.stable_id AND actor.updated_at > now() - interval '7 days'
        AND EXISTS (SELECT 1 FROM external_identity_claims reverse
          JOIN external_identity_actors reverse_actor ON reverse_actor.actor_uri = reverse.actor_uri
          WHERE reverse_actor.canonical_acct = claim.target_acct AND reverse.target_acct = actor.canonical_acct
            AND reverse.source_stable_id = target.stable_id AND reverse.target_stable_id = source.stable_id
            AND reverse.state = 'linked' AND reverse_actor.updated_at > now() - interval '7 days')
      UNION ALL
      SELECT CASE WHEN instagram.user_id = members.member_user_id THEN threads.user_id ELSE instagram.user_id END
      FROM external_identities self
      JOIN external_identity_meta_proofs proof
        ON proof.instagram_acct = self.canonical_acct OR proof.threads_acct = self.canonical_acct
      JOIN external_identity_actors ig_actor ON ig_actor.actor_uri = proof.instagram_actor_uri
        AND ig_actor.canonical_acct = proof.instagram_acct
      JOIN external_identity_actors th_actor ON th_actor.actor_uri = proof.threads_actor_uri
        AND th_actor.canonical_acct = proof.threads_acct
      JOIN external_identities instagram ON instagram.canonical_acct = proof.instagram_acct
      JOIN external_identities threads ON threads.canonical_acct = proof.threads_acct
      WHERE self.user_id = members.member_user_id
        AND proof.state = 'verified' AND proof.revoked_at IS NULL AND proof.expires_at > now()
        AND proof.verified_at <= now() AND proof.method = 'meta-public-profile-v1'
        AND proof.policy_version = 'meta-profile-badges-2026-09-13-v1'
        AND (instagram.meta_proof_revoked_at IS NULL OR proof.verified_at > instagram.meta_proof_revoked_at)
        AND (threads.meta_proof_revoked_at IS NULL OR proof.verified_at > threads.meta_proof_revoked_at)
        AND instagram.stable_id = 'instagram:pk:' || proof.instagram_pk
        AND threads.stable_id = proof.threads_actor_uri
    ) edge(linked_user_id)
  )
  SELECT members.member_root_id, members.member_user_id FROM members;
END;
$$;
