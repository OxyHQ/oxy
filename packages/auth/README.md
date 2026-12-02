# Oxy Auth Web

Standalone Vite app — the OAuth 2.0 authorize/consent IdP for third-party "Sign in with Oxy", plus the MCP and CLI approval pages. Not a user dashboard, and no sign-in UI of its own: `/login` renders the SDK's screens (`OxySignInPanel`, and `OxySignUpPanel` for account creation, from `@oxy.so/services`) — the same ones every Oxy app's account dialog shows.

## Routes

- `/login` — the SDK's sign-in screen (an email or username, then a code or link by email, a password, the authenticator); continues to the request in the query. `?screen=signup` starts at account creation (username, email, its code)
- `/email-signin#t=...` — where the sign-in email's link lands: it approves the request in the browser that asked (the app's own screen then signs in), and anywhere else says to open it there or type the code
- `/authorize?client_id=...&redirect_uri=...&state=...` — approve a third-party sign-in (OAuth + PKCE)
- `/mcp/link?intent=...` — add an account to an MCP connection
- `/device?user_code=...` — approve a device (CLI) sign-in

`/` redirects to oxy.so, and `/settings*` to accounts.oxy.so.

## API Base URL

The web app calls the API directly. In development it defaults to
`http://localhost:4100`. Override with:

- `VITE_OXY_API_URL` (preferred) — Example: `http://localhost:4100`
- `VITE_OXY_AUTH_URL` (legacy alias)

## Development

```bash
# Terminal 1 (API)
cd ../api
bun run dev

# Terminal 2 (Auth web)
cd ../auth
bun run dev
```

Default ports:
- Auth web: http://localhost:8105
- API: http://localhost:4100

## Flow Overview

1. An app sends the user to `/authorize?client_id=…` (OAuth code flow with PKCE).
2. The auth gateway signs in the user and asks for consent where it is required.
3. The app receives a single-use code and exchanges it for tokens.

A device sign-in (a QR, a CLI) is approved only on `/device?user_code=…`, by its public code, behind an explicit acknowledgement and the comparison code the requesting device shows. `/authorize?token=…` is refused: a `token` is the requester's own claim secret, so approving one would hand its holder a session.

**Popup delivery (issue #691, Phase 2):** when the relying party asked for `response_mode=web_message` and `/authorize` has a real `window.opener`, step 4 is a `postMessage` relay — `{code, state}` or a typed OAuth error posted to the opener at the redirect URI's EXACT origin (never `*`), followed by `window.close()` — instead of a redirect to `redirect_uri`. `lib/oauth-web-message.ts` owns this decision; every other request (no opener, or no `response_mode=web_message`) redirects exactly as before.

## Deploy Safety (IdP is production-only — there is NO staging)

`auth.oxy.so` is the OAuth authorize/consent IdP for the entire Oxy ecosystem and has **no staging environment** — every push to `main` deploys straight to production for all users. The IdP is a Vite SPA deployed to Cloudflare Pages, plus ONE Pages Functions directory (`functions/hub/*`, the browser hub) — never a `_worker.js`. It authenticates device-first through the same `OxyProvider` (`@oxy.so/services`) every Oxy app uses; the device-account chooser enumerates the server's device directory via the shared device-first SDK (`useDeviceSwitcher`), not a bespoke feed. FedCM and the legacy `/sso` bounce machinery were removed from the IdP entirely. A broken IdP build (blank SPA, or a regression that re-adds the FedCM manifest) takes "Sign in with Oxy" down everywhere.

One gate protects the deploy (`.github/workflows/deploy-cloudflare.yml`, job `deploy-auth`): after the Cloudflare Pages deploy, `bun run smoke:idp` (`scripts/smoke-idp.ts`) hits the LIVE host on PUBLIC, unauthenticated endpoints only and turns the job RED on any failure. It asserts: `/login`, `/authorize` and `/email-signin` carry the SPA root marker (build not broken); and `/.well-known/web-identity` does NOT serve a FedCM manifest (asserts the deletion stays deleted — a regression that re-adds `provider_urls` fails the gate).

Run it locally against production any time:

```bash
cd packages/auth
bun run smoke:idp                                   # default target https://auth.oxy.so
SMOKE_TARGET=https://auth.mention.earth bun run smoke:idp
```

**Contribution norm for IdP changes:**

- **Batch IdP changes and land them via PR**, not rapid direct-to-`main` cosmetic pushes. Each push is an un-staged production deploy; a flawed intermediate build briefly broke `auth.oxy.so` exactly because cosmetic changes were pushed straight to `main` one at a time.
- The **post-deploy smoke gate must stay green**. If it goes red, the live IdP is broken — treat it as an incident, not a flaky test.
- **Always verify the logged-OUT cold-boot path** (`/login`, and its account creation, for a fresh, no-cookie visitor). That is the real first-time user path and the one that broke today; a logged-in spot check is not sufficient.

## Key Patterns

- Every screen is the SDK's: `OxySignInPanel`, `OxySignUpPanel`, `OxyAccountPicker`, and `OxyAuthScreen` / `OxyAuthScreenHeader` / `OxyAuthLoading` for the IdP's own pages. Do not add components here — a screen both hosts need belongs in `@oxy.so/services`.
- `src/pages/layout.tsx` — the page's centred column, route-level fade transitions via `useNavigationType()`, and the language picker.
- `lib/auth-utils.ts` — where a sign-in continues (`postLoginRedirectFrom`).
- `lib/i18n/` — the copy of the IdP's own pages; the locale is the SDK's `currentLanguage`.
- `app/globals.css` scans the SDK's built `lib` for its NativeWind classes — at `../../services/lib`, the workspace sibling.
