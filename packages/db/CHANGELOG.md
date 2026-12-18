# Changelog: `@oxy.so/db`

## 1.9.1

### `uuidv7()` is monotonic within a process

An id made in the same millisecond as the one before (or after the clock stepped back) keeps that
millisecond and takes the previous id's random part plus a random step (RFC 9562 section 6.2,
method 2), so every `generatedId()` sorts after the ones its process made before. Rows written in
one transaction share `created_at`, and a log read in `created_at, id` order came back in the ids'
random order: oxy's authority-order events (`received`, `acknowledged`, `pending_verification`,
`legal_notified`) failed their test now and then. Same format, same columns.

## 1.9.0

### drizzle-orm from `@oxy.so/db/drizzle`

`@oxy.so/db/drizzle`, `@oxy.so/db/drizzle/pg-core` and `@oxy.so/db/drizzle/postgres-js`
re-export `drizzle-orm`, `drizzle-orm/pg-core` and `drizzle-orm/postgres-js` from the copy
this package resolves. Under Bun's isolated linker a package is linked once per context of
its optional peers, so an app and `@oxy.so/db` can each get their own drizzle-orm (Bun 1.4.5
linked three in oxy): two sets of classes and types, so an app's tables and this package's
database stop type-checking against each other. Importing drizzle through these subpaths
gives one copy. oxy's API does, and `scripts/check-drizzle-owner.mjs` keeps every other
package in oxy off `drizzle-orm`. Additive: the `drizzle-orm` peer is unchanged, and an app
that imports `drizzle-orm` directly works as before.

## 1.8.0

### postgres.js 4.x is supported

The `postgres` peer range is now `^3.4.9 || ^4.0.0`. The query deadline's `socket`
hook (`deadlineSocketFactory`) serves both: postgres.js 4.x calls it as
`(options, host, port)` and sets keepalive on the socket it gets back; 3.x calls
it with its parsed options alone. postgres.js 4.x rejects an in-flight query on a
destroyed connection with its own `CONNECTION_CLOSED` error and keeps the cause
as `cause`, so `isQueryDeadlineError` now walks the `cause` chain (3.x rejects
with the `QueryDeadlineError` itself, still matched). Additive; nothing to change
in apps. postgres 4 is published ESM only, so a Jest CommonJS suite loading it
must transform it (this repo's `scripts/jest-esm-only.cjs`).

`preparedStatements` is **not supported on postgres.js 4.x yet**: `createDatabase`
refuses it there with a clear error (checked after the pooler and
`prepare: false` refusals), and it stays as it was on 3.x. It is off by default,
so no app changes behaviour. The mode rests on 3.x semantics that 4.x changes:
one query in flight per connection (4.x pipelines, `max_pipeline` 100), the
round-trip counts of a warm statement, and the error shape of a refused or
vanished statement (`0A000`, `26000`). Porting it (pin `max_pipeline: 1`, read
the 4.x error shape) is future work; until then its live suites
(`prepared.live`, `retryGuard.live`) run on 3.x only. The retry guard needs no
port: 4.x has the fix upstream and `guardRetriedParameters` is a no-op there.

## 1.7.0

### Retried prepared queries no longer corrupt their values (postgres.js 3.x)

postgres.js 3.x serialises a query's parameters in place while writing Bind,
and when the server refuses a prepared statement (`0A000` after a migration
changed its result type, `26000` when it is gone) it retries the same query
with the already-serialised values: `true` is stored as `false`, bytea as the
hex of its hex, `sql.json()` as a jsonb string (porsager/postgres#1197, fixed in
4.0 by #1198, not in 3.4.10). Every tagged-template query is prepared by
default, so any raw query binding those types outside a transaction was
exposed. Every client `openPostgresClient` builds (so `createDatabase`, the
migrator and the test harness) now guards postgres.js 3.x's `Query` class:
`parameters` hands out copies, so a retry binds the caller's values. Installed
once per `Query` class, process-wide (bare `postgres()` clients from the same
copy of postgres.js are covered too), and a no-op on postgres.js 4.x and on
`bun-sql`. A pool built without `openPostgresClient` can call the new export
`guardRetriedParameters(client)`. Additive; nothing to change in apps.

## 1.6.0

### `entityIdParam`: one route-param guard for entity ids

`entityIdParam(name | names, { status })` is an Express middleware (typed
structurally, no `express` dependency) that answers `{ error: { code, message } }`
when a route param is not a live entity id (`isLiveEntityId`: legacy 24-hex or
uuid v7). `status` is `400` (default, `bad_request`) or `404` (`not_found`) for
routes that must not distinguish a malformed id from a missing row. It replaces
the hand-rolled `if (!isLiveEntityId(id)) return ...` guards. Additive.

## 1.5.0

### The migration gate checks the folder, and a branch's migrations rebase in one command

Two branches cut from the same base both generate migration N. When the first
lands, the second's number collides, its journal `when` is older than main's (so
every database that applied main's skips it in silence) and its snapshot diffs
against a schema that no longer exists. That was caught at deploy, by
`planLedgerRun`, after the image was built — or not at all when only the
snapshot was wrong.

- **`oxy-db-check-migration-locks` now also runs `migrationJournalProblems`.**
  Every migration after the app's `--after` baseline must have the next number
  and `idx`, a `when` newer than the entry before it, its `.sql` file, and — when
  it has a snapshot — one whose `prevId` is the newest snapshot before it; a
  `.sql` file the journal does not list fails too. Apps get it by upgrading; no
  new CI step. Every Oxy app's folder on main passes at its own baseline.
- **New bin `oxy-db-rebase-migrations`** (`rebaseMigrations`): after
  `git merge origin/main`, it reads the branch's migrations from the branch ref,
  resets the folder to `--onto`'s, writes them back under the next numbers with
  newer `when`s and chained snapshots, and regenerates the last snapshot with
  `--generate` (default `npx --no-install drizzle-kit generate`), keeping the
  hand-written SQL and reporting whether drizzle-kit's matches it (exit 1 when it
  does not). The result is staged, not committed.

## 1.4.0

### Every postgres.js client gets a statement timeout and a query deadline

A connection whose server vanished without a FIN or RST (a dropped NAT entry, a
failover) used to make its next query hang until the kernel abandoned the
socket, about 15 minutes; keepalive cannot help while a request is
unacknowledged, and postgres.js has no query timeout. Every postgres.js client
this package opens (`createDatabase`, the migrator, `@oxy.so/db/testing`) now
goes through the new `openPostgresClient`, which adds, each overridable:

- `statement_timeout` = `statementTimeoutMs`, default **300 000 ms** (5 min),
  sent at connect. `0` sends none.
- a client-side **query deadline**, `queryDeadlineMs`: a connection the server
  sends nothing on for that long after a request is destroyed, its queries
  reject with `QueryDeadlineError` (`code: 'QUERY_DEADLINE_EXCEEDED'`,
  `isQueryDeadlineError`), and the pool opens a fresh one. Default: the larger
  of `statementTimeoutMs` and 300 000, plus 30 000 (330 s by default). Off when
  `statementTimeoutMs` is `0`, unless set explicitly.
- TCP keepalive after 30 s idle (`keep_alive`; postgres.js: 60) and
  `connect_timeout` 10 s (postgres.js: 30).

**Long work raises `statementTimeoutMs`, and the deadline follows.** A one-shot,
backfill or index build whose statements run past 5 minutes passes
`statementTimeoutMs` (e.g. `3_600_000`, or `0` for none). A transaction that
raises its own `SET LOCAL statement_timeout` above 300 s must raise the pool's
`statementTimeoutMs` (or `queryDeadlineMs`) too. Set the statement timeout with
`statementTimeoutMs`, not `client.connection.statement_timeout`: only the former
moves the deadline.

The migrator is unchanged in effect: `statement_timeout` 120 s, raised per file
by `-- oxy:statement-timeout=`, and its deadline is derived from the longest
marker in the journal. `openOwnedConnection` now takes an options object
(`onnotice`, `runtimeParameters`, `statementTimeoutMs`, `queryDeadlineMs`).

`driver: 'bun-sql'` gets the statement timeout only: `Bun.SQL` has no socket
hook for the deadline.

## 1.3.0

### Fix: 1.2.0 silently skipped a migration whose journal `when` goes backwards

**Do not run 1.2.0 against a journal whose `when` values are not strictly
increasing** (two branches generate migrations; the one generated first merges
second). 1.2.0 applies one migration per transaction, and drizzle applies only
entries newer than the newest recorded `created_at` — so the out-of-order entry
was stepped over, and the run still logged `Applied N` because the post-apply
check compared against the high-water mark. 1.3.0 applies such entries together
in one transaction and re-checks the ledger by membership, so a skipped entry
fails the run. Check a journal with: every `entries[i].when` > every earlier one.

### Fix: 1.2.0 could not migrate from a read-only root filesystem

1.2.0 built a journal-prefix folder under `tmpdir()` for every step, so a
migrator running with a read-only root (`docker run --read-only`, a read-only
ECS task) failed in `mkdtempSync` before applying anything. 1.3.0 writes
nothing to disk: it reads each migration once with drizzle's
`readMigrationFiles` (the same statements and hash drizzle records) and applies
its statements and its ledger row in one transaction.

### The migration lock gate ships with the package: `oxy-db-check-migration-locks`

1.2.0 bounds a lock to one migration; the gate that keeps that one migration
short lived only in oxy's `scripts/`. It is now in the package, so every app
runs the same rules oxy-api does:

- **`oxy-db-check-migration-locks`** (bin): `--migrations=<drizzle folder>`
  (default `drizzle`), `--after=<n>` (required: migrations numbered at or below
  it are already applied and not checked), `--hot-tables=a,b` (the tables read
  on nearly every request). Exits 1 listing every problem. Rules: a foreign key
  onto an existing table is `NOT VALID` (validated later); a migration that
  takes ACCESS EXCLUSIVE on a hot table does no backfill or index build in the
  same file; an index on a hot table is `IF NOT EXISTS`; statement-timeout
  markers are legible. Waiver: `-- oxy:lock-review=<reason>` in the file.
- New exports from `@oxy.so/db/migrate`: `checkMigrationLocks`,
  `migrationLockProblems`, `LOCK_REVIEW_WAIVER`. Node builtins only, so a gate
  can import the source before `bun install`.

## 1.2.0

### `runMigrations` commits each migration on its own, under `lock_timeout`

On 2026-10-16 oxy-api applied seven migrations in ONE transaction (drizzle's
`migrate()` wraps every pending migration in a single `BEGIN … COMMIT`). The
first took an ACCESS EXCLUSIVE lock on `applications` and held it for the 93
seconds the others spent backfilling `files`; every per-request read of
`applications` queued behind it (16 AAS on the shared RDS, 503s in every
product that calls Oxy fail-closed).

- **One transaction per migration.** The runner hands drizzle a folder ending
  at the next pending migration, one at a time, so a migration's locks are
  released when it commits. Ledger rows are byte-for-byte what a whole-folder
  run writes. A failure leaves the earlier migrations of the run applied (they
  were committed) — every migration must already stand on its own.
- **`lock_timeout`** (default 3 s, `lockTimeoutMs`) on every statement, so a
  migration that cannot get its lock gives up instead of queueing every reader
  of the table behind its wait.
- **Retry with backoff.** A lock timeout (`55P03`) or deadlock (`40P01`) rolls
  the migration back and retries it from the top: up to 8 attempts, full jitter
  over 1 s doubling to a 30 s ceiling (`lockRetry`). Out of attempts, the run
  fails naming the migration.
- **`statement_timeout`** (default 120 s, `statementTimeoutMs`). A migration
  that needs longer declares it in its own file:
  `-- oxy:statement-timeout=600s` (whole seconds, at most 3600). An illegible
  marker is refused before any connection is opened.
- New exports from `@oxy.so/db/migrate`: `readMigrationStatementTimeouts`,
  `isLockContention`, `lockRetryDelayMs`, the defaults.
- `openOwnedConnection` takes optional server runtime parameters.

## 1.1.1

### Fix: `driver: 'bun-sql'` stored every drizzle `jsonb()` write as a jsonb string

**Data-corrupting on 1.1.0 for any caller that left `prepare` at `Bun.SQL`'s
default (`true`) or passed `prepare: true`.** drizzle's `jsonb()` (and
`json()`) column `JSON.stringify`s the value before binding it; on a PREPARED
statement `Bun.SQL` 1.4.3 learns from the server that the parameter is `jsonb`
and JSON-encodes that string again. `{"a":1}` was stored as the jsonb string
`"{\"a\":1}"`: `jsonb_typeof` returns `'string'`, and `->`, `@>` and any index
on the column see a string. drizzle's reader `JSON.parse`s the string back, so
every read through drizzle looked right and a drizzle-only round-trip test
passes. postgres.js was never affected.

- Every `Bun.SQL` client this package opens (`createDatabase`, the migrator,
  `ensureExtensions`, the test harness) is now opened with `prepare: false`,
  whatever the caller passed. Unprepared, `Bun.SQL` sends the text untyped and
  the server parses it as JSON, exactly as on postgres.js. The cost is a
  re-plan per statement, the same as behind a transaction-pooling proxy.
- `BunSqlClientOptions.prepare` is narrowed from `boolean` to `false`, and
  `prepare: true` throws before any connection is opened (for an untyped or
  cast caller). **A caller passing `prepare: true` no longer typechecks**:
  delete the option or pass `false`. This narrowing is deliberate in a patch
  release; the combination it removes corrupts data. A `?prepare=` in the
  connection string cannot turn it back on (`Bun.SQL` forwards it to the
  server as a runtime parameter, which the server refuses at connect).
- Raw queries on the returned `Bun.SQL` `client` are unprepared too: bind
  `JSON.stringify(value)` (with `::jsonb`) for a jsonb parameter. An object
  bound directly is sent as `[object Object]` and refused loudly by the server.
- New live suite `jsonb.live.test.ts` asks the SERVER (`jsonb_typeof`, `->`,
  `->>`, `@>`) what each driver stored for an object, an array, a string, a
  string that is JSON text, a number and NULL, on insert and on update, and
  pins the reason: raw prepared `Bun.SQL` still double-encodes.

**Repairing rows a 1.1.0 bun-sql handle wrote.** Only rows written through a
prepared `bun-sql` handle are affected; a genuine jsonb string value cannot be
told apart from a double-encoded one by type alone, so check the column's
expected shape first. For a column that never legitimately holds a top-level
string, this is idempotent:
`UPDATE t SET col = (col #>> '{}')::jsonb WHERE jsonb_typeof(col) = 'string';`

## 1.1.0

### Opt-in Bun SQL driver (`driver: 'bun-sql'`)

Bun-run applications can drive this package through Bun's built-in client
(`Bun.SQL`, via `drizzle-orm/bun-sql`) instead of postgres.js. postgres.js stays
the default and its path is unchanged; nothing switches on `typeof Bun` by
itself, and the package still loads under Node (`import('@oxy.so/db')`), which
never loads a Bun module.

- `createDatabase({ databaseUrl, schema, driver: 'bun-sql', client })` returns
  `{ db: OxyBunSqlDatabase<TSchema>, client: BunSqlClient }`, synchronously, like
  the default. `client` takes `BunSqlClientOptions` (Bun's names: `max`,
  `idleTimeout`, `maxLifetime`, `connectionTimeout`, `tls`, `prepare`,
  `connection`; each names its postgres.js equivalent). Shut it down with
  `client.close({ timeout })`. No postgres.js type appears on this overload.
- `runMigrations({ ..., driver: 'bun-sql' })` runs the same steps in the same
  order — target-database guard first, then the ledger checks, phase planning,
  extensions, apply and the post-apply re-read — through `Bun.SQL` and
  `drizzle-orm/bun-sql/migrator`, which writes the same ledger table and rows.
  A database half-migrated by one driver is finished correctly by the other.
  `Bun.SQL` has no NOTICE hook, so `logger.debug` gets no server notices there.
- `ensureExtensions(url, extensions, { driver })`,
  `createTestDatabase({ ..., driver })` and `dropTestDatabase(url, { driver })`.
- **Widened, not changed:** `readAppliedMillis`, `readLastAppliedMillis`,
  `assertPostgresMigrationsCurrent`, `readAppliedRows`, `verifyMigrationLedger`
  and `assertMigrationTarget` now take a `RawSqlClient` (anything with
  `unsafe(query)`), which a postgres.js `Sql` and a `Bun.SQL` both satisfy.
  Existing calls typecheck unchanged.
- **Fix that bun-sql needed:** `sqlStateOf`, `constraintNameOf` and the
  `is*Violation` predicates read `Bun.SQL`'s error shape (SQLSTATE in `errno`,
  constraint in `constraint`, `code` always `ERR_POSTGRES_SERVER_ERROR`).
  Without it every bun-sql constraint failure read as "not a violation".
- Running under Node with `driver: 'bun-sql'` throws a clear error naming the
  option. New exports: `DatabaseDriver`, `DATABASE_DRIVERS`,
  `DEFAULT_DATABASE_DRIVER`, `RawSqlClient`, `BunSqlClient`,
  `BunSqlClientOptions`, `OxyBunSqlDatabase`, `CreateBunSqlDatabaseOptions`,
  `EnsureExtensionsOptions` (from `/migrate`), `DropTestDatabaseOptions` (from
  `/testing`).

### Also in this release (merged after 1.0.0)

- `runMigrations` takes an optional `requiredAppliedTags`: named journal entries
  that must already be in the ledger with their exact SQL hashes before
  planning. `assertAppliedMigrations` (from `/migrate`) is the check on its own.
- `findSchemaInvariantViolations` no longer reports `mongoose_artifact` (an
  `_id` or `__v` column). `check` stays typed `string`, so no consumer's types
  change, but a schema gate that relied on that check no longer fails on those
  columns.

## 0.2.0

### Licence: this package moves to the Breathe License 1.0

**Breaking, and a genuine narrowing rather than paperwork.** `@oxy.so/db` is now
licensed under the Breathe License 1.0, identifier `LicenseRef-Breathe-1.0`. The
code, the API surface and the behaviour are unchanged in this release; it exists
to carry the licence change.

What changes for you:

- **Non commercial use stays free**, perpetually and irrevocably while you comply.
- **Commercial use now requires a paid licence.** The trigger is revenue, and it
  includes purely internal use inside a business that earns revenue.
- **If you deploy it, you publish the corresponding source.** That binds everyone,
  including paying customers, and cannot be bought out of.
- **Attribution is required of everyone** and cannot be waived.
- **Cooperatives, nonprofits, educational institutions, public bodies and worker
  owned businesses pay no fee.**

This is **source available, not open source**. It fails clause 6 of the Open
Source Definition because commercial use is conditional on payment. Automated
licence scanners report it as unknown, and GitHub shows it as "Other".

**Nothing here is retroactive, and it could not be.** `@oxy.so/db@0.1.0` was published
under AGPL-3.0-only and stays AGPL-3.0-only forever for anyone who has it. They may keep
using it, commercially, at no charge, indefinitely, and may fork it. A licence
change binds future versions only.

`@oxy.so/db` is below 1.0.0, where semver puts the breaking position in the minor and
`^0.1.2` does not accept `0.2.0`. Bumping the minor is the same signal a major
gives a 1.x package: nobody picks this up without editing their manifest.

### Added

- A `LICENSE` carrying the full Breathe License text with its Parameters filled
  in, and a `NOTICE`.

### Still outstanding

- The Licensor's jurisdiction of incorporation, registration number and the
  governing law are **visible placeholders**. They are not guesses, and must be
  filled in before the commercial arm can invoice.
