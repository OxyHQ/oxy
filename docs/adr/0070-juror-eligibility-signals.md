# ADR 0070 — A declared Oxy service reads whether an account may serve on a jury

- Status: accepted
- Date: 2026-12-04
- Decision: the owner. A CrowdSource juror must be a verified real person (one person, one
  account) and an adult, as Oxy sees both, not as the juror declares.
- Amends: [0067](0067-age-bands-and-accounts-below-the-minimum-age.md), under which an Oxy
  service reads the age band only on a session it validates.
- Builds on: [0066](0066-first-party-services-act-for-people-without-permissions.md).

## Context

CrowdSource draws jurors in a background worker, when no juror is signed in. Oxy already
computes both facts: civic personhood (`isRealPerson`) and the age band. The personhood result
is on a public read; the band is only on the owner's own profile (`GET /users/me`) and on a
session a first-party service validates (`POST /safety/service/session`). Neither lets a draw
check a person who is not there, and a copy kept from their last visit goes stale.

## Decision

`GET /civic/service/eligibility` answers `{ accountId, isRealPerson, ageBand? }` to an Oxy
service acting for that account (`X-Oxy-User-Id`, ADR 0066 receiver `oxy:civic`, effect
`read`). CrowdSource declares it. SDK: `oxy.civic.eligibility(accountId)` on `OxyServer`.

- Only the band, never the date of birth. No band means unknown, which is not adult.
- Nothing new is public, and a third party is refused.
- The usual delegation checks apply: a live personal local account that is neither closing nor
  supervised; anything else is 403, which a jury reads as not eligible.
- Every read is counted where the person sees it ("What Oxy apps did for you").
- The answer is not cached by Oxy or the SDK, so a juror is checked at the draw.

A signed-in juror's own session already reads the same facts: `ageBand` on `GET /users/me`
with their bearer, and `GET /civic/personhood/:userId`.

## What this does not change

These two facts decide jury service only. Neither they nor any reputation or vouch signal may
decide anything about aid.
