# ADR 0069 — The federation connector reads a follow feed that names no account

- Status: accepted
- Date: 2026-11-30
- Decision: the owner, 2026-11-30: following an account of another network from
  any surface reaches that network, with one owner for it; Mention asks Oxy what
  changed, and the one read it needs for that is its alone.
- Amends: [0066](0066-first-party-services-act-for-people-without-permissions.md),
  decision 4, with the one exception below to "a service token naming no account
  acts as the service, which reaches nobody's data".

## Context

Oxy owns the follow graph. Mention is the one component that talks to other
networks, and holds the remote half of a follow (an ActivityPub `Follow`, a
Bluesky subscription). Nothing told Mention when the graph changed: each control
that followed an account had to remember to tell it. Some did. Lists,
suggestions, SDK screens and every other Oxy app did not, so the two halves
disagreed.

Oxy already records every change in `follow_events`, in the transaction that
makes it. The outbox worker that reads that table is off and its handlers only
observe.

## Decision

1. **Mention pulls.** Three reads under `/federation`:
   `follow-changes` (which pairs changed, from a cursor), `follow-states` (what is
   true of pairs now) and `follow-edges` (every local follow of a remote account,
   to count disagreements). The consumer converges on the state and never applies
   a change as an instruction. No push, no delivery table, no outbox worker.

2. **Read only.** The feed marks, claims and deletes nothing, and ignores what the
   worker has processed. Its cursor is the consumer's.

3. **Only the federation connector.** The caller is Mention's own attested
   workload: the application of the live row its token names is
   `MENTION_APPLICATION_ID`, proof `workload`, authority `first_party`
   (`middleware/federationConnectorWorkload.ts`). Another own service, a customer
   credential of Mention's application and a session are refused. There is no
   scope, consent, `actsForPeople` declaration or requester that opens it.

4. **What it may disclose.** Only what the remote half needs: a follow of a remote
   account (or of an account that no longer exists) by an account here, the pair's
   current follow and block state, both accounts' status, and the target's actors.
   Follows between local accounts and follows a remote server reported to Oxy are
   never in the feed or the walk, so nothing is echoed back.

## Why not `actingFor`

Reading each follower's edge on Mention's declared `oxy:follows` read (0066) is
refused for supervised accounts and needs the operating person for an account
they run. Those accounts' unfollows would then never reach the other network. The
facts read here are ones Mention must act on for every account it federates, as
account events are (`docs/identity/account-events.md`), which also name no
requester.

## Consequences

- A change reaches the other network some seconds later, when Mention next reads.
- `follow_events` now has a reader that depends on its history: any retention
  added to it must exceed the longest outage Mention is allowed to have.
- A follow command that changes the graph must write its event; removing an edge
  that has no relationship writes one too.
- Identity convergence (`externalIdentityRegistry.service.ts`) still moves edges
  without events. Only the edge walk sees what it changes.
