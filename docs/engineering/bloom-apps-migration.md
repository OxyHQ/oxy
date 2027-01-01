# oxy's own apps on Bloom: console, accounts, auth, commons

> **Historical plan.** Work on the `.bloom` migration has stopped. Use the
> [Expo and React guide](oxy-sdk-usage.md#expo-and-react) for current apps.
>
> **Plan histórico.** La migración a `.bloom` se canceló. Para el desarrollo actual,
> sigue la [guía de Expo y React](oxy-sdk-usage.md#expo-and-react).

## Resumen

- **Qué**: llevar a Bloom las cuatro apps React que quedan en oxy (`packages/console`, `packages/accounts`,
  `packages/auth`, `packages/commons`). `@oxy.so/services` 16.0.0 quita las pantallas React; mientras no estén
  portadas, las cuatro fijan `@oxy.so/services` 15.x de npm.
- **Cómo**: desde el código original, pantalla por pantalla (codemod donde se pueda), sobre las piezas de Bloom y del
  paquete Bloom de OxyServices; nada de capturas como fuente. Cada pantalla está hecha cuando coincide con producción
  lado a lado en móvil (412×915) y escritorio (1440×900), en el Chrome del Pixel y en solo lectura.
- **Orden** (decidido por el dueño el 2026-12-11):
  1. **console** (solo web, para desarrolladores; el menor riesgo),
  2. **accounts web** (accounts.oxy.so), luego su app Android,
  3. **auth** (auth.oxy.so; revisión de seguridad aparte y prueba de punta a punta de OAuth contra un cliente que no
     sea de producción),
  4. **commons**, al final y con su propio plan: es la app nativa que guarda la clave de identidad de cada persona
     (Android/iOS, sin web). Instalar encima un build mal firmado obliga a desinstalarla y la clave se pierde.
- **Lo que le falta a Bloom** (antes o durante cada app): cabeceras de seguridad en el Worker web (CSP con los hashes
  de los scripts en línea, HSTS, `frame-ancestors`, `Referrer-Policy`, `Permissions-Policy`); DataTable, las tarjetas
  de gráficas, StatBar y CodeBlock dibujados en el DOM; publicar al `window.opener` y cerrarse (la ventana de OAuth).
  A OxyServices le faltan la pantalla de consentimiento, el selector de cuenta del IdP, la aprobación de dispositivo y
  de enlace de correo, el carril QR de Commons y aceptar una invitación.
- **Despliegue**: cada app web pasa a ser el Worker que escribe `bloom build web` (console y accounts ya son Workers;
  auth deja Pages). **Sin betas**: se prueba en local (servidor de desarrollo y el Pixel, lado a lado con producción,
  en solo lectura) y, cuando todo coincide y el dueño lo confirma, CI despliega directamente a producción. Nunca desde
  el portátil.
- **Decisiones del dueño** (al final, «Decisions»): sesiones, todo el mundo vuelve a iniciar sesión una vez (sin migrar
  `oxy.auth.v1`); se borran `/authorize?token=` y `/scan-qr` de accounts; `/authorize` de auth muestra solo códigos de
  error de la lista permitida, como `/login`.

---

## Why and scope

`@oxy.so/services` 16.0.0 removes the React account UI (PR #2560). Mention and Gemies already draw it from the Bloom
package (`packages/services/bloom.json`). The four oxy apps below are the last React consumers; until each is ported it
pins `@oxy.so/services` 15.x from npm. The end state: no React, React Native, Expo or NativeWind in any of them, and the
services package's React leftovers (`OxyProvider`, the sheet router, `OxyConsentScreen`…) deleted with their last user.

Owner rules that bind every port: Bloom owns UI patterns (one Button, Surface, TopToolbar…; an app never copies one);
pure flow layout (stacks, gap, padding, sticky; no margins, absolute, z-index or spacer boxes); theming set once and
inherited; no shadows; correct from the first paint; port from the original code, never from screenshots; no new
screens or routes without asking; keep each app's vocabulary.

## Inventory (from the `bloom` branch, 2026-12-11)

| App | Today | Platforms | Size (non-test) | Deploy | Host |
| --- | --- | --- | --- | --- | --- |
| console | Expo Router 58, static web export | web | ~32k lines (17k components, 4.6k locales) | Worker `oxy-console`, assets only (`deploy-cloudflare.yml` › `deploy-console`) | console.oxy.so |
| accounts | Expo Router 58, `output: 'static'` | web, Android, iOS | ~19k lines | web: Worker `oxy-accounts` (`deploy-accounts`, then `smoke:csp`); Android: `android-release-apps.yml` (`accounts-android`); OTA: `publish-update.yml` | accounts.oxy.so |
| auth | Vite + React Router 7 + react-native-web | web | ~4.5k lines (+5k tests) | Pages `oxy-auth` (`deploy-auth`, then `smoke:idp`) | auth.oxy.so |
| commons | Expo Router 58 | Android, iOS (no web) | ~32k lines (+13k tests) | Play via `android-release-apps.yml` (`commons-android`); OTA via `publish-update.yml` | none |

### console (`packages/console`)

Behind `RequireOxyAuth prompt="hard"`; `(shell)` is `OnboardingGate` + `ConsoleShell` (Bloom AppShell: sidebar,
bottom bar, command menu; entries in `lib/navigation.ts`).

| Route | Screen |
| --- | --- |
| `/` | dashboard: onboarding checklist, 30-day KPIs, charts |
| `/playground` | `/v1/responses` with a pasted `oxy_sk_` key: output, parameters, receipt |
| `/usage` | requests, errors, tokens: stats, charts, table |
| `/models` | tabs: catalogue, routing profiles |
| `/billing`, `/billing/plans`, `/billing/spend`, `/billing/charges`, `/billing/budgets`, `/billing/audit` | balance, profile, auto-recharge, invoices, top-up; subscriptions and credit plans; spend by app/model/provider/environment; holds and charges; budgets and alerts; the ledger |
| `/clarity`, `/clarity/{search,indexing,jobs,news,sites,usage}` | the Clarity product (`@clarity.surf/sdk`, `api.clarity.surf`) |
| `/claims`, `/claims/[claimId]` | staff content-claims queue (`content:claims`) |
| `/settings`, `/settings/account`, `/settings/audit` | open the settings dialog on that page, then `replace('/')`; dialog pages Account, Appearance, Audit, Language |
| `/apps`, `/apps/[appId]` + `credentials`, `roles`, `inference`, `usage`, `webhooks`, `store`, `updates` | resizable split (list, detail with section tabs): general form, credentials, roles, inference (policy, BYOK, usage, budgets), usage, webhooks, store listing, OTA channels |

Services pieces: `OxyProvider`, `RequireOxyAuth`, `TermsNoticeBanner`, `useAuth` (`switchToAccount`), `useOxy`
(`openAccountDialog`, `logout`, `showBottomSheet('ManageAccount')`). Calls: typed `oxyServices` methods plus ~62 raw
`oxyServices.request` (`/billing/*`, `/credits`, `/models*`, `/inference/*`, `/content-claims/*`, `/accounts/:id/audit`,
`/applications/:id/credentials/*`, `/updates/v1/*`); direct `fetch` to `/v1/responses`, `/v1/generations/:id`,
`/v1/products`; Clarity's client. Bloom (React) pieces it leans on: app-shell, sidebar, data-table (29 uses),
chart-cards (8), stat-bar, composer-panel, code, tabs, dialog, skeleton. Strings: `lib/i18n/locales/{en,es}.ts`, locale
in `localStorage` (`oxy_console_locale`). 32 Jest files, mostly pure `lib/` logic (routing policy, reporting, money,
filters) that moves to `*.test.bloom` beside its module.

### accounts (`packages/accounts`)

| Route | Screen |
| --- | --- |
| `/` signed out | branded shell, Sign in with Oxy (`openAccountDialog('signin')`), Get the app |
| `/invitation#<token>` | `AccountInvitationAcceptance` |
| `/` signed in | home: account cards, quick actions, security overview, recommendations, identity root, recent activity |
| `/personal-info` | profile fields; edits open the account center's `EditProfile` |
| `/security` | `OxySignInSecurityPanel`, methods, devices, activity, biometric app lock, recommendations |
| `/agency` | delegation grants, execution authorizations, capability policies, audit events |
| `/activity` | security activity, grouped, paged |
| `/devices`, `/devices/[deviceId]` | devices; detail and remove (modal) |
| `/data` | privacy settings, identity export (a file), delete-account hand-off to Commons |
| `/sharing` | visibility, blocked/restricted counts, contact sync |
| `/family` | third-party connections: OAuth grants and MCP clients, revoke |
| `/payments` | subscription, payments, wallet, transactions, personal plans |
| `/storage` | storage usage |
| `/managed-accounts` | identities, grouped |
| `/search` (hidden) | profile search with `FollowButton` |
| `/authorize?token=`, `/scan-qr` (hidden) | **dead**: the retired token lane the API answers 410; deleted, not ported (Decisions) |

Layout: ≥768 px header + `DesktopSidebar` + slot; below, a drawer (`constants/drawer-screens.ts`); a bottom action bar
and, on phones, a scan/to-top FAB. Services pieces: `OxyProvider` (with `onAskAlia`), `ProfileButton`, `LogoIcon`,
`TermsNoticeBanner`, `FollowButton`, `OxySignInSecurityPanel`, `DisplayCurrencySelector`, the data hooks (devices,
security activity, privacy, subscriptions, wallet, plans, storage), and the sheets `ManageAccount`, `PrivacySettings`,
`EditProfile`, `AccountSettings`, `AccountMembers`, `SignInEmail`, `SignInAuthenticator`, `CreateAccount`,
`LinkCommons`, `DeleteAccount`. Gemies SDK: Ask Alia. Native: the shared device-session provider
(`so.oxy.accounts.devicesession`, `withSharedDeviceSessionProvider`), keychain group, camera, contacts, local
authentication (app lock), sharing, file system. 21 Jest files.

### auth (`packages/auth`)

| Path | What |
| --- | --- |
| `/login`, `/auth/login` | sign-in panel; `?screen=signup` the sign-up panel; then on to `/authorize`, `/device` or `/mcp/link` |
| `/authorize`, `/auth/authorize` | OAuth authorize and consent, its MCP variant, and the no-session Commons QR lane |
| `/mcp/link`, `/auth/mcp/link` | add an account to an MCP connection (`?intent=`) |
| `/device`, `/auth/device` | approve a CLI/device sign-in (`?user_code=XXXX-XXXX` or typed, the code printed for comparison, acknowledgement) |
| `/email-signin` | the sign-in email link (`#t=`), approved in this browser only |
| `/settings`, `/settings/sessions`, `/` | redirects (accounts.oxy.so/security, accounts.oxy.so/sessions, oxy.so) |
| `/bridge` (`bridge.html`, no React) | the device-session bridge (ADR 0029 D2): join code to `window.opener` at the exact redirect origin, then close |

The security-relevant behaviour the port must keep **identical** (each has a test today; the port keeps the tests):

- `prompt=none` and `?token=` are refused on static screens before any hook; nothing is redirected.
- `redirect_uri`: shape-checked on the page (`lib/oauth-redirect.ts`), decided by the API (`isAllowedRedirectUri`,
  exact, constant-time); the Commons lane refuses a server-bound redirect that differs from the request.
- PKCE: S256 only, required on the bridge, the Commons lane and MCP; optional on the plain path, as the API allows.
- Delivery: redirect (`code`/`error` + `state`) or `web_message` only when asked, with a real opener and a web
  origin, posted at that exact origin, never `*`; the IdP listens to no `message` events.
- Auto-approve: a trusted app or an existing grant mints the code without a gesture after the API validated the
  redirect; a 400/403 on consent fails closed; for MCP the server's account must equal the chosen one.
- `/device` and `/mcp/link` approve only on a press (device: unchecked acknowledgement, comparison code).
- `/login?error=` shows allowlisted codes only; the email-link token is read from the fragment and removed from
  history at once.
- No cookies; session in `localStorage` on auth.oxy.so (`oxy.auth.v1`, `oxy.auth.token.v1`), shared with the bridge.
- Headers (`oxy.pages-headers.json` `sensitive: true`, `core/src/server/securityHeaders.ts`): `script-src 'self'` +
  build hashes, `script-src-attr 'none'`, `base-uri 'none'`, `form-action 'none'`, `frame-ancestors 'none'`, XFO
  DENY, `nosniff`, `Referrer-Policy: no-referrer`, HSTS preload, CORP same-origin, Permissions-Policy without
  WebAuthn, camera, mic…; **no COOP** (the opener must survive). `smoke:idp` checks the routes, the bridge page, that
  FedCM is gone and the headers.

Known issues found while inventorying: `/authorize?error=` shows its text raw where `/login` uses an allowlist (the
port shows only allowlisted codes, as `/login` does: Decisions); `?status=approved` draws a "complete" screen;
`credentials:'include'` on the IdP fetches is vestigial; `/settings/sessions` redirects to an accounts route that does
not exist; `docs/index.mdx` and `docs/recovery.mdx` describe routes that are not routed.

Port (2026-12-13, owner's decision: auth joins accounts as one app on accounts.oxy.so; the clean cut is later). Accounts'
`app/login`, `app/authorize`, `app/mcp/link`, `app/email-signin` and `app/device` host OxyServices' screens
(`OxySignInPanel`, the dialog's own sign-in; `ui/OxyAuthorize`: `OxyConsentScreen`, `OxyAccountPicker`,
`OxySignInRequestSurface`, `OxyMcpLinkScreen`, `OxyEmailLinkScreen`, and `OxyDeviceApproval`, the approving side of #2624's
`XXXX-XXXX` code, whose rules are core's `DeviceApproval.bloom`) and handle the request in `lib/authorization` (its tests port each original
case); `/bridge` is `web/bridge.html` (`web.pages`) over the same credential store as the app's session;
`web.security.routes` makes every sign-in page `sensitive`; `/auth/*` and `/settings*` are `web.redirects`. The store is
`oxy.auth.v1` as before, so nothing migrates. A popup's `web_message` posts to its opener at the redirect URI's exact origin
and the page closes itself (Bloom's `OpenerPage`); each sign-in route states exactly auth.oxy.so's sources (`appSources:
false`: no beacon, no `gemies.ai`) with `base-uri 'none'` and `no-transform`; `/login?screen=signup` and `/authorize?screen=`
read their value (`@query("screen")`).

### commons (`packages/commons`)

Identity vault, civic ID card, Ethos and aid; ~60 routes (onboarding: create/import/restore/link the key; tabs ID,
Ethos, Aid, Settings; approve sheet, scanner, attest; backup, recovery phrase, key rotation, previous keys,
personhood, credentials, node, organization wallets, delete account). Native modules: `oxy-identity-host` (the
ContentProvider and signer other Oxy apps ask for the key and signatures: `so.oxy.commons.identity`) and
`oxy-identity-backup` (Block Store); Skia holographic card, camera QR, biometrics, screen-capture guard, keychain
groups, push, signed OTA. 111 Jest files plus the Kotlin crypto test.

## What covers what

### Already in Bloom / OxyServices (reused, never copied)

| Need | Piece |
| --- | --- |
| the session, sign-in, sign-out, device accounts | core's `OxyAccount` (`OxyWebHost` on the web, `OxyHost` on Android), `OxyClient` (`authenticatedSend/Get`, one 401 refresh) |
| the sign-in dialog and the account menu | `OxyAccountSheet`, `ProfileButton`, `OxyAccountMenu`, `OxySignInButton`, `AuthShell`, `SignInScreen`, `SignUpScreen` |
| every account-center sheet the apps open (`ManageAccount`, `EditProfile`, `PrivacySettings`, `AccountSettings`, `AccountMembers`, `CreateAccount`, `SignInEmail`, `SignInAuthenticator`, `LinkCommons`, `DeleteAccount`, `Preferences` with the currency select) | `OxyAccountCenter` screens (`docs/bloom-migration.md` of services: all 46 screens done) |
| sign-in & security panel | `SignInSecurityScreen`, `SessionsSection`, `ReauthStep` |
| the terms notice | `TermsNoticeBanner` |
| follow buttons | `OxyFollowButton` |
| the Commons QR | `InlineCommonsQR`, `SignInRequest` |
| app shell, sidebar, command menu, settings dialog, tabs, dialogs, toasts, grouped sections, empty states, skeletons, table | Bloom (`AppShell`, `Sidebar`, `Command`, BloomUI `SettingsDialog`, `Tabs`, `Dialog`, `GroupedSection`, `EmptyState`, `Skeleton`, `Table`) |
| Ask Alia (accounts) | Gemies SDK's Bloom views (`GemiesSDK`, as Mention takes them) |
| strings | each app's `locales/` read by Bloom's `Localization` (the app's own keys; core's dictionaries through `Resources/Localizable`) |

### Gaps to add to Bloom (each in Bloom's `main` with its tests, shipped with `bun run ship --wait` (oxy-queue), before the app needs it)

| # | Gap | Needed by | Why |
| --- | --- | --- | --- |
| B1 | **Security headers from the Worker** (`web.headers` in `bloom.json`): CSP with the sha256 of the page's inline scripts (the build writes three: the theme prepaint, the boot failure, the locale map), HSTS, `frame-ancestors`, XFO, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, CORP; a "sensitive" preset matching core's `securityHeaders.ts`; never COOP unless asked | all three web apps; auth blocks on it | the Worker today sets none; console and accounts have a CSP now, auth a strict one |
| B2 | **DataTable** (sort, filter, search, select, pages, empty state) drawn by the DOM and Compose | console (29 uses) | the compiler knows the node; no runtime draws it |
| B3 | **Chart cards** (`AreaChartCard`, `BarListCard`, `ChartHeadline`, `ChartStatTiles`, `LineChartCard`) and `StatBar` on the DOM and Compose | console (dashboard, usage, spend, inference) | same |
| B4 | **CodeBlock** with copy, and the playground's composer panel | console (playground, credentials) | same |
| B5 | **The opener side of a popup** (`OpenerWindow`: post one JSON message to `window.opener` at one exact origin, never `*`; close self; `hasOpener`) beside `ParentWindow` | auth (`web_message`, bridge) | Bloom has the framing side (`ParentWindow`) and the opening side (`Browser` popups), not this one |
| B6 | **Reading and clearing the fragment** (`#t=`, `#<token>`) and `history.replaceState` without a navigation | auth (`/email-signin`), accounts (`/invitation`) | the token must leave the address bar at once |
| B8 | **A static page beside the app** (the Worker serves `/bridge` from a file of the build, not the app shell) | auth | the bridge stays a page without the app |
| B9 | Android: an app-declared **ContentProvider** and signature permissions in the generated manifest (`bloom.json`), and a resizable split (`ResizeHandle`) on the DOM | accounts Android (device-session provider), console (`/apps` split) | Gemies only *queries* the providers |
| B10 | Commons, later: Skia-class canvas for the card (or Bloom's paint engine), camera QR, biometric gate, screen-capture guard, Block Store, keychain groups | commons | listed now so the commons plan starts from them |

### Gaps to add to OxyServices' Bloom package (`packages/services/ui`)

| # | Gap | Needed by |
| --- | --- | --- |
| S1 | `OxyConsentScreen` (app name, icon, website, privacy/terms, developer, official badge, scopes; sign-in vs consent mode; Allow/Deny never on an expired request) | auth |
| S2 | the IdP's account chooser (`OxyAccountPicker`, over core's `DeviceDirectory`) and `OxyAuthScreen`/`Header`/`Loading` (as `AuthShell` sections) | auth |
| S3 | device approval (`/device`: user code, comparison code, acknowledgement) and the email-link approval | auth |
| S4 | the Commons OAuth lane (`OxySignInRequestSurface`: start, poll every 3 s, give up after 4 failures, finalize once) over `SignInRequest` | auth |
| S5 | `AccountInvitationAcceptance` | accounts |
| S6 | the data accounts reads that are not screens yet: security activity (paged), devices and remove, subscription/payments/wallet, personal plans, storage usage, agency (grants, authorizations, policies, audit), connected apps and MCP clients | accounts (most exist as models of the center; moved to public models, not copied) |

Each gap lands in Bloom or services first with its tests; the app only uses it.

S6 is services' `ui/OxyAccountData` (public models, decoders, addresses and calls over `OxyAccount.send`; additive, no endpoint or
payload changes). Found while laying accounts' foundation (`packages/accounts/bloom`): Bloom reads no system colour scheme (the theme
toggle from "system" cannot pick the opposite one), the DOM pushes a route listed in `sheets:` instead of presenting it (the device
detail's modal), AppShell has no header row across the sidebar and the content (the original's logo, Ask Alia and avatar bar), and
services lacks `LogoText` (the wordmark of the sign-in wall) and an `askAlia` on `OxyAccountSheet` (the center's Help asks Alia).

Status: B1 is `web.security` in `bloom.json` (Bloom ADR 0013; Bloom PR #1752). B2 and B3 are ported from the React kit's own code, deleted
from Bloom in #1731 and read at `git show 2f4d4f3d42^:src/data-table/DataTable.tsx` (and `src/chart-cards/AreaChartCard.tsx`,
`BarListCard.tsx`, `TokensChartCard.tsx`, `primitives/`): only what console uses (`DataTable`, its column, row actions, search and filter;
`AreaChartCard`, `BarListCard`, `TokensChartCard`; `Sparkline`, `StatBar` and `Meter` are already drawn on the DOM). Written once in
Bloom (over `Table`, `Search`, `Picker`, `Sparkline`) so every backend draws them.

## Method per app

1. **Branch and worktree**: oxy's working line (`main` once #2560 merged), a worktree under `.claude/worktrees/`, never
   the shared checkout. The new app lives where the old one is (`packages/<app>`), with the Bloom app layout: `bloom.json`
   (the app and its dependencies: `OxyCore`, `OxyServices` by path, `BloomUI` from the Bloom checkout), `app/` (file
   routes, the same paths as today), `components/`, `lib/`, `state/` (tests `*.test.bloom` beside each module),
   `assets/`, `locales/`. The React sources are deleted in the commit that lands their Bloom twin; `package.json`,
   Expo, NativeWind and Jest go with the last one, and `bun.lock` in the same commit.
2. **Port from the code**: each route file and its components, in order; the codemod (`tools/codemod` of Bloom) for
   the JSX it converts, by hand for the rest, the original open beside it. Pure `lib/` logic (routing policy, money,
   reporting, filters, redirect checks) is ported with its tests first: the same inputs, the same outputs.
3. **Strings**: the app's `en`/`es` dictionaries become `locales/en.json`, `es.json` (same keys).
4. **Parity** (below) per screen, phone and desktop; a screen is done when it matches, not when it compiles.
5. **Checks**: `bloom check`, `bloom test`, `bun run lint`; CI's existing app job is replaced by the Bloom one.
6. **Production by CI** only after local parity and the owner's yes (no beta).

## Parity method

- Reference: the current production app (console.oxy.so, accounts.oxy.so, auth.oxy.so). Candidate: a dev server of
  this task on its own port.
- Device: the owner's Pixel 10 Pro over USB, its Chrome through CDP, with the shared lock script
  (`pixel.sh W,H,DPR,MOBILE url steps.mjs out-prefix`). Before every run the foreground app is checked (`dumpsys
  activity`): only when Chrome is already in front; never brought over the owner's apps.
- Sizes: phone 412×915 @2.625 (mobile) and desktop 1440×900 @1. Per screen: a screenshot of each side and the
  geometry of the main regions (toolbar, sidebar, content column, rows, buttons: boxes and computed colours) compared
  by script; differences fixed in the port, or recorded with their reason.
- **Read-only**: never sign in or out, never change account data, never consent or approve for real. Signed-out
  screens are compared directly; signed-in screens only where the owner is already signed in on both origins, or
  against the original rendered with the same fixture data (a dev-only fixtures route, never shipped).
- Auth additionally gets an end-to-end run of every OAuth flow (redirect, `web_message`, bridge, device, MCP, the
  Commons lane, deny, expired) against a **non-production client** registered for the test with a loopback redirect,
  on the local dev server, with the API's real validation (loopback origins are trusted in every environment).

### Accounts: differences kept on purpose, and what is still open (2026-12-13)

- Kept: the page toolbar's controls are Bloom's one `Button` (the glass button, owner's standing decision), so the menu, Ask
  Alia and the avatar sit in glass capsules where the original drew bare icons; the avatar inside is 24, not the original's 32/36.
- Kept: no toolbar across the window (owner, #2634): Oxy's mark is the sidebar's, so the phone's toolbar has no centred mark.
- Kept: Bloom's outline buttons (the search and its suggestion chips, the quick actions) draw the surface fill without the
  original's 1 px border (Bloom's Button paint).
- Open: the sign-in split card's photo carousel beside the QR (the original's `AuthMediaCarousel` drum) waits for BloomUI's
  `Carousel` (Bloom #1985) and a 3D turn the language has no modifier for yet; the QR's half is its surface fill meanwhile.

## Deploy targets

No betas (owner, 2026-12-11): no beta Workers, domains or registry origins. Each app is tested locally (dev server and
the Pixel, side by side with production, read-only) and, once everything matches and the owner confirms, CI deploys it
straight to production.

| App | Now | After |
| --- | --- | --- |
| console | Worker `oxy-console` (assets only) | Worker `oxy-console` with `main` = Bloom's `web-worker/index.js`, assets = `.bloom/dist/web` |
| accounts web | Worker `oxy-accounts` + `smoke:csp` | the same, Bloom's Worker; `smoke:csp` kept |
| accounts Android | Expo build + OTA | `bloom build android` in `android-release.yml` (same application id, versionCode above the Expo app's); no OTA (a Bloom app has no JS bundle) |
| auth | Pages `oxy-auth` + `smoke:idp` | Worker `oxy-auth` (Bloom's), with `/bridge` a static page and the sensitive headers (B1); `smoke:idp` kept |
| commons | Play + OTA | its own plan |

The deploy job stays the app's job in `deploy-cloudflare.yml`, building with a pinned `@oxy.so/bloom-language-compiler`
and the Bloom checkout pinned by commit (as Gemies' `deploy-web.yml`). The switch to the Bloom build lands only after
the owner's yes; until then the job keeps deploying the React app pinned to services 15.x.

## Phases and status

| Phase | What | Status |
| --- | --- | --- |
| 1 | this plan | done |
| 2a | Bloom B1, B2, B3, B4, B9 (split); console ported; local parity; production after the owner's yes | in progress: B1 (#1752), B2 (#1767), B3 (#1777, #1787) shipped in Bloom; console ported on the local branch `console-bloom` (`packages/console/bloom`); the stand-ins the DOM could not draw are being added to Bloom; parity waits for the owner's sign-in |
| 2b | services S5, S6; accounts web ported (without `/authorize?token=` and `/scan-qr`); local parity; production after the owner's yes; then accounts Android | in progress: S6 done (`OxyAccountData`); accounts' foundation on the local branch `accounts-bloom` (`packages/accounts/bloom`: session, shell, sign-in wall, strings, every route's frame and skeleton, the pure `lib/` rules with their tests); the pages' bodies next |
| 3 | Bloom B5, B6, B8; services S1–S4; auth ported (allowlisted `/authorize` errors); security review; OAuth end-to-end on a test client; production after the owner's yes | after 2b |
| 4 | commons: its own plan (key safety first) | after 3, with the owner |

## Decisions (owner, 2026-12-11)

1. **Order**: console, accounts, auth, then commons last with its own plan to protect the identity keys.
2. **Sessions**: everyone signs in once. The Bloom apps keep their credential under Bloom's own keys; `oxy.auth.v1` /
   `oxy.auth.token.v1` are not migrated, and no contract between products changes. The bridge moves to the same
   store as the Bloom page in the auth release.
3. **Dead routes**: accounts' `/authorize?token=` and `/scan-qr` (the retired token lane) are deleted, not ported.
4. **Auth errors**: `/authorize` shows only allowlisted error codes as fixed copy, as `/login` does, from the port on.
5. **No betas**: local testing, then production by CI after the owner confirms each app.
