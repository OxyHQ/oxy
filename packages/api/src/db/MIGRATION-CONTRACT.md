# Database contract — binding invariants

The API's only database is PostgreSQL. This file records the invariants the
schema and its migrations must hold. Read it before changing the schema or
auditing a schema decision. `schema/CONVENTIONS.md` holds the per-table
conventions that follow from it.

Stack: Drizzle ORM over **`postgres.js`** (`drizzle-orm/postgres-js`), migrations
applied by `src/db/migrate.ts` (never `drizzle-kit migrate` in production — the
CLI cannot reach the runtime image). Package manager: bun only.

## Prime directive

Nate's two hard constraints, in his words:

1. **"no quiero perder los vínculos relacionales de nada"** — no relational link may be lost.
2. **"no quiero tricky things, no arrastrar cosas porque sí, todo limpio, eficiente y bien
   estructurado sin cosas innecesarias"** — nothing carried along without a reason.

When they conflict, STOP and escalate rather than resolving it silently.

## Design the schema as Postgres

**Forbidden:** a compatibility layer that mimics another data-access API so call
sites can stay unchanged; embedded id arrays as `jsonb` instead of junction
tables; `jsonb` as a dumping ground for anything that has a known shape; a
document version counter (`__v`); dead tables; denormalized counters a JOIN can
answer (one reviewed exception, maintained by a trigger: see Settled decisions).

**Required:** real FK constraints with an explicit `ON DELETE` decided per relation;
junction tables for many-to-many; `NOT NULL` where the data is actually always
present; partial unique indexes for "unique when present"; an explicit expiry
column plus a documented sweep for time-based retention; `tsvector` + GIN for
full-text search.

Standing repo rules apply: no `as any`, no `@ts-ignore`, no `!`, no `any` in
signatures, no silent `catch {}`, no TODO/FIXME, no `console.log`.

## IDs — decided, do not relitigate

Legacy 24-char hex ids are kept **verbatim** in `text` columns, so every FK holds
by construction. Ids are also published externally (DIDs, the signing input of
every signed record, printed Oxy ID QRs, `cloud.oxy.so/<fileId>` URLs cached by
remote fediverse instances), so changing them is unfixable from our side.

New rows: **uuid v7**, generated in the application (PG17 has no native
`uuidv7()`).

**No `isValidObjectId` guard where it only screens an id's shape** — a `text` id
that matches no row is simply not found, so the guard has no reason to exist.
Keep explicit validation only where a 400 is a real documented contract;
otherwise a malformed id returns 404. Any guard written for the 24-hex shape
alone rejects uuid v7 ids.

**SECURITY:** `mediaPrivacyService.ts` must never gate block/restrict checks on
a 24-hex shape. There, `false` means NOT BLOCKED / NOT RESTRICTED, so a
shape guard that rejects a uuid v7 id is a fail-open bypass of block and
restrict enforcement on media, with no error and no log.

## Settled decisions

- **`signed_records.envelope`, `validation_votes.envelope`, `validation_requests.payload`
  are `jsonb`.** Verification re-canonicalizes from the PARSED value
  (`packages/protocol/src/envelope/canonicalJson.ts` sorts keys at every level), so
  jsonb's reordering, duplicate-key collapse, number reformatting and unicode
  unescaping are representation-only. Measured, not reasoned. One hazard, and it is
  the correct failure mode: a NUL byte in any string fails the INSERT loudly.
- **`users.following[]` / `followers[]` are deleted** — `user_follows` is the single
  authority for the social graph.
- **PostGIS is adopted** (Nate's explicit decision). `user_locations` keeps written
  `latitude`/`longitude` columns and the spatial column is
  `GENERATED ALWAYS AS (ST_MakePoint(longitude, latitude)::geography) STORED` plus a
  GiST index — never a separately-written geo column, because a coordinate-ordering
  mistake is the defect to prevent and a generated column makes the swap
  unrepresentable. Any spatial test must verify ORDERING against an independently
  checkable real-world distance: a lat/lon swap yields a plausible point in the wrong
  hemisphere, so a test asserting only "a row came back" passes against the exact bug.
- **`mailboxes` stores its three folder counters, and only a trigger writes them**
  (Nate's explicit approval, 2026-10-20: the escalation the "denormalized counters"
  rule demands). `total_messages`, `unseen_messages` and `size_bytes` replace a
  per-request aggregate over the account's whole `messages` set. Measured, not
  inherited: 53 ms → 0.08 ms for `listMailboxes` and 49 ms → 0.06 ms for the quota
  read on a 200 000-message account, against 15 ms and 12 ms for the best
  index-only alternative (table in `schema/mailboxes.ts`). The Mongo counters drifted
  because eighteen write sites `$inc`ed them by hand; here no application code
  writes them. Statement-level AFTER triggers on `messages` (`0206`,
  `schema/mailboxCounters.ts`) fold each statement into per-mailbox deltas inside
  the writing transaction. NULL means "not counted yet"; a reader falls back to the
  aggregate until `src/scripts/backfill-mailbox-counters.ts` has counted it. A new
  stored counter anywhere follows the same shape (a trigger, never a write-site
  increment) and needs the same measurement and approval.
- **`storage_account_usage` is each account's stored bytes, written only by
  triggers** (`0284`; required after the 2026-12-03 incident). Admission locks and
  reads that one row; nothing on a request path sums `files` or `file_variants`.
  Measured on production: the sum's ownership predicate scanned all 7.5M `files`
  rows for an account with two files. A row with `backfilled_at` NULL is
  reconciled from the account's own indexed rows before it is trusted. Lock order
  for every writer: content hash, `files` row, usage row, reservation row; no
  object-storage call while a usage row is locked.
- **There is no non-transactional fallback.** Multi-write paths run in a real
  transaction in every deployment.
- **Hidden columns are `protectedColumns.ts`.** Drizzle enumerates columns
  explicitly, so a bare `select()` would leak them.

## Every migration declares which side of a deploy it runs on

One line, in the `.sql` file, no default:

```sql
-- oxy:deploy-phase=pre    additive; correct against BOTH the image serving and the one arriving
-- oxy:deploy-phase=post   drops/renames/narrows; only correct once the new image is live
```

The deploy applies them itself — `pre` before the rollout, `post` after — so the
ordering is not something anyone has to remember. `scripts/check-migration-phases.mjs`
fails the pull request when a migration omits the marker or when the deploy stops
applying migrations; `@oxy.so/db`'s `migrate/phases.ts` carries the full reasoning.

Two rules follow, and both bite:

- **Split expand and contract into separate migrations.** A file that adds a column
  and drops another has no single correct side. `0013_users_account_categories` is
  the model: it adds and carries the data, and leaves the drop of
  `organization_category` to its own later migration.
- **A `pre` migration must never land behind an unapplied `post` one.** The ledger
  records progress as a high-water mark and cannot skip an entry, so the migrator
  REFUSES that pending list rather than picking a half that breaks one of the two
  images. Land such a pair in separate releases.

Do NOT edit an already-applied migration to change its SQL. Adding the phase marker
to the fourteen that predate it was safe only because drizzle stores the file hash
but never compares it — pendingness is `created_at` versus the journal's `when`
(verified in `drizzle-orm@0.45.2`, `pg-core/dialect.cjs`).

## Every migration keeps its locks short

Every Oxy app shares ONE Postgres, and oxy-api reads `applications`, `users`,
`sessions` and friends on nearly every request. On 2026-10-16, 0170–0176 ran in
one transaction: 0170 took an ACCESS EXCLUSIVE lock on `applications` and held it
for the 93 s the rest spent backfilling `files` — 16 AAS of lock waits and 503s in
every product that calls Oxy fail-closed.

What the migrator does (`@oxy.so/db` ≥ 1.2.0, `migrate/locks.ts`):

- **One transaction per migration.** A migration's locks are released when IT
  commits, so a failed run leaves the earlier migrations applied — each must stand
  on its own.
- **`lock_timeout` = 3 s** on every statement, then retry of the whole migration
  with exponential backoff and full jitter (1 s doubling to 30 s, 8 attempts).
  While an ACCESS EXCLUSIVE request waits, every reader queues behind it, so the
  migration yields instead of waiting.
- **`statement_timeout` = 120 s.** A migration that needs longer declares it on one
  line: `-- oxy:statement-timeout=600s` (at most 3600). Never on a migration that
  also alters a hot table.

What the author does (`scripts/check-migration-locks.mjs` enforces the first three
for every migration after 0179; the rules are `@oxy.so/db`'s `checkMigrationLocks`,
which every other app runs as the `oxy-db-check-migration-locks` bin with its own
baseline and hot tables):

- **Foreign keys onto existing tables are added `NOT VALID`** and validated in a
  LATER migration with `ALTER TABLE … VALIDATE CONSTRAINT …` (SHARE UPDATE
  EXCLUSIVE: readers and writers keep going). Same for CHECKs on large tables.
- **Hot-table DDL goes in its own migration.** ADD COLUMN, DROP/ADD CONSTRAINT and
  every other ALTER on a hot table take ACCESS EXCLUSIVE; nothing slow (UPDATE,
  DELETE, INSERT … SELECT, an index build on an existing table) shares its file.
  The scope CHECKs drizzle regenerates on `applications`, `application_credentials`
  and `application_workload_identities` when a scope is added are exactly this —
  keep that migration to the CHECKs alone. Hot tables: the `HOT_TABLES` list in the gate.
- **Indexes on existing hot or large tables are built `CONCURRENTLY` out of band
  first**, and the migration is `CREATE INDEX IF NOT EXISTS` plus an invalid-index
  guard (the 0170/0174 pattern). drizzle runs every migration inside a transaction,
  so `CONCURRENTLY` cannot appear in a migration file; the out-of-band runbook is
  `docs/engineering/per-owner-asset-rows.md`.
- **Backfills are batched, or run as a one-shot task** — never one statement over
  a whole large table in a deploy.
- A reviewed exception says why in its own file: `-- oxy:lock-review=<reason>`.

## Renumbering a migration after another one lands first

Two open PRs that each add the next migration collide on the number when the first
merges. `oxy-db-rebase-migrations --onto=origin/main --generate="<drizzle-kit generate>"`
(`@oxy.so/db` ≥ 1.5.0) does steps 1 and 3 after a `git merge origin/main`: it
renumbers the branch's migrations, makes each `when` newer than the one before,
chains the snapshots and regenerates the last one, keeping the hand-written SQL and
saying whether drizzle-kit's matches. The rebuild (2), stepwise snapshots (4) and the
proof (6) still apply, and `oxy-db-check-migration-locks` fails a PR that skipped this.
By hand, renumber from a tree that is **already rebased and rebuilt**, or its
snapshots describe the wrong schema and CI fails at `API Build`:

1. Rebase onto `origin/main` first. Resolve the journal by taking main's
   `meta/_journal.json`; delete your `NNNN_*.sql` and `meta/NNNN_snapshot.json`.
2. Rebuild `@oxy.so/db`, `@oxy.so/contracts` and `@oxy.so/core` **after** the rebase
   (`bun run build` in each). `drizzle-kit` reads the schema through their `dist/`:
   a `dist/` built before the rebase carries the old enums, and the snapshot
   silently loses what main added since (it happened: `users_kind_check` lost
   `'community'`, so CI wanted a `DROP/ADD CONSTRAINT` migration nobody wrote).
3. `bun run db:generate -- --name <name>` (or `--custom` for hand-written SQL) with a
   dummy `DATABASE_URL`; it never connects. Then put your reviewed SQL, with its
   `-- oxy:deploy-phase=` marker, over the generated file. Keep the snapshot.
4. A migration that changes schema in steps (columns, then a default) needs one
   snapshot per step: generate each with the schema as it was at that step.
5. Replace the old number in comments and in any test that reads the file by name.
6. Prove it the way CI does, from a clean install:
   `bun install --frozen-lockfile && bunx turbo run build --filter=@oxy.so/api && bun scripts/check-drizzle-snapshot-sync.mjs`.
   `node scripts/check-drizzle-snapshot-sync.mjs` on a warm tree can pass when CI fails.

## Verification — evidence, not assertion

Run each package's OWN `bun run test`; `bun run build` must be run from
`packages/api`, not the repo root (the root has no `build` script and reports a
misleading `error: Script not found "build"`).

**The API wire format must not change.** Every ecosystem app consumes oxy-api and
will not be rebuilt for weeks. Prove response parity for endpoints you touch.

Mutation-test load-bearing assertions: break the thing the test guards, confirm the
test goes red AND names the offending path, then restore the file **in place** and
verify byte-identical. `node_modules` is hardlinked and shared machine-wide — never
leave a mutation live.

Report gaps explicitly. A stated gap is worth more than a confident summary.
