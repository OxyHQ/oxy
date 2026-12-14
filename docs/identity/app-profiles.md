# Per-application profiles

Decision: [ADR 0073](../adr/0073-per-application-profiles.md). Issue: OxyHQ/oxy#2602.

Oxy owns the identity. An application that has a **profile surface** may hold an optional override of
**display name, avatar, bio and links**; every other field (legal name, username) is global. Each
overridable field has a `source`: `oxy` (show the Oxy default) or `app` (show the override; a blank
override falls back to Oxy). **No row means everything is `oxy`.**

| Application | Supported fields |
|---|---|
| Mention | displayName, avatar, bio, links |
| Allo | bio |
| any other | none (no surface) |

The registry is `app_profile_surfaces` (seeded by migration `0296` and `ensureAppProfileSurfaces`). A
write naming a field the application does not support is **400 `FIELD_NOT_SUPPORTED_FOR_APP`**,
even for `{ "source": "oxy" }`. The resolver ignores an override of a field the application no longer supports.

## One resolver

`services/profileResolution.service.ts` is the only place that decides what an application shows:

```
effective(field, app) = surface(app) supports field
                        && override(user, app).<field>_source == 'app'
                        && override value is not blank
                          ? override value : Oxy default
```

The default display name is the existing public composition (`composeDisplayName`: the explicit display
name, else first + last), so the resolver adds no exposure of `name_first`/`name_last`. The default bio is
`bio`, else `description` (`unifiedBio`). `bio` is canonical; `description` is its mirror and `PUT /users/me`
writes both for one release.

## Owner routes (the account holder, session auth, `Cache-Control: no-store`)

`GET /users/me/app-profiles` → `{ "profiles": [OwnerAppProfile] }`, only applications whose surface supports at least one field.

```json
{ "appId": "6a2f851751b784a86fd0e916", "name": "Mention", "icon": null,
  "supports": { "displayName": true, "avatar": true, "bio": true, "links": true, "bioMaxLength": 500, "linksMax": 10 },
  "defaults":  { "displayName": "Ada Lovelace", "avatar": "fileId|null", "bio": "…|null", "links": [{ "url": "https://…", "title": "" }] },
  "override":  { "displayName": null, "avatar": null, "bio": "…|null", "links": [] },
  "source":    { "displayName": "oxy", "avatar": "oxy", "bio": "app", "links": "oxy" },
  "effective": { "displayName": "Ada Lovelace", "avatar": "fileId|null", "bio": "…", "links": [] },
  "linkToOtherProfiles": false, "version": 3 }
```

`PATCH /users/me/app-profiles/:appId`, optional `If-Match: <version>` (`0` = no row yet; a stale one is
**409 `APP_PROFILE_VERSION_CONFLICT`**, `details.version` = the current one):

```json
{ "bio": { "source": "app", "value": "Hello" },
  "displayName": { "source": "oxy" },
  "links": { "source": "app", "value": [{ "url": "https://example.com", "title": "Site" }] },
  "avatar": { "source": "app", "value": "<file id of one of your own files>" },
  "linkToOtherProfiles": false }
```

`DELETE /users/me/app-profiles/:appId` resets every field to Oxy (deletes the row). 404
`APP_PROFILE_NOT_FOUND` for an application without a surface.

## Application routes (one application, its own profile only)

`GET|PATCH /app-profiles/self/users/:userId`. The application is **always the verified credential's**
(`req.serviceApp.appId`, or the user bearer's `oxyToken.applicationId`), never a path, query, body or header value.

| Caller | Read | Write |
|---|---|---|
| Own backend (first-party workload), e.g. Mention | allowed | acts for the person: `X-Oxy-User-Id: <userId>` (`oxy.appProfiles.actingFor({ accountId }).update(userId, patch)`), declared as `oxy:app-profiles` in the registry; no scopes; every supported field |
| Own application's user bearer (application-bound session) | the person's own | the person's own; every supported field |
| Third-party service credential | scope `profile:read` | refused (403) |
| Third-party user bearer | `profile:read` | `profile:<field>:write` for each field in the body (403 `APP_PROFILE_SCOPE_REQUIRED` otherwise) |

The body of `PATCH` is the owner body **without** `linkToOtherProfiles` (400). Both methods answer
`ResolvedAppProfile`:

```json
{ "userId": "…", "accountType": "person",
  "profile": { "displayName": "Ada", "avatar": "fileId|null", "bio": "…|null", "links": [{ "url": "https://…", "title": "" }] },
  "source":  { "displayName": "app", "avatar": "oxy", "bio": "oxy", "links": "oxy" },
  "supports": { "displayName": true, "avatar": true, "bio": true, "links": true, "bioMaxLength": 500, "linksMax": 10 },
  "version": 3 }
```

`accountType` is `person` (personal, bot) or `organization` (organization, project, community, channel):
for JSON-LD `Person` vs `Organization`. `version` is the override's version (`0` when none) and keys the
application's cache. "No surface", "unknown account", "archived account" and "not your account" are one
`404 APP_PROFILE_NOT_FOUND` with one body. Every response is `no-store`.

Errors are `{ "error": CODE, "code": CODE, "message": "…", "details"?: {…} }`.

## Public profile

Every route that answers public user profiles lays the calling application's applicable overrides over each
profile it already returned (`name.displayName`, `avatar`, `bio` and `description`, `links` and
`linksMetadata`) and nothing else, through one function (`showAsCallerApplication`,
`packages/api/src/utils/callerAppProfile.ts`, one read of the overrides for the whole page): `GET
/profiles/username/:username`, `GET /profiles/resolve`, `GET /profiles/search`, `GET /profiles/newest`, `GET
/profiles/:userId/similar`, `GET`/`POST /profiles/recommendations`, `GET /users/:userId`, `POST /users/by-ids`,
`POST /users/search`, and the followers, following, mutuals and moderators lists. So an application reads the
same profile by handle, by id and in a batch: Mention's profile header and its posts' authors (hydrated by
`POST /users/by-ids`) once showed two different avatars. The caller is the verified service credential or
application-bound bearer; an anonymous or unknown caller, an application with no surface and an account with no
override get today's response byte for byte. The answers vary on `Authorization`. The federation documents
(WebFinger, the ActivityPub actor) show the Oxy defaults to everyone, and `GET /users/me` is the account's own
Oxy profile.

## Events and caches

- A profile write broadcasts `{ userId, reason: "profile", fields?, at }` on `OXY_USER_INVALIDATION_CHANNEL`.
  **No application id**: the channel is read by every backend, and naming the application would tell each
  of them which products a person uses.
- An application that holds the `profile:events` capability additionally receives a signed
  `profile.updated` account event addressed to it alone (see [account-events.md](account-events.md)).
- Cache resolved profiles per `(appId, userId, version)` with a short TTL; drop on either signal.

## Privacy

No public surface reveals that two application profiles belong to one account. `link_to_other_profiles`
(default off, per application) records the opt-in that would allow a link between two profiles; **Phase 1
emits nothing from it.** The global username and the public account id still link profiles (ADR 0073, deferred).
