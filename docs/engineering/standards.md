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
