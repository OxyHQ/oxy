# ADR 0074 — Every username is lowercase, and a capital is refused

- Status: accepted
- Date: 2026-12-14
- Decision: the owner (Nate, CEO): "all usernames lowercase, done properly from the root", a clean cut: backfill, then refuse.
- Builds on: [0030](0030-email-code-password-authenticator.md) (a username is a sign-in identifier).

## Context

A username was stored as typed (`Viacheslav`) and matched without case by every lookup, through the unique
index on `lower(btrim(username))`. So one account answered to several spellings, every profile URL had
several addresses, and each lookup, each webfinger `acct:` and each actor URL had to fold case to find
it. Eight of the 100 local accounts held a capital (production read-back, 2026-12-14); none of the
~1.06 million others (remote actors included) did, and no two accounts differed only by case.

## Decision

1. **A username is lowercase.** The one policy (`usernameSchema`, `@oxy.so/contracts`) is
   `^[a-z0-9]+(?:[-_][a-z0-9]+)*$`, 3 to 30 characters, with the unchanged rules for numbers, reserved names and bots.
2. **A capital is refused, never folded.** Sign-up (email, key), every account creation, a rename, the profile
   edit and the connector path for agent and automated profiles answer 400 with the error code
   `USERNAME_NOT_LOWERCASE` and the message `USERNAME_LOWERCASE_MESSAGE`. Nothing rewrites what the person
   typed: folding `Alice` into `alice` would hand them an account under a name they did not choose.
   The refusal is the first thing the schema checks, so a capital reports itself, not the generic shape sentence.
   The shared client check (`usernameFormatCheck`, `@oxy.so/contracts/client`), Commons, the Bloom sign-up and
   account-center screens run the same rule locally and show the same sentence; a typed capital stays in
   the field so the person sees why.
3. **The database says it too.** `users_username_lowercase_check` (`username = lower(username)`) refuses a
   stored capital, so a write path that forgot the rule is a refused write, not a second spelling.
   The unique index `lower(btrim(username))` is kept: with the constraint it means "unique username", and a
   lookup spelled `lower(btrim(username)) = lower(btrim($1))` still finds the one row through it. No lookup was rewritten.
4. **Backfill, then enforce.** `0321` (pre-deploy) lowercases every username with a capital and writes the
   original to `username_case_backfills` in the same statement (reversible from that table; the account keeps its
   id). `0322` (post-rollout) runs the same statement again for an account the previous image created in
   between, `0323` adds the constraint `NOT VALID` and `0324` validates it. No collision is possible and none is
   handled: lowercasing does not change the unique key, so two accounts that differed only by case could never
   have been stored.
5. **A capital in a URL is a 301, not a name.** A profile URL with a capital (`/profiles/username/Alice`,
   `/ap/users/Alice`, `oxy.so/u/Alice`) answers 301 to the lowercase URL before any lookup; nothing stores the old
   spelling, and it is not held for anybody. The canonical URL, the sitemap and the webfinger `profile-page` link
   are lowercase.

## Consequences

- An app that sends a username with a capital to Oxy is refused (400, `USERNAME_NOT_LOWERCASE`). Apps lowercase
  what they generate; Alia's `suggestAgentUsername`, which builds a handle from a name, must too.
- The eight renamed accounts keep their ids, sessions and everything linked to them; they sign in with the
  lowercase spelling or the old one, because sign-in has always matched without case.
- Apps that keep their own copy of a username (Mention's `federated_actors`, the website's tables) held none
  of the eight with a capital when this was written (read-back 2026-12-14).
