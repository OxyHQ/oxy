# Ethos standing: for the apps that read it

Any Oxy app can ask Oxy what a person's Ethos currently allows. Two reads, under
`/ethos` (the former `/reputation` spelling also answers, marked deprecated):

| Read | Who | Cached |
| --- | --- | --- |
| `GET /ethos/:userId/standing` | The person (their session), or one of Oxy's own services (service token). A third-party credential gets `403`: the answer carries the true signed balance. `:userId` is an account id or public key. | Never (`Cache-Control: private, no-store`) |
| `GET /ethos/thresholds` | Anyone, no token, no personal data. | `max-age=60` |

SDK: `oxy.ethos.standing(userId?)` and `oxy.ethos.thresholds()`
(`@oxy.so/core`); the types are `EthosStanding` and `EthosThresholds` in
`@oxy.so/contracts`. Responses use the usual `{ "data": … }` envelope.

## `GET /ethos/:userId/standing`

```json
{
  "userId": "…",
  "scoringEnabled": true,
  "balance": -7,
  "tier": "negative",
  "canPost": false,
  "features": { "links": false, "dmStrangers": false, "createCommunity": false },
  "thresholds": {
    "links": { "current": 0, "pending": null },
    "dmStrangers": { "current": 0, "pending": { "value": 1, "effectiveAt": "2026-12-21T03:00:00.000Z" } },
    "createCommunity": { "current": 0, "pending": null }
  },
  "appealUrl": "https://mention.org/moderation/appeal/stmt_8f3a"
}
```

- **`balance`** is the TRUE signed total, negative included. It is not the public balance
  (`GET /ethos/:userId/balance`, which shows a person's number to anyone and so must
  not be used to decide anything about them, nor shown to others). Never display it to
  anyone but the person.
- **`tier`**: `negative` (below 0), `new` (0 up to the bar for the first extra: every
  account starts here), `established` (above 0 and at or above the `links` threshold in
  force), `trusted` (100 or more). A description of where the balance sits, never a
  gate: gate on `canPost` and `features`.
- **`canPost`** is false only when scoring is on and the balance is below 0.
- **`features`**: `links`, `dmStrangers`, `createCommunity`; each is true when scoring is
  off, or the balance is at or above that extra's threshold in force.
- **`thresholds`**: the threshold in force and the raise waiting out its notice, with its
  date ([the formula](dynamic-thresholds.md)). Show a person the pending value and date
  if you tell them about an upcoming change.
- **`appealUrl`**: the appeal screen of the decision that closed posting
  (`https://mention.org/moderation/appeal/<statementId>`, Mention's only appeal route: it
  opens one decision, there is no address without one). It is the newest applied,
  unreversed conduct decision that cost the person points, found through the statement of
  reasons filed for it. `null` when `canPost` is true (a threshold not yet met is a rule
  applied to everyone alike, not a decision to appeal) and when nothing but a decision-less
  entry (a vouch cascade, a manual one) is behind a negative balance. Link to it as given,
  do not rebuild it, and when it is `null` do not invent an address.

### The inert default and failing open

While Ethos scoring is off, `scoringEnabled` is `false`, `canPost` is `true` and every
feature is `true` whatever the balance. `tier` and `balance` are still reported but bind
nothing.

**Treat an unreachable endpoint, a `404`, a timeout or any other error as "allowed"
(fail open).** Nothing that depends on Ethos may break an app because Oxy could not be
asked. This is deliberate and is what makes the system inert until it is switched on.
Cache nothing longer than a minute, and cache `thresholds` instead of reading
`standing` on every action when you only need to know whether scoring is on.

The cheap way to stay inert: read `GET /ethos/thresholds` once (cached) and, while its
top-level `scoringEnabled` is `false`, do not read anybody's standing.

## `GET /ethos/thresholds`

```json
{
  "scoringEnabled": false,
  "thresholds": { "links": { "current": 0, "pending": null }, "dmStrangers": {…}, "createCommunity": {…} },
  "formula": {
    "percentiles": { "links": 20, "dmStrangers": 30, "createCommunity": 40 },
    "floor": 0,
    "caps": { "links": 5, "dmStrangers": 10, "createCommunity": 20 },
    "maxDailyStep": 1, "noticeDays": 7, "activeWindowDays": 30, "minActivePopulation": 1000
  },
  "computedAt": "2026-12-14T03:00:00.000Z"
}
```

`computedAt` is null before the first daily run. The formula parameters are served so a
terms page or a product can show exactly what is in force.

## Limits Oxy enforces itself

Following is Oxy's, so Oxy limits it: an account with an Ethos **below 0** may follow up
to **20** new accounts per rolling 24 hours (`429` with `Retry-After` beyond it). Nobody at
0 or more is limited, and nothing is limited while scoring is off. Posting rate, links
and messages to strangers are enforced by the app where they happen, from `standing`.

## Activation: one switch

Whether Ethos scoring is on is **CrowdSource's alone to say**: its `ethos_settings` record,
read through `GET /v1/ethos/status` (`client.ethos.status()` in `@crowdsource.you/core`).
Oxy keeps no copy, so there is nothing to flip a second time and nothing to drift.
Activating Ethos is the act in CrowdSource's `docs/ethos/activation.md`, and this page's
reads follow it within a minute.

- Oxy asks as its own workload, caches the answer for **60 seconds**, and **fails closed**:
  a timeout (3 s), a network error, a `403`, a `404` or a body that does not parse all read
  as scoring OFF, which keeps everything inert: `canPost` and every feature are `true`, the
  daily job moves no threshold, nobody is notified and nothing is limited.
- **Per person.** While `euEeaEnabled` is false on CrowdSource, only a person Oxy knows
  lives outside the EEA is scored (the same derivation Oxy sends CrowdSource as identity
  signals); for anybody else `scoringEnabled` is `false` and nothing binds them. With the
  EU/EEA open, everybody is. `GET /ethos/thresholds` reports the global `active`.
- The daily job measures the distribution over all active accounts (one number per extra,
  whatever the region) and, when it announces a raise, tells only the people scoring
  applies to.
- `ethos_standing_settings` (the oxy-only row of the first version) is **deprecated**:
  nothing reads or writes it. The table stays until a later migration drops it.

What stands between today and scoring on (from CrowdSource's activation runbook,
`docs/ethos/activation.md` and `gates.md` there):

1. **Catalog v6.** Announced 2026-12-03 and approved by Legal the same day, but it takes
   effect only on `nextCatalogEffectiveFrom`, at least 30 days after the announcement
   (so not before 2027-01-02), and that date can be scheduled only once
   `catalogReviewedVersion` records 6.
2. **Legal gates.** `catalogReviewedVersion = 6` and `legalDocsPublishedVersion` (the
   published terms, privacy notice, API terms with DPA, integrator docs) must be set:
   CrowdSource refuses `active` without them, in the service and in a database check.
   This page's [formula](dynamic-thresholds.md) is what the terms cite for the minimum.
3. **Identity signals.** `identitySourceApplicationId` names Oxy's identity service, and
   Oxy has sent `outsideEea` for every person outside the EEA
   (`identity-signals.md`). Until then everybody counts as inside the EEA and nobody is
   scored.
4. **The ledger move.** Oxy's ledger moves to CrowdSource by the cutover runbook
   (`ethos-cutover`) before CrowdSource's ledger is enabled. Standing reads Oxy's own
   `ethos_balances` today; after the move it must read CrowdSource's, and the
   thresholds then need their unit revisited (CrowdSource points are hundredths;
   Oxy's ledger counts whole points).
5. **EU/EEA** (a separate, later act): `art27RepresentativeAppointedAt` and
   `dpiaClosedAt` recorded, then `euEeaEnabled`. Until then only people reported as
   outside the EEA are scored at all.
6. **Consumers**: Mention's posting gate and the appeal route must be live.

Turning it off is `{"active": false}` on CrowdSource: every answer returns to allowed within
a minute and the daily job goes back to measuring only.
