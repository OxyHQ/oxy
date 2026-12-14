# oxy (the Oxy SDK, formerly OxyHQServices)

Oxy platform monorepo (`@oxy.so/sdk`), Bun workspaces + Turbo. Kaana is the
inference API; Oxy is the platform plus the Oxy Console, where every API key
(Alia, Kaana, Mention) is issued; Alia is the assistant with its own permanent
product API.

Read `docs/README.md` first; `docs/adr/` binds. Budgeted by `bun run validate:agents-md`: one line per rule, evidence at its pointer. Org-wide standards: [engineering standards](https://github.com/OxyHQ/oxy/blob/main/docs/engineering/standards.md).

## Commands

| Command | Does |
|---|---|
| `bun run lint` | Read-only style and lint checks. |
| `bun run format` | Writes formatting. |
| `bun run typecheck` | Type checks. |
| `bun run test` | Tests. |
| `bun run check` | What CI runs: lint, typecheck and test together, never modifying files. |

CI splits `check` across parallel, scoped jobs and adds what needs CI (API image, Android, Bloom): which part runs where is in docs/engineering/standards.md#oxy.

```bash
bun install --frozen-lockfile --minimum-release-age=0
bun run build:all                   # turbo, dependency order
cd packages/<pkg> && bun run test   # one package; never a bare `bun test`
bun run build && bun pm pack        # local package check, in the package; never npm pack
```

## Rules

Pointers: files in `docs/engineering/`; a bare `#anchor` is in `package-rules.md`.

**Build** — build-and-deploy.md#commands
- Run each package's own `bun run test`; only `auth`, `ship` and `node` are `bun test`.
- Shared versions live in `workspaces.catalog` as `"catalog:"`.
- Pack with `bun pm pack`, never `npm pack`.
- Anything that re-resolves passes `--minimum-release-age=0`; first-party packages are exempt from the quarantine by exact name in `bunfig.toml`.
- Publish by merging a version bump: Release packages runs on every push to main (shared `npm-release.yml`, OIDC) once CI passed on that SHA; never from a laptop — #publishing
- TS strict; Biome formats and lints (`bun run lint`; SDK `src/` `--error-on-warnings`); commit `bun.lock` with its `package.json`; path-scope `git add`, never `git add -A` — #coding-standards

**Package boundaries** — #package-boundaries
- `@oxy.so/contracts` and `@oxy.so/core` never import `react`, `react-native` or `expo-*`.
- `@oxy.so/services` is the Bloom package alone (17.0.0: no JavaScript, React or Expo); React and Expo apps pin 15.x until they are on Bloom. `@oxy.so/api` takes auth from `@oxy.so/core/server` only.
- A module naming an OPTIONAL peer never reaches the root barrel: own export subpath.
- Never hand-write `declare module '<pkg>'` for a package with types or `@types/` — #ambient-shims
- ESM builds of core and contracts contain no `require()` — #esm-builds
- Client code (core's client entries) imports contract VALUES from `@oxy.so/contracts/client`, never Zod; root schemas are for servers — core `clientEntriesZodFree.test.ts`
- Client code loads the identity stack only via `import('@oxy.so/core/crypto')` (core: `../crypto/index`), one lazy root — core `rootEntryGraph.test.ts`
- Peer ranges on third-party packages that ship breaking majors have an UPPER bound; first-party `@oxy.so/bloom` is deliberately open (`>=`) so apps always run the latest — #peer-ranges

**Runtime traps**
- Never ship a `\p{…}` regex atom in anything that runs on Hermes; transpile with `regexpu-core` — #hermes-property-escapes
- `@oxy.so/core`'s crypto polyfill imports nothing that reaches `@noble/*`; it runs before anything else — #crypto-polyfill-order
- Align native-module versions UP and add them to `expo.install.exclude` — build-and-deploy.md#architecture

**Identity, auth, privacy** — auth-and-identity.md#auth--session-contract
- Own Oxy apps use shared sessions/workload authority, never app scopes, consent or agent per-app levels; retain account boundaries and external grants — docs/auth/first-party-platform-access.md
- First-party never asks people for permissions, tasks or consent; an Oxy service acts for a person on its registry `actsForPeople` declaration via `actingFor`; permissions are for third parties — docs/adr/0066
- A gate on a service's scope or capability calls `hasServiceAuthority`/`hasServiceCapability` (utils/serviceAuthority.ts), never the lists: Oxy's own services hold every one with no grant or provisioning; CI's `check-service-capability-gates.mjs` refuses a hand-read gate — docs/adr/0066#capabilities-2026-12-14
- Own Oxy apps' operator keys are declared in code (`operatorPermissions` in `seedOxyApplicationsSpecs.ts`, applied by the seed) and held by the owning org's roles; never per-person Console grants or env lists — docs/adr/0056
- `displayName` is optional; the one fallback is the handle via `getNormalizedUserHandle` — #user-identity-contract
- A username is lowercase; a capital is refused (`USERNAME_NOT_LOWERCASE`), never folded, and a capital in a profile URL is a 301 — docs/adr/0074
- Zero cookies on every origin, `auth.oxy.so` included; no third-party cookies, iframes, FedCM, `prompt=none` or silent redirects.
- The SDK never navigates the top-level window on its own; silent restore is deleted, not gated.
- ONE Oxy account root with a registered `clientId` (Bloom: core's `OxyAccount` and services' `OxyAccountSheet`; React on 15.x: `OxyProvider`); no app-local restore or sign-in screen.
- An account without a key signs in inside the dialog by email code or link, optional password, optional TOTP; no passkey, no auth.oxy.so window but the bridge — docs/adr/0030
- Passwords only through `password.service.ts` (scrypt); TOTP secrets sealed by `secretBox`, backup codes HMAC'd; never logged or returned — auth-and-identity.md#accounts-without-a-key--email-code-password-authenticator-adr-0030
- Password, TOTP, Commons link and deletion need a fresh `reauth` for that action (password or emailed code, + TOTP) — docs/adr/0030
- App backends use `OxyServer` (`@oxy.so/core/server`) and its `middleware.*`; no local auth middleware; socket rooms from `socket.user.id`.
- App backend clients use `oxyServices.createLinkedClient({ baseURL })`; no local token plumbing.
- Never `new Model(req.body)` or spread `req.body` into an update; whitelist fields.
- Loopback origins stay trusted in ALL environments via `isLoopbackOrigin`; never gate on `NODE_ENV`.
- NEVER persist a user IP, raw, hashed or geo-derived; rate-limit keys go through `hashedIpKey` — platform-features.md#no-ip-invariant
- Never `pm clear`, Clear storage or uninstall Commons on a device holding a real identity: it loses the key unless Block Store or the phrase restores it; siblings have their own UIDs and cannot touch it — platform-features.md#on-device-testing-safety
- No Oxy Android store deletes a UID-shared Keystore key; `OxyEncryptedPrefs` rebuilds only its own file — docs/identity/device-backup.md

## Terminology

`OxyServices` (namespaced: `oxy.users.get`, `oxy.assets.upload`) · `OxyServer` (backends) · `OxyProvider` (the ONE provider) · `useOxy`/`useAuth` · `OxyAccountDialog` (switcher + sign-in) · bottom sheet (auth uses the dialog) · `LogoIcon`/`LogoText`.

## Read before touching

- Auth, sessions, IdP: `docs/auth/index.md`, then `auth-and-identity.md`
- Inference/agents: `docs/inference/request-routing.md` — one-shot AI: Oxy → Kaana; agents/chat: Alia → Oxy → Kaana; provider credentials only in Kaana; sole signed origin `https://kaana.ai`
- In `docs/engineering/`: packaging/Docker/AWS `package-rules.md`, `build-and-deploy.md` · SDK internals `sdk-patterns.md` · local dev `local-dev-cursor-cloud.md` · git diffs/rebases `measurement-traps.md`

## Testing, PRs, secrets

- Run `bun run lint` and the touched package's `bun run test` before pushing; `bun run validate:agents-md` after editing any `AGENTS.md`.
- `bun install` turns on a pre-push hook that runs the fast CI guards; `OXY_SKIP_PRE_PUSH=1 git push` skips one push — docs/engineering/pre-push-verify.md
- Open a PR from a branch; merge with the repo's flow (bare `gh pr merge <n> --squash`, never `--delete-branch` with a merge queue).
- Secrets come from the deploy environment and `.env` files, never committed or printed; `*_DATABASE_URL` values are never echoed.
- A secret is never in a tracked file, script, doc, test or example (a test builds a key-shaped value at runtime); `scripts/check-secret-scan.mjs` refuses one on push and in CI, and GitHub push protection on the server. Never bypass either; if one leaks, rotate first, then clean up.
- Env vars are secrets and per-deployment endpoints only; limits, ids, origins, flags and gates are code constants (runtime-changing ones DB config), never a new variable, `vars.*` or task-definition entry — build-and-deploy.md#environment

## More

- [SDK usage, i18n, publishing](docs/engineering/oxy-sdk-usage.md) · [npm releases](docs/npm-releases.md) · [lint and format](docs/engineering/lint-and-format.md) · [application roles](docs/auth/application-roles.md) · [Postgres and Drizzle](docs/postgres-and-drizzle.md) · [agent team](docs/engineering/agent-team-workflow.md)

## The owner's Mac

- Never install or start emulators, AVDs, Android system images or iOS Simulator runtimes, nor downloaded automation browsers (Playwright, Puppeteer, chrome-headless-shell), nor SDKs, toolchains, caches or global tools a task does not need and the owner has not approved. CI is where emulators, simulators and automated browsers run.
- To try an app on a device use the owner's Pixel 10 Pro over wireless adb (`adb devices`; if it is not listed, ask the owner to connect it, never fall back to an emulator). Test the web in the Pixel's Chrome over the same adb (remote debugging) or ask the owner to look. With no device, say what could not be verified.
- What a task creates (worktrees, dev servers, build dirs, scratch copies, logs) is named, removed when the task ends and reported.
- The shared checkouts (`~/Developer/OxyHQ/{Bloom,Mention,oxy,Allo}` on `main`; Gemies, Peable and FAIRWallet on `bloom`) are read-only mirrors of origin: nobody edits, commits, stashes or syncs there; all work happens in a worktree and lands through the merge queue. One LaunchAgent, Bloom's `scripts/update-mirrors.sh` (installed once with `bash ~/Developer/OxyHQ/Bloom/scripts/install-mirror-updater.sh`), fetches and fast-forwards them every minute; a mirror with local changes, on another branch or not fast-forwardable is left untouched and named in `~/Developer/OxyHQ/MIRRORS-STUCK.txt` (move that work to a worktree). Why: agents who edited or synced the shared trees by hand left stale copies that silently undid published fixes.
- No archives: never save a branch or a worktree as a bundle, patch or copy. An unmerged branch is either still useful (it gets a pull request) or superseded or abandoned (it is deleted). Why: archives piled up as unread copies (25 GB) nobody restored.

Owner: Oxy platform team. Last reviewed 2026-11-14.
