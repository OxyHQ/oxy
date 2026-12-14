# Standard developer commands

Every OxyHQ repository exposes the same five root scripts, all run with `bun run`, so a person, an agent, a pre-push hook and CI run the same command in any repository (owner decision, 2026-12-14). Workspaces behind a root script may be named differently; the root script is the contract.

| Command | Does | Under the hood |
|---|---|---|
| `bun run lint` | Read-only style and lint checks. | Biome (`biome check .`), plus `cargo clippy` where there is Rust (Bloom) and the minimal ESLint some Expo apps keep. |
| `bun run format` | Writes formatting. | Biome (`biome format --write .`), plus `cargo fmt` for Rust. |
| `bun run typecheck` | Type checks. | `tsc` per TypeScript package, `bloom check` for Bloom apps and packages. |
| `bun run test` | Tests. | Each package's own suite, `bloom test`, `cargo test` for Bloom's Rust. Never a bare `bun test` at the root of a repository whose packages use Jest or Vitest. |
| `bun run check` | What CI runs: lint, typecheck and test together, never modifying files. | The three above plus the repository's own validators (`validate:agents-md`, workflow and lockfile checks, `oxy-doctor --ci`), in the repository's order. |

Each repository's `AGENTS.md` carries the same five-line table:

```markdown
| Command | Does |
|---|---|
| `bun run lint` | Read-only style and lint checks. |
| `bun run format` | Writes formatting. |
| `bun run typecheck` | Type checks. |
| `bun run test` | Tests. |
| `bun run check` | What CI runs: lint, typecheck and test together, never modifying files. |
```

Rules:

- **CI and the pre-push hook call `bun run check`.** A CI that splits the gate into parallel jobs (service containers, platform matrices) calls the matching scripts (`bun run lint`, `bun run typecheck`, `bun run test`) in those jobs, and together they are `check`. A pre-push hook may run a cheaper subset only for a reason written next to the hook. Local equals CI: a check CI runs is a script a person can run.
- `check` aggregates; it does not replace the individual scripts, and a failing `check` names which script failed. Nothing in `check` writes files: `lint` is read-only, and the writers are `format` and `lint:fix`.
- Specialised scripts keep their names (`lint:fix`, `test:pg`, `dev*`, `build*`, `validate:*`, deploy helpers). A script that only renamed one of the five (`typescript`, `type-check`, `ci`, `test:all`) is removed, with every reference to it.
- **One Bun.** Every repository pins the same exact Bun in `packageManager` (`bun@1.4.5`), and every workflow sets Bun up with `bun-version-file: package.json`, never a literal version. Container images that run Bun in production keep their own digest-pinned tag; moving them is a deploy change.
- **One Biome.** Every repository pins the same exact `@biomejs/biome` (`2.6.11`) and its root Biome config `extends` the shared base, adding only its own exceptions; see [lint-and-format.md](lint-and-format.md).
- The pins live in `@oxy.so/doctor` (`packages/doctor/src/standards.mjs`). A repository whose Biome config extends `@oxy.so/doctor/biome` gets an `oxy-doctor` error (`standard-scripts`, `bun-pin`, `biome-pin`) when it drifts from this page. A Bun or Biome bump is a doctor release first, then each repository's pin.
- Scripts that read source as text (regex tests, byte-pinned files) must be excluded from the formatter or updated with it; see [lint-and-format.md](lint-and-format.md).

Non-JS exceptions: Kaana is a Go data plane and keeps `make check` (gofmt, build, vet, lint, test, contract) behind its root scripts. Astro is a pnpm and Turbo workspace; check its own `AGENTS.md` for its exact commands.

## oxy

oxy's gate is too large for one job, so `bun run check` is the local aggregate and CI runs the same scripts split across the jobs of `.github/workflows/ci.yml`, which `scripts/ci-scope.mjs` scopes per pull request (the merge queue runs them all):

| Part of `check`, in its order | In CI |
|---|---|
| `validate:no-flat-account-list`, `validate:agents-md`, `validate:i18n` | Guards, the same scripts. |
| `lint`: Biome over the repository, Expo ESLint of accounts and commons, `biome lint --error-on-warnings ./src` of db, stickers and federation | Guards runs `bun run lint`; the platform suite runs the three package lints again. |
| `typecheck`: the API build and its `typecheck:scripts`, the `typescript` script of db, telemetry, utils, stickers and federation, the `typecheck` script of auth, commons and console | API Build and Package Tests (platform, apps), each package's own script after the builds it needs. |
| `test`: every workspace's own `test`, through Turbo | API Tests (four shards, with coverage), Package Tests (platform, apps), and scaffold-smoke for create-oxy-app. The API suite needs the dev Postgres and Redis locally ([local-dev-cursor-cloud.md](local-dev-cursor-cloud.md)). expo-splash's suite runs only locally. |

Only in CI: the rest of Guards (each gate's fixture tests, lockfile sync, release-age excludes, migration gates, secret scan, security audit, deploy-script tests, the cloud.oxy.so Worker with its own lockfile, the OpenAPI and schema-payload gates), the API image smoke, Android, the Bloom packages and the Bun-runtime suites of core and db (`test:bun`). The pre-push hook runs the fast part of Guards on the changed files only ([pre-push-verify.md](pre-push-verify.md)).

oxy stays on `bun@1.4.3` for now. The oxy-api and node images run Bun 1.4.3 (digest-pinned `oven/bun:1.4.3-alpine`, asserted by `.github/scripts/smoke-api-image.sh`), and `scripts/forge-remediation-proof-proposal.mjs` requires the checkout's `packageManager` to equal its reviewed `TRUSTED_BUN_VERSION`. Moving oxy to 1.4.5 is one reviewed change with the image bump and that constant, so `oxy-doctor` reports `bun-pin` for oxy until then.
