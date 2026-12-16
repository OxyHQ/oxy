/**
 * drizzle-orm, from the one copy @oxy.so/db is built on.
 *
 * Code in this repository imports drizzle only through `@oxy.so/db/drizzle` (and its
 * `/pg-core` and `/postgres-js` subpaths), never `drizzle-orm` itself:
 * `scripts/check-drizzle-owner.mjs` holds that in CI. Why: under Bun's isolated linker a
 * package is linked once per context of its optional peers, so the API and this package can
 * each get their own copy of drizzle-orm (Bun 1.4.5 links three). Two copies are two sets of
 * classes and types: the API's tables and this package's database stop type-checking against
 * each other, and a spy or `instanceof` on one copy never sees the other. Re-exporting from
 * here makes every importer use the copy this package resolves.
 */
export * from 'drizzle-orm';
