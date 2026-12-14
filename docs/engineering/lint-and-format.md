# Lint and format: Biome

Every Oxy JS/TS repository formats and lints with Biome, one version for all: `@biomejs/biome` `2.6.11`, pinned exactly in the root `package.json` and in the `$schema` URL of its Biome config. The shared base config ships in `@oxy.so/doctor` (`packages/doctor/biome-base.json`; not named `biome.json`, which Biome would read as a nested config of oxy itself): single quotes, semicolons, 2 spaces, line width 100, `"preset": "recommended"`, `organizeImports` off, VCS integration with `useIgnoreFile`, Markdown and YAML formatting off (Biome 2.6 turned both on by default; a repository that formats them opts in), and the ignores every repository shares (`node_modules`, `.worktrees`, `dist`, `coverage`, `.expo`, `.next`, `drizzle/meta`, `*.generated.*`). Each repository's root `biome.json` or `biome.jsonc` extends it and adds only its own exceptions:

```jsonc
{
  "$schema": "https://biomejs.dev/schemas/2.6.11/schema.json",
  "extends": ["@oxy.so/doctor/biome"],
  "linter": { "rules": { "suspicious": { "noExplicitAny": "warn" } } }
}
```

with `@oxy.so/doctor` in the root `devDependencies`. Objects merge with the base, and Biome appends a repository's `files.includes` to the base's list, so a repository that needs more ignores lists only its own (`"!path"`, each with its reason); never repeat `"**"`: it re-includes what the base excludes and is a `noBiomeFirstException` error (verified on Biome 2.6.11 in oxy). Once a repository extends the base, `oxy-doctor` fails it when its Biome, Bun or root scripts drift from [standards.md](standards.md). A Biome bump is a doctor release (the base's `$schema` and `BIOME_VERSION` move together), then each repository's pin.

Commands are the standard root scripts in [standards.md](standards.md): `bun run lint` (`biome check .`, read-only), `bun run format` (`biome format --write .`) and `bun run lint:fix` (`biome check --write .`). CI runs `bun run check`, which runs `lint` and never writes. The mass-format commit of each repository is listed in its `.git-blame-ignore-revs`.

Rules that were warnings or absent when a repository adopted Biome were baselined to `warn` instead of fixed, with a comment in the config. Tightening them is follow-up work; do not widen the baseline.

## What still runs ESLint, and why

- **Expo frontends:** a minimal `eslint.config.js` keeping only what Biome has no equivalent for: `eslint-plugin-expo`'s `no-env-var-destructuring` and `no-dynamic-env-var` (they catch `EXPO_PUBLIC_*` reads that Metro cannot inline and silently ships as `undefined`), and in some repositories the React Compiler rules from `eslint-plugin-react-hooks`. The repository's root `lint` script runs that package's `lint` after Biome. Repositories whose app never had ESLint use GritQL plugins instead (`biome-plugins/*.grit`, for example Alia, Moovo and Noted).
- **`@oxy.so/app-preset/eslint` and the `create-oxy-app` templates** still ship a full ESLint configuration, because they serve other apps; a scaffolded app trims it to the minimal form above.
- **Repositories with a non-Expo ESLint need** (for example the website) run `eslint .` after Biome in `lint`.

## Traps

- **Ignore worktrees with `"!.worktrees"`, never `"!**/.worktrees"`.** The `**/` form matches the worktree's own path, so a run inside `<repo>/.worktrees/<name>` checks zero files and passes vacuously.
- **Run the formatter until a pass changes nothing.** Some Biome releases only settle member chains and comment-after-`case` blocks on a second pass, so a single `format --write` can leave `biome ci` red.
- **Bare `bunx biome` without `@biomejs/biome` installed fetches npm's unrelated `biome` package** (an env-var manager), which lints nothing. Run Biome after `bun install`, call `./node_modules/.bin/biome`, or use `bunx @biomejs/biome@<pinned version>`. A CI log without Biome's `Checked N files` line means Biome did not run.
- **Bare `expo lint` only covers `app/`, `components/` and `src/`.** It skips files such as `lib/config.ts`, where `EXPO_PUBLIC_*` reads live. Use `expo lint .`.
- **Tests and gates that read source as text break on reformatting** (quote style, wrapping): regex or `toContain` source tests, mutation anchors, sha256-pinned files, byte-for-byte generated output, bundle-size budgets, i18n catalogs that must equal `JSON.stringify(x, null, 2)`. Exclude those files from the formatter in the Biome config with a reason beside each, or update the reader before formatting the file.
- **Squash-only merge queues rewrite the format commit's SHA.** After the merge, point `.git-blame-ignore-revs` at the squash commit in a follow-up PR.
- **Write PR bodies with the Write tool or a quoted heredoc (`<<'EOF'`).** An unquoted heredoc executes every backticked command in the body.
