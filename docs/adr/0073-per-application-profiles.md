# ADR 0073 — One Oxy profile, with an optional override per application

- Status: accepted
- Date: 2026-12-12
- Decision: the owner (OxyHQ/oxy#2602, "Accounts Center").
- Builds on: [0066](0066-first-party-services-act-for-people-without-permissions.md), [0049](0049-first-party-platform-authority.md).

## Decision

1. **Oxy owns the identity.** The username, the legal name (`name_first`/`name_last`, public and the
   default name everywhere) and the default display name, avatar, bio and links live in Oxy. The
   legal name is never overridden by an application. Once `name_verified_at` is set the name cannot
   be edited (`NAME_VERIFIED_LOCKED`) until re-verification clears it; no verification flow exists yet.
2. **An application may hold an override of four fields only**: display name, avatar, bio, links
   (`app_profiles`, keyed by account and application). Which fields an application has is declared in
   `app_profile_surfaces` (Mention: all four; Allo: bio; everyone else: none). A write naming a field the
   application does not support is refused with `FIELD_NOT_SUPPORTED_FOR_APP`, on every route.
   Per field a `source` of `oxy` or `app` chooses the shown value; `app` with a blank value falls back to
   Oxy; no row means everything is `oxy` (no backfill, no flag).
3. **One resolver** (`profileResolution.service.ts`) answers "what does this application show": the
   public profile, the application route and the local actor all call it. `bio` is canonical and
   `description` its mirror (migration 0297 copies it; writes set both for one release).
4. **No public cross-application linkage.** A per-application record is returned only to its owner or to
   that application (the verified credential's id, never a request value); "no surface", "unknown account" and
   "not your account" are one 404; the shared invalidation channel carries field names but never an
   application id; `profile.updated` account events go only to the owning application and only if it opted
   in with the `profile:events` capability; `link_to_other_profiles` (default off) is stored but Phase 1
   emits nothing from it.
5. **Authority.** Own applications act for the person through the registry declaration `oxy:app-profiles`
   (ADR 0066), with no scopes. Third parties use `profile:read` and the per-field
   `profile:<field>:write` scopes (consent required); `profile:identity:write` (the Oxy default profile) is
   privileged.
6. **Organizations** keep one legal name and an optional global display name (per-application override
   allowed). When the only owner deletes their personal account the deletion is never blocked: each
   organization they solely own is handed to its best member or closed, as they chose in the delete request
   (`GET /users/me/deletion-check` lists them first).

## Deferred

Per-application ids and handles (the global username and the account id still link profiles publicly),
identity verification of names, Oxy profile MCP tools (their catalogue version bump moves Mention's pin),
the Accounts "Profiles" screen, cross-application link emission.
