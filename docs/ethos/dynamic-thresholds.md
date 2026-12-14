# Ethos: the minimum for extras (dynamic thresholds)

This page is the exact rule. The code that applies it is
`packages/api/src/utils/ethosThresholds.ts` and its constants
`packages/api/src/utils/ethosThresholds.constants.ts`; the numbers below are those
constants, and `GET /ethos/thresholds` serves them live. Anything cited from this page
(the terms of service, a statement of reasons under DSA art. 14) should cite the
section and the version date at the foot.

## What it decides

A few **extras** ask for a minimum Ethos: posting links, messaging people who do not
follow you, creating communities. The minimum is not a fixed number. It is a
percentile of the Ethos of the people who are active, so it follows the community
instead of being set by hand, and it is bounded so it cannot run away.

**Posting is not an extra.** An account can always post while its Ethos is 0 or more,
whatever the thresholds are. An account starts at Ethos 0 and is never locked out of
posting by this rule. Only an Ethos **below 0** closes posting.

## The formula

For each extra, once a day:

```
threshold = clamp( percentile_p( Ethos of active accounts ), floor, cap )
```

| Term | Definition |
| --- | --- |
| Active account | A local, active, personal account (not archived, not an organization or a managed project, not a federated account) with a session used in the last **30 days**. |
| Ethos of an account | Its signed balance in the Ethos ledger. An account the ledger has never touched counts at 0. |
| `percentile_p` | The smallest balance that at least `p`% of active accounts are at or below (a discrete percentile: SQL `percentile_disc(p/100)`). |
| `floor` | **0**. A threshold is never below 0. |
| `cap` | The most a threshold can ask for, however the distribution moves. |

| Extra | `p` (percentile) | `cap` |
| --- | --- | --- |
| Links | 20 (above the bottom 20% of active accounts) | 5 |
| Messaging people who do not follow you | 30 (above the bottom 30%) | 10 |
| Creating communities | 40 (above the bottom 40%) | 20 |

An account may use an extra when its Ethos is **at or above** the threshold for that
extra.

### Bounds that keep it predictable

- **At most 1 point per day.** However far the percentile moves, the threshold moves
  toward it by at most 1 in a daily run, up or down.
- **Not on a small population.** With fewer than **1,000** active accounts the run moves
  nothing.
- **At most one run a day.** A second run within 20 hours is refused.
- **Constants are code.** The numbers above are changed only by a published change of
  this page, never by a setting.

## The notice for a raise

- A **decrease applies immediately**.
- A **raise is announced first.** It is stored as *pending*, with the date it takes
  effect, **7 days** after the announcement. Until that date the threshold in force is
  unchanged, and `GET /ethos/thresholds` and each person's standing show the pending
  value and its date.
- When a raise is announced, every active account that would lose an extra (its Ethos
  is at or above the threshold in force and below the pending value) is **notified** in
  Oxy, once per announcement, with the new minimum, its own Ethos and the date.
- A raise already announced is never made higher or later: if the percentile falls
  back, the pending value is lowered (keeping its date) or dropped.
- A raise that comes due while Ethos scoring is off is not applied: it is announced
  again from the day scoring resumes, with a new 7 days.

## What changes for an account at exactly 0

While the 20th, 30th and 40th percentiles of active accounts are **0**, every threshold
is 0, and an account at exactly 0 has every extra: nothing changes for it.

The percentile rises above 0 only when **less than that share of active accounts is
at or below 0**: for example when fewer than 30% of active accounts are at 0 or below,
the 30th percentile is above 0. From then on an account at exactly 0 would lose the
extras whose threshold is above 0, after the 7-day notice, and keep posting. It regains
an extra by earning Ethos up to the threshold. An account **below 0** has no extra and
cannot post, as before.

## While Ethos scoring is off

Nothing in this page binds anyone. The daily run measures and records what the
formula would say (`ethos_threshold_history`) but moves no threshold, notifies nobody,
and the standing read answers that every extra is open and posting is allowed. The same
holds if the settings cannot be read.

## Where the numbers are

- Live: `GET /ethos/thresholds` (public, no personal data): thresholds in force and
  pending with dates, the formula parameters above, and when it was last measured.
- History: every daily run is recorded, including the runs that changed nothing: the
  measured percentile, the target after the bounds, and the action taken.

## Appeals

A person who disagrees with their standing can appeal it; a jury of other people
reviews it. The threshold itself is a rule applied to everyone alike, not a decision
about a person.

_Version: 2026-12-14 (first published). Changes are listed here with their date._
