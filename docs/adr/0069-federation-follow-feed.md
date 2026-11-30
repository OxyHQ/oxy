# ADR 0069 — The federation connector reads a follow feed that names no account

- Status: accepted
- Date: 2026-11-30
- Decision: the owner, 2026-11-30: a read-only feed for Mention's backend task,
  naming no account, to mirror local-follows-remote edges to the other network.
  Everything else in this record is how that is built, not part of that decision.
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

3. **Only the federation connector.** The caller is the attested workload of
   Mention's backend task: the application of the live row its token names is
   `MENTION_APPLICATION_ID`, proof `workload`, authority `first_party`, and the
   workload identity is the backend task's
   (`MENTION_TASK_WORKLOAD_IDENTITY.credentialId`, derived from its task role)
   (`middleware/federationConnectorWorkload.ts`). Every other workload bound to
   Mention's application (its public MCP server among them), a customer
   credential of that application, another own service and a session are
   refused. There is no scope, consent, `actsForPeople` declaration or requester
   that opens it. The request budget is spent only after this check.

4. **What it may disclose.** Only what the remote half needs. The feed and the
   edge walk carry a follow of a remote account by an account here; the feed also
   carries one whose target account no longer exists. Follows between accounts
   here and follows a remote server reported to Oxy are never in the walk and,
   while both accounts exist, never in the feed, so nothing is echoed back.

   A state names what the target is now, judged over its whole identity group,
   and answers no more than that kind calls for:

   | `target.kind` | Identity group holds | Answered, for a follower that is not remote |
   |---|---|---|
   | `remote` | remote accounts only | `following`, `blocked`, both statuses, the group's ids and actors |
   | `moved` | a remote account and an Oxy one (a verified Move) | `following` of the remote accounts only, their ids (and the requested one) and actors; `blocked` `false`, statuses `null` |
   | `local` | no remote account | nothing: `following` and `blocked` `false`, statuses `null`, no actors, only the requested id |
   | `deleted` | no account (deleted, or never one) | nothing, as `local` |

   A remote follower is answered as `local` is, whatever the target (`kind`
   still says what the target is, `follower.federated` is `true`). `following`
   counts follows of the group's remote accounts only, so a follow between two
   accounts here is never answered, the destination of a Move included, and it
   never counts a remote account's own follows as the follower's.

## What the connector owes each state

A change only says which pair to read. For a pair whose `follower.federated` is
`true` it does nothing. Otherwise:

- send a Follow only when `following` is `true`, `target.kind` is `remote` and
  `blocked` is `false` (`follower.status` says whether the account is still one
  to speak for);
- `deleted`: send the Undo for every remote follow still held for the follower
  and that target id. No actor is answered, so it matches on what it stored;
- `moved`: never send a Follow, even when `following` is `true` (a follow still
  held on the old remote account);
- `remote`, `moved` or `local` with `following: false`: send the Undo for what is
  held for the follower and any of the target's `userIds` or `actors`.

`deleted` and `moved` are different answers on purpose: a deleted target is still
owed its Undo, and a moved one must never be followed again.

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
- The workload check names one task role. Moving Mention's backend to another
  role needs this repository to name it first, or the connector is refused.
- A follow command that changes the graph must write its event. Adding an edge
  over a relationship already there, and removing an edge that has no
  relationship, write one too.
- `after` is required, but any cursor is honoured: an older one replays whatever
  the log still holds. Leaving it out is refused; replaying is not prevented.
- A deleted account leaves nothing to say whether it was remote, so a removal of
  a follow of a deleted account here is in the feed too, naming the two ids.
- A Move takes the follows to the account here, so a `moved` target normally
  answers `following: false` and what is held for the old actor is owed its Undo.

## Changes the feed can miss

Comparing the edge walk and the states with the connector's own follows is what
finds these:

- **Late commits.** The persistable cursor stays 60 s behind. An event whose
  transaction commits later than that after the event was written (the window
  also absorbs clock skew between API tasks) can be behind a cursor already
  persisted, and the feed never answers it. A very large account Move is the
  likeliest to run that long.
- **Identity convergence** (`externalIdentityRegistry.service.ts`) moves edges
  without events.
- The account graph purge removes edges that have no relationship without
  events.
