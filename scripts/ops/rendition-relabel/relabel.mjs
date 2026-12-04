// file_rendition_requests: move federated, media-cache and import rows from `fresh`
// to `bulk` (oxy #2369's renditionLaneFor), 10k rows per committed batch.
// Run as an ECS one-shot from the worker's live task definition, off-peak only,
// with guard.py watching from outside (it stops this task on a trip).
// MODE=forward (default) or MODE=inverse (the exact rollback).
// Runs as `bun /tmp/relabel.mjs` from packages/api inside the worker image, where
// `require` resolves the API's own `postgres` dependency (an `import` from /tmp
// would not).
// biome-ignore lint/style/noCommonJs: see above
const postgresModule = require('postgres');
const pg = postgresModule.default ?? postgresModule; // postgres 4 is ESM: require() hands back the namespace
const postgres = pg.default ?? pg;
const MODE = process.env.MODE === 'inverse' ? 'inverse' : 'forward';
// Only requests made BEFORE the lane rule went live (oxy #2369, deployed 2026-11-29
// 16:31:09 UTC) are this script's to move. Everything requested after it was given
// its lane by renditionLaneFor, so the forward run never touches it and the inverse
// never moves it back: the bulk lane was empty before #2369 (read-only count,
// 2026-11-29), so a pre-cutoff request in bulk can only be one this relabel moved.
const CUTOFF = '2026-11-29T16:31:09Z';
const BATCH = 10_000,
  SLEEP_MS = 2_000,
  SYNCREP_MAX = 5;
const sql = postgres(process.env.DATABASE_URL, {
  max: 1,
  idle_timeout: 5,
  connection: { statement_timeout: 60_000, application_name: `rendition-relabel-${MODE}` },
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (o) =>
  console.log(`RELABEL ${JSON.stringify({ at: new Date().toISOString(), mode: MODE, ...o })}`);
let total = 0;
for (let batch = 1; ; batch++) {
  // PS commits wait for the standbys: do not add to a SyncRep queue.
  for (;;) {
    const [{ n }] =
      await sql`select count(*)::int n from pg_stat_activity where wait_event = 'SyncRep'`;
    if (n <= SYNCREP_MAX) break;
    log({ waiting: 'syncrep', n });
    await sleep(5_000);
  }
  const from = MODE === 'forward' ? 'fresh' : 'bulk',
    to = MODE === 'forward' ? 'bulk' : 'fresh';
  // One statement = one transaction (autocommit): nothing long-lived around the loop.
  const rows = await sql`
    update file_rendition_requests set lane = ${to}
     where file_id in (
       select r.file_id from file_rendition_requests r join files f on f.id = r.file_id
        where r.lane = ${from}
          and r.requested_at < ${CUTOFF}::timestamptz
          and (f.purpose = 'federation-media-cache' or f.metadata->>'source' in ('federation', 'import'))
        order by r.requested_at, r.file_id
        limit ${BATCH})
       and lane = ${from}
       and requested_at < ${CUTOFF}::timestamptz
    returning file_id`;
  total += rows.length;
  log({ batch, moved: rows.length, total });
  if (rows.length === 0) break;
  await sleep(SLEEP_MS);
}
log({ done: true, total });
await sql.end();
