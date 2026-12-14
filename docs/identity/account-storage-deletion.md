# Account deletion: the account's stored uploads

> Related: [Account events](account-events.md) · OxyHQ/Mention#1178 · OxyHQ/Mention#1169

Oxy stores every upload made through the file manager: photos, video, avatars,
and post media for every app (Mention's post media are bare Oxy file ids). This
page covers what happens to those files when their owner deletes the account.

## What happened before

`files.owner_user_id` is `ON DELETE CASCADE`, so `DELETE /users/me` removed the
account's asset rows (`files`, `file_variants`, `file_links`) together with the
only record of where the bytes were. Nothing removed the stored objects. A deleted
person's originals, renditions and HLS segments stayed in the media bucket, and
a public one stayed reachable on `cloud.oxy.so` at its content-addressed key. On
the archive path (an account kept for financial records) the rows survived as
well.

## What happens now

In the same transaction that deletes or archives the account,
`recordAccountStorageDeletion` (`packages/api/src/services/accountStorageDeletion.service.ts`)
reads the storage keys of every asset the account owns and writes them to
`storage_object_deletions`. If the deletion rolls back, nothing is recorded.
If it commits, the keys have been captured before the cascade drops them.

The same transaction also covers the files owned by every **application** the
account owns (`files.owner_application_id`, ADR 0043). Their rows are removed on
every path, the hard delete included: no cascade reaches them
(`ON DELETE RESTRICT`), and the `users` cascade that deletes the applications
would otherwise be refused. Their ledger rows are keyed `app:<applicationId>`.
Before that, in the same transaction, each of the account's applications is
deleted the way a developer's console delete does it (ADR 0043 D8,
`deleteAccountApplications`): marked `deleted`, its references removed, its
files tombstoned and owed, and the applications still using them told
`file.deleted`.

| Path | Asset rows | Storage |
|---|---|---|
| Hard delete (`retained: false`) | Removed by the `users` cascade | Recorded, then deleted by the worker |
| Archive for retention (`retained: true`) | Removed explicitly in the archive transaction (the cascade never fires) | Recorded, then deleted by the worker |
| Managed account archived (`DELETE /accounts/:id`: organization, project, bot, channel) | Removed explicitly in the archive transaction, as above | Recorded, then deleted by the worker |

A managed account's archive is permanent (a closure fence, no restore) and
announces `account.deleted` too (`accountService.archiveAccount`, see
[Account events](account-events.md)), so its uploads go the same way.

Uploads are optional data, not financial records. Nothing financial references
an asset, so the archive keeps none of them.

`accountStorageDeletion.worker.ts` then deletes the objects. It runs in every
API task, and is always on.

- **Targets.** Each recorded target is either the original (`content/…/<sha256>.<ext>`)
  or the asset's variant directory (`variants/<y>/<m>/<pp>/<sha256>/`). The
  directory is deleted as a prefix because it also holds the HLS segments that a
  video's playlists name and no `file_variants` row lists. Both spellings of
  every target are deleted: the base key and its CDN `public/` copy. A public
  asset can carry a legacy backfilled copy.
- **Idempotent and convergent.** S3 answers a delete of a missing key with
  success, so a re-run after a crash, or two tasks racing a lapsed lease,
  deletes nothing twice and fails on nothing. Recording the same account twice
  records each target once (unique on account, kind and target).
- **Retries without a dead letter.** A failure backs off (1 minute, doubling,
  capped at 6 hours) and retries indefinitely, with `attempts` and `last_error`
  on the row. A permanent fault such as a revoked IAM grant converges once it
  is fixed instead of abandoning the bytes. `countPendingStorageDeletions()`
  reports the backlog.
- **Bounded.** 25 rows per batch, and a prefix yields after 20 pages of 1,000
  keys and resumes on the next attempt.
- **The CDN purge** is part of completing a row; see
  [Purging the Cloudflare edge](#purging-the-cloudflare-edge) below.

## Purging the Cloudflare edge

The edge keeps a public object for up to a year, so removing it from R2 is not
enough: its `https://cloud.oxy.so/<path>` URL has to be purged too. The worker
does it with the same Cloudflare helper every per-file delete uses
(`cdnPurge.ts`: purge by URL, `MAX_URLS_PER_REQUEST = 100` to a request, zone and
token from `getCdnInvalidationQueue()`, no new configuration) and tracks it in
the ledger, in `storage_object_deletion_purges` (one row per owed URL, deleted
with its `storage_object_deletions` row):

1. **Record, then delete.** Before the worker deletes an object whose key is
   `public/…`, it records the object's URL as owed. For a variant directory it
   records each page of keys it lists before deleting that page, because a key
   is in no listing once deleted. If the record cannot be written, nothing is
   deleted and the row retries.
2. **Purge in batches** of at most 100 URLs per request, outside the content-hash
   lock, each URL forgotten as Cloudflare accepts its batch. The account's
   objects, HLS segments and playlists are all covered, in whichever of the
   `public/` and bare spellings the worker deleted (the edge serves
   `public/<key>` at `/<key>`, so the bare key has no URL of its own).
3. **Complete only when nothing is owed.** The row gets its `deleted` or
   `retained_shared` outcome after the purge. A purge that fails (a 5xx, a 429,
   a timeout) leaves the remaining URLs recorded and the row retrying on the same
   backoff as a failed delete (1 minute, doubling, capped at 6 hours, no dead
   letter, `attempts` and `last_error` prefixed `CDN purge:`). By then the
   objects are already deleted, so a failing Cloudflare never leaves bytes in the
   bucket, and a retry only purges what is left.
4. **Idempotent.** Purging a URL twice is harmless, a re-run row purges again at
   worst, and recording an owed URL twice records it once.

**Shared bytes are not purged.** Storage and URLs are content-addressed and shared
by every owner of identical bytes. A spelling a live asset still uses is not
deleted (`retained_shared`, above), so its URL is never recorded and never
purged: a viewer of the other owner's file keeps its cached copy. A spelling no
live asset uses (for example the deleted owner's public copy while another
owner holds the same bytes privately) is deleted and its URL purged. The one
edge: if identical bytes are re-uploaded between a delete and a retried purge,
the owed URL is still purged. That costs one origin fetch and serves the same
bytes, since a purge only empties the cache.

**Credentials.** None added. The purge uses the `CLOUDFLARE_CACHE_PURGE_TOKEN`
secret the API task already carries (SSM `/oxy/oxy-api/CLOUDFLARE_CACHE_PURGE_TOKEN`,
bound in `deploy-aws.yml` and the worker's task definition) and the `oxy.so`
zone id in `cdnInvalidation.ts`. While the token is unset (local development, CI)
the worker records and purges nothing and logs one warning; the objects are still
deleted.

**The in-memory queue still runs.** Every `S3Service.deleteFile` also enqueues
the key in the process-wide purge queue (`cdnInvalidation.ts`), a fast path
whose entries are lost on a restart and dropped after repeated failures. The
ledger above is the guarantee; the queue's duplicate request is harmless.

Monitoring: `[StorageDeletion] CDN purge complete` logs the row id, account id,
outcome and URL count; `[StorageDeletion] Delete failed; will retry` logs
`phase: 'cdn-purge'` for a purge that is retrying; `countPendingCdnPurges()`
reports the URLs still owed.

## What is kept, and why

| Kept | Why |
|---|---|
| System-owned assets (`files.system_owner`: the federation avatar cache and the remote-media cache) | Keyed by a remote URL, not by a local account. No account deletion reaches them. |
| An owned asset attached to a message in **another person's** mailbox (`message_attachments`, `no action`) | That message is the other person's data. On a hard delete this reference already refuses the whole deletion (behaviour from before this change). On an archive the asset is kept with the message that uses it. |
| An owned asset used as an **app listing screenshot** (`app_listing_screenshots`, `RESTRICT`) | Belongs to the published listing. Same treatment as above. |
| Bytes a **live asset with the same content** still uses (`outcome = 'retained_shared'`) | Storage is content-addressed and upload dedup is global. Someone who uploads the same bytes after the deletion is given the same key, and those bytes are then their upload, not the deleted account's. The worker checks for a live asset whose original or rendition is the target before deleting. For a variant directory it checks for any live asset with that content. |
| Completed `storage_object_deletions` rows: account id, target keys, outcome | Proof the deletion ran. Swept 30 days after completion (`STORAGE_OBJECT_DELETION_RETENTION_SECONDS`, `db/expiry.ts`). An unfinished row is never swept. |

**Dedup caveat.** Before an account is deleted, upload dedup hands later uploaders
of identical bytes the FIRST uploader's file id. When that first uploader is
deleted, the row cascades and other accounts' references to that id stop
resolving. That was already the case before this change, and deleting the bytes
follows the row. Fixing it means giving each uploader their own asset row over
shared bytes, which is a separate change.

## Timing and copies outside the bucket

- **When.** The worker polls every 30 s, so
  the objects normally go within about a minute of the deletion.
- **In-process caches.** `fileCache` entries are invalidated on the task that
  served the deletion. Other tasks' entries expire within 5 minutes, and by then
  the row no longer exists.
- **The CDN.** Public objects are served by `cloud.oxy.so`, a Cloudflare Worker
  over the R2 bucket (ADR 0047), with `Cache-Control: public, max-age=31536000,
  immutable`. Deleting the origin object purges nothing at the edge, so the
  worker purges the URLs itself: see the next section. The by-id redirect
  (`cloud.oxy.so/<fileId>`) is cached by the Worker for at most the hour its
  `Cache-Control` says, a 404 is never cached, and after the purge the content
  URL it points to answers 404; the account deletion does not purge those
  redirects by tag (Cloudflare limits tag purges to 5 requests a minute, and the
  window is an hour at most).
- **Bucket versioning.** The media bucket is Cloudflare R2 (`oxy-files`, ADR
  0047), reached through its S3 API. R2 has no object versioning, so a delete is
  final and leaves no non-current version behind. (The `oxy-*-media-usw2-*` S3
  buckets this page used to describe are no longer the media store.)
- **Backups.** Postgres backups (14 days) contain the deleted rows, including
  storage keys, until they age out. They contain no media bytes.

## Verifying a deletion

For an account id `U`:

```sql
select kind, target, outcome, attempts, completed_at, last_error
from storage_object_deletions where account_id = 'U';
```

Every row should be `completed_at is not null`, with outcome `deleted` or
`retained_shared`. A row with a growing `attempts` and a `last_error` is
retrying. Fix the cause (usually R2 permissions, or a Cloudflare purge refusal:
`last_error` starts with `CDN purge:`) and the row converges.

The purge still owed for the account (empty once converged):

```sql
select d.kind, p.url
from storage_object_deletion_purges p
join storage_object_deletions d on d.id = p.deletion_id
where d.account_id = 'U';
```

Tests: `packages/api/src/services/__tests__/accountStorageDeletion.test.ts` (the
recording, the worker, the guard, retry and lease),
`accountStorageDeletion.cdnPurge.test.ts` (the purge: batching, retry, partial
progress, idempotency, a failing purge never blocking the delete, shared bytes),
`cdnPurge.test.ts` (the helper) and
`packages/api/src/routes/__tests__/usersDeleteAccountStorage.test.ts` (both
`DELETE /users/me` outcomes and a refused deletion), against a real Postgres. No
real account is deleted to test this.
