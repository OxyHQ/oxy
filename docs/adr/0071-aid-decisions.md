# ADR 0071 — Aid decisions are written by people, explained, and never touch reputation

- Status: accepted
- Date: 2026-12-04
- Decision: the owner. Oxy's own aid programs record what they decided; every denial says why
  and by which rules; reputation has no part in it.

## Context

No aid program exists yet in Oxy or Commons. Before one does, the record it writes has to
exist, so that a decision is never a message in a chat or a flag on a row. Two limits are law,
not preference: the EU AI Act (art. 5) prohibits scoring people by social behaviour to treat
them worse in an unrelated context, and GDPR art. 22 gives a person the right not to be
subject to a solely automated decision with legal or similarly significant effect.

## Decision

1. **One record per decision** (`aid_decisions`): program (key and name), applicant, outcome
   (`granted` or `denied`), the need criteria applied with their version and their text as it
   read then, a plain-language reason, their language, and who signed. A row is never edited. A changed
   decision is a new row naming the one it supersedes, within the same applicant and program.
2. **A person writes it.** `POST /aid/staff/decisions`, Oxy staff only, signed by the staff
   session itself. Nobody signs about themselves. No decision is computed, and the database
   refuses a denial without a signature.
3. **The reason and the rules name nobody.** A review jury may read them, so a text naming the
   applicant is refused when written.
4. **The applicant reads it** (`GET /aid/decisions`, `oxy.aid`), in Commons under Aid, with the
   reason and the rules on every denial. The signer's identity stays inside Oxy.
5. **Reputation never influences aid.** The record has no field for reputation, civic standing,
   personhood or vouch scores, and aid code does not import or read them.
   `aidReputationBoundary.test.ts` pins this with the exact imports each aid file may have.
   Aid sits beside reputation in Commons' menu and is connected to nothing in it.
6. Account deletion removes the person's decisions, including from an archived account.

## What this does not decide

Which programs exist, their criteria, money movement, or a staff console. A program that wants
a machine to propose outcomes needs its own decision and a data protection assessment first.
