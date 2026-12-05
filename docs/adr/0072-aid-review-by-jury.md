# ADR 0072 — An applicant may ask a blind jury to review an aid denial

- Status: accepted
- Date: 2026-12-04
- Decision: the owner. A person denied aid may ask people to look again; what the jury says
  goes back to a person at Oxy.
- Builds on: [0071](0071-aid-decisions.md), [0066](0066-first-party-services-act-for-people-without-permissions.md).

## Decision

1. **The applicant asks, from Commons, and consents.** The consent says what a jury of five
   people from any country sees (the denial reason, the rules applied and the activity the
   applicant chooses to include, never their name, bio, photo or reputation) and that the case
   data is deleted 30 days after the final decision. One review per denial.
2. **Oxy opens the case acting for the applicant** (`aid_review` in CrowdSource, SDK
   `aidReviews`). oxy-api attests as its task role's application, Oxy Inbox, whose registry
   entry declares CrowdSource (`write`). CrowdSource admits no application on its own and no
   third party.
3. **Nothing identifies the applicant to the jury.** Oxy sends the reason, the rules and the
   activity; a text naming the applicant is refused where it is written.
4. **CrowdSource decides three of five**, and the applicant may appeal once to a new jury
   within its window. Commons shows the status and each jury's statement of reasons.
5. **A jury never grants or denies.** An overturned denial appears in
   `GET /aid/staff/reviews` until a staff person records a decision superseding it. Whatever
   they decide is theirs, signed as ADR 0071 says.
6. **Case data is deleted** (what the applicant included and the jury's findings) 30 days after
   the final jury decision; the outcome and vote count stay with the decision. A request that
   never reached a jury in 30 days is dropped.
7. **Reputation plays no part**, on either side of the call; ADR 0071's boundary test covers
   these files.

## What this does not decide

A staff console, notifications, or review of anything but an aid denial.
