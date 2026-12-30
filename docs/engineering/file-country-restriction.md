# Limiting an Oxy file to some countries

`cloud.oxy.so` (the `oxy-cloud` Worker over R2, `workers/cloud`, ADR 0047) serves any public file by its
address, from any country. Two things limit a file by country, through ONE marker the Worker reads
and ONE record, `file_geo_restrictions`:

| kind    | set by                                          | object metadata (R2 user metadata) | meaning                                 |
|---------|-------------------------------------------------|------------------------------------|-----------------------------------------|
| `block` | an authority's order (`legalModeration/`, §2.3 of `docs/moderation/legal-flows-design.md`) | `geo-block: DE,FR` or `*` | not served in those countries; `*`: nowhere |
| `allow` | an application, for its own files (below)       | `geo-allow: US,CA`                 | served ONLY in those countries          |

## What the Worker does

`serveObject` (`workers/cloud/src/index.ts`) reads both markers from the object (and from the cached
copy: the Worker keeps them in the response headers `x-oxy-geo-block` / `x-oxy-geo-allow`, stripped
before the response leaves) and answers `451 UNAVAILABLE_FOR_LEGAL_REASONS` with `Cache-Control:
private, no-store` when the viewer's `request.cf.country` is refused. The check runs on every answer
AFTER the cache lookup, so the edge copy (keyed by path alone) is never served to a refused viewer.

- **Fail closed.** An object carrying either marker is refused to a viewer whose country is unknown:
  no `cf` data, `XX` or Tor's `T1`. (Before this, a `geo-block` object was served to such a viewer.)
- Both markers must permit the viewer.
- What a restricted object answers to a viewer it does serve is `private`, at most an hour fresh and
  never `immutable` (`restrictedCacheControl`), so no intermediary hands one country's copy to another
  and a browser asks again within the hour. An unmarked object is served exactly as
  before: public, to everyone.
- HLS: the playlists AND every segment carry the marker. Segments are not rendition rows; the
  playlist is their only record (`services/hlsPlaylist.ts`), so marking reads each rendition playlist.

## An application limiting its own files

An Oxy application that declares `oxy:files` write (ADR 0066) and lists the account in
`contentAccountIds` (`seedOxyApplicationsSpecs.ts`: the organizations whose files are the product's,
e.g. `@mention` for Mention Watch's films) may limit that account's files. No new scope, grant or
credential: it is the call it already makes to store those files, acting for the account with the
person who operates it as the requester.

```
PUT    /api/assets/service/user-media/:fileId/countries   { "allowedCountries": ["US", "CA"] }
GET    /api/assets/service/user-media/:fileId/countries
DELETE /api/assets/service/user-media/:fileId/countries
```

Headers, as for the other `/assets/service/user-media` calls: the service credential,
`X-Oxy-User-Id: <content account>`, `X-Oxy-Requester-Id: <operator>` and
`X-Owner-User-Id: <content account>`. The SDK: `oxy.assets.actingFor({...}).setUserMediaCountries(account, fileId, countries)`,
`.userMediaCountries(...)`, `.clearUserMediaCountries(...)`.

Answer (all three): `{ "id", "allowedCountries": string[] | null, "applied": boolean }`.

- `allowedCountries`: 1–60 assigned ISO 3166-1 alpha-2 codes (plus Cloudflare's `XK`), any case in,
  upper case out. `UK` (it is `GB`), `XX`, `T1`, `*` and an empty list are refused (400): to hide a file from everyone, make it private.
- The list REPLACES the one this application set before; the same list again writes nothing.
- `applied` is true once every object the CDN serves for the file (original, renditions, HLS
  segments) carries the limit. The PUT marks inline for up to 20 s; a large ladder is finished by the
  sweep, and a rendition that becomes ready later (a video's ladder arrives rung by rung) is marked by
  the sweep within a minute (`reconcile-application-geo-restrictions`): read the GET until
  `applied` is true, and again after the file's renditions are ready, before relying on it.
- 403: the caller is not an Oxy service acting for `X-Owner-User-Id`, or that account is not one of
  its own content accounts (never a person's files, never another application's account). 404: the
  file is not a live file of that account (also for another account's file: no probing).
- A file that is not public has nothing on the CDN; the limit is recorded and applied if it becomes
  public (`applied` is true meanwhile).
- DELETE lifts this application's limit; an authority's order on the same bytes stays.

Objects are content-addressed and shared by every file holding the same bytes, so a limit on one file
limits the shared objects for all of them, and an object carries what ALL restrictions on those bytes say
together (every `block` united, every `allow` list intersected; no country left means `geo-block: *`).

## Edge copies

The Worker trusts the markers in a cached copy's headers, so a copy cached BEFORE an object was marked
(or after its marker was removed) would say otherwise. Marking therefore purges `cloud.oxy.so`'s edge
copies of the objects it changed through Cloudflare's purge API (`CLOUDFLARE_CACHE_PURGE_TOKEN`, as every
purge): all of a restriction's objects the first time, only the changed ones after. A failed purge fails
the marking, which the sweep retries. Marking also re-reads the restrictions afterwards and marks again
if another process changed them meanwhile, so the last writer of the objects wrote the policy in force.

## Cost

Marking is one `HEAD` and, only when the marker changes, one in-place `CopyObject` per object. The
sweep never re-reads a file whose renditions and row are unchanged since it was marked, so a catalog of
thousands of films is not re-scanned every hour (an authority's `block` is still re-checked hourly: it
is rare).

## Known limits

- Deleting the limited file: the sweep re-marks the surviving public copies of the same bytes from what
  stands without it, then lifts the record. A row removed from the database outright (cascade) before
  the sweep sees it is not recovered; a surviving copy then keeps the marker until its next marking.
- An object over 5 GiB cannot have its metadata rewritten in place (S3 `CopyObject`): the file stays
  `applied: false` and the error is logged. Not an issue for the media Oxy serves today.
- A rendition is public until the sweep marks it (a minute). A caller that publishes a title only after
  its stream is ready and `applied` is true never names such an address to a viewer.
- A public file served from origin when no `public/` copy exists yet (legacy backfill) is not on the CDN;
  it is not limited by this.
