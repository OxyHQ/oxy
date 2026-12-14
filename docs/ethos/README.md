# Ethos by Oxy — Oxy Trust & the Civic Engine

**Ethos** is the Oxy ecosystem's standing system: one Ethos per person, held by
Oxy and used by every Oxy app and service. It was called *Reputation* until
2026-12-14. The former names still work and are deprecated: `/reputation/*`
(answers carry `Deprecation` and a successor `Link`), the `reputation:*` scopes,
`oxy.reputation` and the `Reputation*` exports, the `reputation_attestation`
record type and the `app.oxy.reputation` collection of records already signed.

> The ethos ledger (transactions, balance, tiers, influence, reliability),
> crypto-owned ethos via Oxy-signed attestations, and the four civic phases:
> F2 real-life QR attestation + validator jury, F3 proof-of-personhood, F4
> verifiable credentials. The civic engine lives in
> `packages/api/src/services/civic/` + `routes/civic.ts`; the SDK surface is in
> `@oxy.so/core`; wire types in `@oxy.so/contracts/src/civic.ts`.
>
> Related: [Identity / Oxy ID](../identity/README.md) · [Nodes](../nodes/README.md) ·
> [Auth & session](../auth/README.md) · [Changelog](../CHANGELOG.md)

**What Ethos allows a person, and how apps read it:** [standing.md](standing.md); the
published formula for the minimum of extras: [dynamic-thresholds.md](dynamic-thresholds.md).

---

## 1. The core principle: users never self-award

Ethos is **earned through cryptographically signed attestations from
others**, never self-issued. The flow is always:

1. A user signs an attestation/vote/vouch **on-device** (a v2 signed record on
   *their own* chain).
2. A civic service evaluates rules / quorum and, if satisfied, calls
   `ethosService.award(...)` **in-process** with `emitAttestation: true`.
3. `attestation.service.ts` appends an **Oxy-signed `ethos_attestation`
   record onto the *subject's* chain** (`issuer = OXY_DID`, signed with
   `OXY_PRIVATE_KEY`, collection `app.oxy.ethos`, `rkey = txnId`).

So the *award authority* is the in-process `ethosService` (a single
chokepoint), the *provenance* is an Oxy signature anchored to the recipient's
hash chain, and the *trigger* is always a verified signature from a third party.

`ethosService` is also the single source of truth for the ledger itself.

---

## 2. The ethos ledger

Three Postgres tables back the ledger (`packages/api/src/db/schema/`):

- **`EthosTransaction`** (`ethos_transactions`) — the append-only ledger.
  `status` ∈ `active | disputed | reversed | voided` — **only `active` counts
  toward balance**. `category` ∈ `content | social | trust | moderation |
  physical | penalty | other`. `sourceActionId` gives idempotency.
- **`EthosBalance`** (`ethos_balances`) — a cached per-user snapshot:
  `total`, `positive`, `negative`, `breakdown`, `reliability`, `trustTier`,
  `influence`; recalculated on demand. Read back in **two views** — see
  [Who may read a balance](#who-may-read-a-balance).
- **`EthosDispute`** (`ethos_disputes`) — dispute lifecycle.

Reversals never delete: `reverseTransaction` marks the original `reversed` and
inserts a compensating `-points active` transaction (nets to zero);
`voidTransaction` excludes a transaction from the balance with no compensating
entry.

### Trust tiers and influence

Trust tiers (top-down precedence): `restricted` (`total < 0` OR
`abuseScore ≥ 0.5`) → `verified` (`User.verified`, set by personhood) →
`high_trust` (`total ≥ 500`) → `trusted` (`total ≥ 100`) → `new`.

Influence is clamped to `[0.1, 3.0]` (base `= clamp(0.1 + total/500)`), with a
per-context moderation factor; `restricted` floors all weights to 0.1.

### Who may read a balance

`GET /ethos/:userId/balance` needs no token — the public trust signal stays
public — but the RESPONSE IS VIEW-SPLIT by caller:

| Caller | Serializer | Fields |
| --- | --- | --- |
| The subject | `serializeBalance` | everything |
| Anyone else, including anonymous | `serializePublicBalance` | `userId`, `total`, `trustTier` |

Withheld from a third party: `reliability` (the platform's internal abuse
verdict — `abuseScore ≥ 0.5` is a sanction), `influence` (a live readout of what
an account is worth to ranking / reporting / moderation), `positive` /
`negative` / `breakdown` (they split the total into points earned versus
penalties accrued, exposing sanction history the total alone hides), and
`recalculatedAt` / `updatedAt` (a timing oracle for the subject's last
ethos event). `trustTier` stays public because it is the contribution
ladder this system exists to publish, and the leaderboard already emits it.

The neighbouring reads are gated harder — `GET /:userId/transactions` and
`GET /:userId/influence` are the subject's alone and answer **403** to anyone
else, Oxy staff included,
because transaction `metadata` names third parties (the attestor who physically
met the subject, the staking voucher, the juror roster of a resolved
validation).

Enforced by `packages/api/src/routes/__tests__/ethosReadAuthz.test.ts`.

### Types (`@oxy.so/contracts/src/ethos.ts`)

**Every ethos type is owned by `@oxy.so/contracts`** — the closed value sets
(`ETHOS_CATEGORIES`, `TRUST_TIERS`, `ETHOS_TRANSACTION_STATUSES`,
`ETHOS_TARGET_ENTITY_TYPES`, `ETHOS_DISPUTE_STATUSES`,
`ETHOS_INFLUENCE_CONTEXTS`), the response entities, the write-endpoint
request bodies, and the `isFullEthosBalance` narrowing guard. `@oxy.so/core`
declares none of them and re-exports none of them; import them from
`@oxy.so/contracts` directly.

That single ownership is load-bearing, not tidiness. Each API serializer in
`packages/api/src/routes/ethos.routes.ts` builds a `const dto:
<ContractType>` and then hands it to that type's schema
(`ethosBalanceSchema.parse(dto)` and friends), so the wire shape is checked
twice:

| Guard | Catches |
| --- | --- |
| `const dto: <ContractType>` | a missing required field, a field the contract does not declare (excess-property checking), a `Date` left where the wire promises an ISO string — all at `tsc` time, naming the field |
| `schema.parse(dto)` | what the compiler cannot see: a column typed required that an old row actually lacks |

The same closed-value tuples back the schema enums, so a seventh category
cannot be added on one side only. Before this, the serializers returned
`Record<string, unknown>` and imported no ethos type from anywhere — the
[view split below](#read-authorization) shipped server-side while the SDK type
still promised the old single shape, and a read of
`balance.reliability.reportAccuracyScore` type-checked with exit 0 against a
response that no longer carried `reliability`.

Timestamps are ISO 8601 strings and ids are strings everywhere on this surface.

### SDK (`OxyServices.ethos.ts`)

The view split is in the types, so a caller cannot read a field the server did
not send them:

- **`oxy.ethos.balance()`** → `EthosBalance` (the full shape). The
  common case: no id to pass, no narrowing to do. Throws rather than
  half-populating if the request was not authenticated as the subject —
  including when the server answers `200` with the public view because the
  token was absent or lapsed.
- **`oxy.ethos.balance(userId)`** → `EthosBalanceView`, the union
  `EthosBalance | EthosBalanceSummary`. Only `userId` / `total` /
  `trustTier` are reachable without narrowing; the subject reaches the rest
  with the `isFullEthosBalance(balance)` type guard.

Reads: `oxy.ethos.balance`, `.transactions(userId?, { limit, offset })`,
`.influence(userId?, context?)`, `.leaderboard`, `.rules` (the rules live in
code, `packages/api/src/services/ethosRules.ts`). The one write is
`OxyServer.ethos.award` (a service token with `ethos:write`). Nobody
edits rules, reverses, voids or recalculates anyone's ethos by hand, and
there are no disputes to resolve. Argument and return types come from
`@oxy.so/contracts`.

> **Not pending.** Karma was hard-replaced by this ledger (b28f886b), and
> `migrate-karma-to-reputation.ts` was a no-op against production. It has been
> deleted; balances come from `ethos_transactions` and always have.

---

## 3. Civic award weights

`ethos.constants.ts` — the civic actions and their points:

| Action | Points | Category | Class | When |
|---|---:|---|---|---|
| `real_life_attested` | +25 | physical | HIGH | a counterparty physically met you and signed |
| `peer_validated` | +8 | trust | MEDIUM | a random jury validated you |
| `validation_correct` | +3 | trust | MEDIUM | a juror voted with the resolved majority |
| `validation_incorrect` | -10 | penalty | MEDIUM | a juror was on the losing side when reversed |
| `personhood_verified` | +10 | trust | MEDIUM | became a verified real person (once per person; `users.verified` has no other writer, so the badge cannot be assigned or bought) |
| `personhood_vouched` | +5 | trust | LOW | a staked web-of-trust vouch |
| `vouch_slashed` | -20 | penalty | LOW | legacy: written before rules version 4, no longer awarded |
| `vouch_cascade_slashed` | -stake x 0.5^(depth-1) | penalty | LOW | a person you vouched for, directly or through others, was proven fake (listed -10 = default stake at depth 1) |
| `endorsement_received` | +2 | social | LOW | cross-app endorsement signal (bounded, below) |

**`endorsement_received` is bounded** (rules version 2), because an endorsement
is a list entry and costs nothing. It pays once per (endorser, member) pair —
the same endorser listing a member again, or removing and re-adding them, never
pays twice; a member is paid for at most 10 distinct endorsers; an endorser can
pay out at most 300 members a day; and a `restricted` endorser pays nothing. Past
a bound the endorsement still counts for ranking, only the points stop. The
bounds are counted, not reserved atomically, so concurrent ingests can overshoot
by the number of requests in flight. The constants live in
`utils/ethos.constants.ts` and a change bumps `ETHOS_RULES_VERSION`.

`weightClassForAction(actionType)` maps an action to HIGH/MEDIUM/LOW (unknown →
LOW). The high-friction actions (real-life attestation) carry the most weight;
the low-friction ones (vouches) carry the least and are slashable.

### Homiio RE lifecycle (app-given, `ethos:write`)

Homiio's backend awards these via `POST /ethos/award` using its service
credential. The Homiio Application carries the privileged `ethos:write`
scope (staff-granted on official first-party apps — see
`scripts/seed-oxy-applications.ts`). Awards are idempotent on
`(applicationId, sourceActionId)` — Homiio should pass a stable lease-event id
(e.g. `lease:<leaseId>:signed`).

| Action | Points | Category | When |
|---|---:|---|---|
| `lease_signed` | +10 | trust | landlord + tenant fully signed a lease |
| `lease_completed` | +15 | trust | lease ran to completion without early exit |
| `clean_moveout` | +8 | trust | tenant move-out with no damage / arrears |
| `lease_default` | -12 | penalty | lease ended in default (unpaid, abandoned, breach) |

Homiio backend calls `awardEthos` on the relevant `oxyUserId` (the active
account after `switchToAccount` — org or personal) at each lifecycle transition.
No local trust ledger in Homiio — Oxy Trust is the single authority.

---

## 4. F2 — Anti-gaming: real-life attestation + validator jury

### Real-life QR attestation (HIGH, +25)

Person B opens Commons and scans person A's
`oxycommons://attest?subject=<A.did>&ctx=<context>&nonce=<n>&exp=<ms>` QR. Commons
shows A's public card, biometric-gates B's approval, B signs a
`real_life_attestation` record **on B's own chain** (rkey = nonce), and POSTs it
to `POST /civic/attestations` (`rl:civic:attest:` 20/min).

`realLife.service.ts:126` validates, in order: type is
`real_life_attestation`; self-issued (subject = issuer = B's DID); `record.about`
= A's DID; the nonce is single-use (a `CivicNonce` index) and unexpired
(`REAL_LIFE_NONCE_MAX_AGE_MS` = 10 min); A ≠ B; the signature verifies; A and B
are **not graph-related** (`isSockPuppetRelation`, 1 hop); and there's no prior
attestation for the pair within `REAL_LIFE_PAIR_COOLDOWN_MS` (24h). On success it
stores B's record and awards A `real_life_attested` (+25, `emitAttestation: true`,
`sourceActionId = recordId`). A `biometricOk: true` in the record feeds the
personhood biometric signal.

### Validator jury (MEDIUM, +8)

Contested or fresh items queue for a randomly-selected jury.
`validator.service.ts:105` `selectValidators`:

```mermaid
flowchart TD
    S[rngSeed = opts.rngSeed or randomBytes 32 hex] --> P
    P[eligible pool: EthosBalance.trustTier in trusted/high_trust/verified,<br/>cap 500] --> X
    X[exclude subject + sock-puppets: isSockPuppetRelation hops=2] --> W
    W[weight by tier: verified 2.0 / high_trust 1.5 / trusted 1.0] --> R
    R["weighted reservoir: key = hashUnit(seed,id)^(1/weight),<br/>top-k by key"] --> A
    A[affinity throttle: skip if a pair already co-voted ≥ 3] --> O
    O[return top VALIDATOR_COUNT=5 + persist rngSeed for audit]
```

- `VALIDATOR_COUNT = 5`, `VALIDATOR_QUORUM = 3`, `VALIDATOR_SUPERMAJORITY = 4`,
  `VALIDATION_EXCLUSION_HOPS = 2`, `VALIDATION_TTL_MS = 48h`,
  `AFFINITY_MAX_COVOTES = 3`. The `rngSeed` is stored on the
  `ValidationRequest` so selection is deterministic-yet-unpredictable and fully
  auditable.
- Jurors fetch `GET /civic/validations/inbox`, then sign a `validation_verdict`
  record (`verdict` ∈ `valid|invalid|abstain`, bound to `requestId` +
  `payloadHash`) → `POST /civic/validations/:id/vote`, or recuse via
  `/deny`.
- `tallyAndResolve` (`validator.service.ts:345`): once quorum is met (or on
  expiry/all-voted), a CAS-guarded single resolver awards the subject
  `peer_validated` (+8), awards winning jurors `validation_correct` (+3 each), and
  bumps pairwise `coVoteCount` affinity.

Routes (`civic.ts`): `POST /civic/validations` (service-auth — opens a request,
jury selected server-side, `rl:civic:validate:` 60/min), `GET .../inbox` (auth),
`POST .../:id/vote`, `POST .../:id/deny`.

### Sock-puppet exclusion (shared by F2 and F3)

`graphExclusion.ts:125` `isSockPuppetRelation(a, b, { hops })` returns excluded
when: `a === b` (`self`); `a` and `b` are graph-related within `hops`
(`areGraphRelated`: direct Follow/Block in either direction, or, at 2 hops, a
shared direct neighbor) (`graph_neighbor`); or they share a device id across
active sessions (`shared_device`). No IP signal — removed under the
no-user-IPs-at-rest invariant.

---

## 5. F3 — Proof of personhood

A multi-signal web-of-trust that decides whether an account is a real, unique
person and, if so, sets `User.verified = true` (which promotes the trust tier to
`verified`).

### Vouches + staking

`POST /civic/personhood/vouch` (`rl:civic:vouch:` 20/min). The voucher signs a
`personhood_vouch` record (rkey = subject DID, one vouch per subject, last-writer
wins) → `personhood.service.ts:261` validates: self-issued; `record.about` =
subject DID; subject ≠ voucher; signature valid; the voucher's own personhood
score ≥ `MIN_VOUCHER_PERSONHOOD` (0.6); no prior vouch for the pair; not
sock-puppet-related (1 hop). The voucher chooses a `stake` (clamped
`[1, 100]`, default 10), recorded on the `PersonhoodVouch` row for future
slashing. On success it awards the subject `personhood_vouched` (+5) and
recomputes personhood.

- **Withdraw** (`DELETE /civic/personhood/vouch/:subjectUserId`) flips the vouch
  to `withdrawn` (it does *not* claw back already-awarded points, but blocks
  re-vouching — closing the re-vouch farming hole fixed in #418) and recomputes.
- **Slash** (`slashVouchersForFakeSubject`): when a FIRM fact proves a subject
  fake (a failed audit, or a reversed personhood award; never an unresolved
  report) the vouch-responsibility cascade starts. See below.

### Vouch-responsibility cascade (rules version 4)

`civic/vouchCascade.service.ts`. Only signed, staked `personhood_vouches` form
the graph; list endorsements never do. A breadth-first walk from the proven-fake
subject charges each voucher `stake x 0.5^(depth - 1)`: the whole stake at depth
1, half at 2, a quarter at 3, depth 3 being the limit, and never more than the
stake (the old flat -20 could exceed it). Rules:

- **Once per (decision, person).** Each row has `caused_by` (the reversed
  personhood transaction, or the audit's validation request) and `depth`;
  `sourceActionId` is `cascade:{eventId}:{userId}`, and a partial unique index on
  `(caused_by, user_id)` enforces it. A person reached by two paths, or in a
  cycle, is charged once, at the strongest edge.
- **No escape.** Only vouches live at the offence count: created before it and
  still active or ended after it. Withdrawing afterwards exempts nobody.
- **Bounded.** One indexed query per level, 50 vouchers followed per person
  (highest stake first), 1000 people per decision, and at most 50 points lost to
  cascades per person per 30 days. It runs off the request path
  (`scheduleVouchCascade`, fire and forget, retry-safe).
- **Reversible.** `ethosService.afterReversal` on any cascade row runs
  `reverseVouchCascade`: a compensating row per penalty, which copies
  `caused_by` and `depth`; the ledger stays append-only. The vouch edges the
  cascade marked `slashed` stay so.
- **Private.** A penalty is readable by its owner only; its reason and
  `metadata.appeal` explain what happened and how to appeal, and name neither
  the proven-fake person nor the chain.

### The personhood score

`personhoodDerive.ts:83` `personhoodScore(inputs)`:

```
if isSeedVerifier:  score = 1.0  (genesis; hand-picked bootstrap users)
else:
  vouchSignal     = clamp(weightedVouchScore / 3.0, 0, 1)   # ~3 verified vouches saturate
  realLifeSignal  = clamp(realLifeCount / 2, 0, 1)           # 2 real-life attestations saturate
  biometricSignal = biometricBound ? 1 : 0
  evidence        = 0.50·vouchSignal + 0.35·realLifeSignal + 0.15·biometricSignal
  score           = clamp(evidence · (1 − sybilPenalty), 0, 1)
isRealPerson = score >= 0.6   # θ = PERSONHOOD_THRESHOLD
```

The component weights sum to 1.0, and θ=0.6 means **no single signal class is
sufficient** — full vouches alone (0.50) fall short; full vouches + biometric
(0.65) or full vouches + full real-life (0.85) pass. `weightedVouchScore` sums
active vouchers' tier weights (`VOUCH_TIER_WEIGHT`: restricted 0, new 0.25,
trusted 0.45, high_trust 0.7, verified 1.0).

`recomputePersonhood` (`personhood.service.ts:170`) aggregates the signals,
derives the score, and — only when the flag changes — writes `User.verified`,
triggers an ethos balance recalc, and invalidates the user cache.

### Sybil penalty

`sybil.service.ts:157` `computeSybilPenalty(subjectUserId)` combines two signals
(each capped, voucher scan capped at 50):

- **Shared-fingerprint fraction**: fraction of vouchers that share a device
  fingerprint or IP with any other account in the {subject ∪ vouchers} set.
- **Vouch-ring density**: reciprocal (2-cycle) + triangle (3-cycle) vouch edges
  around the subject, normalized by incoming vouch count.

`penalty = clamp(0.6·sharedFingerprintFraction + 0.6·ringDensity, 0, 1.0)`. It
multiplicatively attenuates the evidence.

### Random audits

`personhoodAudit.service.ts:62` `sweepPersonhoodAudits()` samples ~5%
(`PERSONHOOD_AUDIT_SAMPLE_RATE`, batch ≤ 25, every 6h) of `isRealPerson` users and
opens a `personhood_audit` validation request — reusing the **F2 jury machinery**.
If the jury rules the subject fake, the vouch cascade runs from that subject.

Route: `GET /civic/personhood/:userId` (public, `rl:civic:personhood:read:`
120/min). There is no manual recompute: every vouch, attestation and audit
outcome recomputes the subject itself.

---

## 6. F4 — Verifiable credentials

Signed claims anchored on the holder's DID. NSID `app.oxy.credential`; one signed
record per credential; `rkey` = a fresh credential UUID.

- **Issuers:** user-issued (self-signed, `issuer === subject`) or org-issued (an
  Application's DID — requires the Application to be `type:'internal'` or
  `isOfficial`).
- `issueCredential(input)` → `POST /civic/credentials` (`rl:civic:credential:issue:`
  20/min): signs a `credential` record (`record.about` = holder DID; `types[]`
  must include `'VerifiableCredential'` + ≥1 specific type; arbitrary `claims`;
  optional `expiresAt` — part of the signed bytes so a holder cannot extend it).
- `verifyCredential(recordId)` →
  `GET /civic/credentials/by-record/:recordId/verify` (public) checks, **in order**:
  1. the outer envelope against the issuer DID's **current** active verification
     method (rejects a key rotated/unlinked since issuance);
  2. `status !== revoked`;
  3. not expired.
- `listCredentials(holderUserId, { status? })` →
  `GET /civic/credentials/:holderUserId` (public); `revokeCredential(id)` →
  `POST /civic/credentials/:id/revoke` (only the original issuer).

`VerifiableCredentialResponse` carries `recordId` (used for the by-record verify),
`holderDid`, `issuerDid`, `types`, `claims`, `status` (`active|revoked|expired`),
`issuedAt`, and optional `expiresAt`/`revokedAt`.

---

## 7. Slash cascade on reversal

When a triggering transaction is reversed, `slash.service.ts:62`
`slashForReversedTransaction(txn)` cascades the consequences:

- `peer_validated` reversed → every juror who voted `valid` is awarded
  `validation_incorrect` (-10).
- `real_life_attested` reversed → the attestor is awarded `validation_incorrect`
  (-10).
- `personhood_vouched` reversed → `slashVouchersForFakeSubject` (the full
  vouch-slash cascade).

All cascade awards are best-effort and non-fatal — an individual failure is logged
and skipped; the reversal itself never blocks.

---

## 8. Rate-limit prefixes (civic)

Each limiter owns a unique prefix (sharing a prefix across limiters causes
`ERR_ERL_DOUBLE_COUNT`):
`rl:civic:attest:`, `rl:civic:validate:`, `rl:civic:vouch:`,
`rl:civic:personhood:read:`, `rl:civic:personhood:admin:`,
`rl:civic:credential:issue:`, `rl:civic:credential:verify:`,
`rl:civic:credential:read:`, `rl:civic:credential:revoke:`, plus ethos's
`rl:ethos:read:` / `award:` / `admin:` / `dispute:`.

## Trust level (0–4)

`users.trust_level` mirrors `deriveTrustLevel(total, restricted)` from `@oxy.so/contracts`, written by
`recalculateBalance` next to `ethos_tier`. Ethos is its only input: being a verified real
person, staff, paying or founding does not move it, and no route sets it. Level 0 means no ethos
yet or a restricted account, and deliberately cannot tell the two apart. Thresholds: 1, 25, 100, 500
(levels 3 and 4 are the `trusted` and `high_trust` floors). Apps draw a badge shade from it; the
`verified` boolean keeps its existing meaning for the apps that read it.

### Trust score (0–100)

The user response also carries `trustScore`, the continuous sibling of the level, for a badge that
wants a continuous input (fill, opacity). `deriveTrustScore(total, restricted)` in
`@oxy.so/contracts` is `min(100, floor(total / 10))`, linear: 10 points are 1%
(`TRUST_SCORE_POINTS_PER_PERCENT`), 1000 points are 100%. 9 → 0, 10 → 1, 25 → 2, 100 → 10, 500 → 50,
1000 or more → 100. A badge shows whenever the score is 1 or more, so from 10 points; a restricted
account reads 0, like the level. There is
no column: the API computes it at response time from the stored `ethos_balances.total` and the
restricted tier, so it needs no backfill and never drifts. The raw total and the restricted marker
are not exposed by it.
