# Pre-push checks

`git push` runs the fast CI guards on your own machine first. A push that fails one
never reaches GitHub, so it never becomes a pull request, takes no CI slot and
expels nobody from the merge queue. It is the FIRST filter, not the gate: CI runs
everything again, because a hook can be skipped and differs per machine.

It is deliberately not `bun run check` (the standard aggregate, [standards.md](standards.md#oxy)):
`check` builds the workspaces and runs every suite, the API's against Postgres and Redis,
which takes many minutes and a database. A hook that slow gets skipped, so the hook keeps
to the checks that cost seconds; run `bun run check` yourself before a large change.

## How it turns on

`bun install` runs the root `prepare` script (`scripts/install-git-hooks.mjs`), which
sets `core.hooksPath` to the committed `.githooks/`. Nothing else to do, for a
person or for an agent. It does nothing, and never fails the install, in CI, in a
Docker build or tarball (no `.git`), or in a clone whose owner already chose another
`core.hooksPath`.

## What it runs

`scripts/pre-push.mjs`, on the files this push changes (against the remote branch, or
against `origin/main` for a new branch). Only what costs seconds and needs no network
or database; the slow suites (API Jest, platform, apps) stay in CI.

| Check | When |
| --- | --- |
| Biome on the changed files | a `.ts/.tsx/.js/.json/.css` file changed |
| Lockfile sync | a `package.json` or `bun.lock` changed |
| Migration phases, journal order, locks | `packages/api/drizzle/` changed |
| First-party permission vocabulary (ADR 0066) | a `packages/**` TypeScript file changed |
| AGENTS.md budget | an `AGENTS.md` changed |
| Secret scan | always |

Typically 2 to 5 seconds. `bun run verify` runs the same checks by hand against
`origin/main`.

## Which Bun

The pinned one, never the `bun` first on PATH. The hook asks `oxy-pinned-bun`
(`packages/doctor/src/pinned-bun.mjs`, published in `@oxy.so/doctor`) for the Bun the
root `package.json` pins in `packageManager`, puts it first on PATH and runs every check
under it. A check under another Bun fails for nothing or tests the wrong thing: the
lockfile check regenerates `bun.lock` with whatever `bun` it finds, and under a global
1.4.5 it rewrote oxy's 1.4.3 lockfile on a clean main.

It uses the `bun` on PATH when that already is the pin, else the cached copy in
`~/.cache/oxy/bun/<version>-<platform>/` (`$XDG_CACHE_HOME` when set), else it fetches
that version from the npm registry into the cache (integrity-checked, a few seconds,
once). Offline with an empty cache the push fails with the exact command that fills the
cache. It never falls back to another version. CI reads the same pin
(`bun-version-file: package.json`).

Every OxyHQ repository's hook does the same, through its `@oxy.so/doctor` devDependency
(`node_modules/@oxy.so/doctor/src/pinned-bun.mjs`); the hook and the snippet are in the
[Doctor README](../../packages/doctor/README.md#the-pinned-bun-for-git-hooks).

## Rules it follows

- A check passes only when it exits 0. A non-zero exit, an end by a signal (a killed
  tool) or a run past its time limit (20 minutes unless the check names its own
  `timeoutMs`; the hung check is stopped with everything it started) fails it, whatever
  it printed. A pinned Bun that cannot be had (above) stops the push too. Only a tool
  that cannot be started at all, no base to compare with, or an unexpected error lets the
  push through with a warning, so a broken installation never blocks anyone. Why: in Bloom's hook a rustfmt that hung and was killed counted as passed.
- The checks read the working tree, so they speak only for the commit that is checked
  out. Pushing another branch from here is not checked.
- It understands `git push origin HEAD`: git hands the hook `HEAD`, not
  `refs/heads/<name>`.
- Deleting a branch and pushing a tag are never checked.

## Skipping

`OXY_SKIP_PRE_PUSH=1 git push` skips one push. `--no-verify` works too. CI runs every
check regardless, so a skipped push only moves the failure to CI, where it costs a
slot and can expel a queue entry.

## Adding a check

Add an entry to `CHECKS` in `scripts/pre-push.mjs` (the files that wake it, the command)
and a case to `scripts/test-pre-push.mjs`, which Guards runs. Keep it to seconds with
no network; anything slower belongs in CI.
