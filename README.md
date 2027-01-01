<p align="center">
  <img alt="Oxy" src=".github/assets/header.svg" width="100%">
</p>

<p align="center">
  <a href="https://github.com/OxyHQ"><img alt="Oxy" src=".github/assets/badge-oxy.svg" height="34"></a>
  <a href="https://github.com/FairCoinOfficial"><img alt="FairCoin" src=".github/assets/badge-faircoin.svg" height="34"></a>
  <a href="https://mention.earth/@oxy"><img alt="@oxy on Mention" src=".github/assets/badge-mention.svg" height="34"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@oxy.so/services"><img alt="@oxy.so/services" src="https://img.shields.io/npm/v/@oxy.so/services?style=flat-square&label=%40oxy.so%2Fservices&labelColor=440151&color=D26AE7"></a>
  <a href="https://www.npmjs.com/package/@oxy.so/core"><img alt="@oxy.so/core" src="https://img.shields.io/npm/v/@oxy.so/core?style=flat-square&label=%40oxy.so%2Fcore&labelColor=440151&color=D26AE7"></a>
  <a href="LICENSE"><img alt="Breathe License 1.0" src="https://img.shields.io/badge/license-Breathe%201.0-440151?style=flat-square"></a>
  <img alt="Bun" src="https://img.shields.io/badge/bun-1.3+-440151?style=flat-square&logo=bun&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-440151?style=flat-square&logo=typescript&logoColor=white">
</p>

<p align="center">
  <b>This is not an SDK repo with extras attached.</b><br>
  The SDK is one package of eighteen. So is the backend behind <code>api.oxy.so</code>,<br>
  the identity vault people install on their phones, and the OAuth provider third parties integrate against.
</p>

---

<table>
<tr>
<td valign="top" width="50%">

### 🔐 One session, every platform

A device holds a `{deviceId, deviceSecret}` pair per origin and mints short lived access tokens by presenting it. The server stores only a hash of the secret.

No cookies. No refresh token family. Cold boot restores the session without ever redirecting to a login page.

</td>
<td valign="top" width="50%">

### ✍️ Identity you actually own

Keys live on the person's device, in Commons. Records are signed client side and chained per subject, so ownership is proven by cryptography rather than granted by us.

DIDs resolve at `did:web:oxy.so:u:<id>`, reversible in both directions.

</td>
</tr>
</table>

## Map

```mermaid
graph TD
    P["@oxy.so/protocol<br/><i>signed records, canonical JSON</i>"] --> C["@oxy.so/core<br/><i>API client, session engine, crypto</i>"]
    K["@oxy.so/contracts<br/><i>Zod schemas, one source of truth</i>"] --> C
    K --> A["@oxy.so/api<br/><i>api.oxy.so</i>"]
    F["@oxy.so/federation<br/><i>ActivityPub identity</i>"] --> A
    C --> S["@oxy.so/services<br/><i>the single UI SDK</i>"]
    C --> A
    S --> Commons["Commons<br/><i>identity vault</i>"]
    S --> Accounts["Accounts<br/><i>account management</i>"]
    S --> IdP["auth.oxy.so<br/><i>OAuth provider</i>"]
    S --> Console["Console"]
    S --> Inbox["Inbox"]

    style P fill:#440151,stroke:#D26AE7,color:#fff
    style K fill:#440151,stroke:#D26AE7,color:#fff
    style F fill:#440151,stroke:#D26AE7,color:#fff
    style C fill:#5B0A6B,stroke:#D26AE7,color:#fff
    style A fill:#5B0A6B,stroke:#D26AE7,color:#fff
    style S fill:#5B0A6B,stroke:#D26AE7,color:#fff
```

### Inference and agents

Kaana and Alia are complementary, not interchangeable:

```text
one-shot product AI -> Oxy inference edge -> Kaana (https://kaana.ai)
agent or chat       -> Alia -> Oxy inference edge -> Kaana
```

Kaana executes model requests across providers. Alia owns agents,
conversations, memory, tools and approvals. Provider keys belong only to
Kaana's KMS-encrypted PostgreSQL store, including customer BYOK credentials;
they are never app, Oxy or Alia environment variables. Oxy retains only BYOK
metadata plus an opaque Kaana handle and revision. Kaana's custody source is
merged, while the coordinated Oxy BYOK cut and all production gates remain
pending; this contract is not a production-availability claim. Oxy selects an
exact `deploymentId` from complete, current routing
evidence: explicit profile priority first, score descending second, and exact
ID UTF-16 code units only as a deterministic tie-break. Names and database row
order never select a route. Kaana emits `requests: 1` once per attempted
request. A flat request fee may therefore be prefiltered from the catalogue,
but `maxPricePerRequest` is decided at the edge from the complete maximum quote
for this request. Within each explicit priority, only cap- and currency-matching
routes survive; score descending and exact ID choose the first survivor. Final
usage reports and partial streamed usage both name that exact `deploymentId`;
Oxy never infers it from a provider or model name. Catalogue terms are
conservative aggregates across visible deployments, not the terms of a route
chosen by name. See the
[canonical request-routing guide](docs/inference/request-routing.md).

<table>
<tr>
<td valign="top" width="50%">

### 🧱 Substrate

| Package | What it is |
|---|---|
| [`@oxy.so/protocol`](packages/protocol/) | Signed record envelope, canonical JSON, signing and verification |
| [`@oxy.so/contracts`](packages/contracts/) | Contract first API schemas in Zod. Zero React or Expo, so server and clients share one source of truth |
| [`@oxy.so/federation`](packages/federation/) | App agnostic ActivityPub identity and follow layer |
| [`@oxy.so/core`](packages/core/) | API client, session engine, crypto, types. Node, browsers and React Native |
| [`@oxy.so/telemetry`](packages/telemetry/) | Framework-agnostic anonymous activity metadata, validation and aggregation primitives |

### 🚀 Server and SDK

| Package | What it is |
|---|---|
| [`@oxy.so/api`](packages/api/) | The Express backend behind `api.oxy.so` |
| [`@oxy.so/services`](packages/services/) | **The single UI SDK.** Expo, React Native and web through React Native Web |
| [`@oxy.so/node`](packages/node/) | Self hostable personal data node for a user's own signed records |

</td>
<td valign="top" width="50%">

### 📱 Applications

| App | What it is |
|---|---|
| [Commons](packages/commons/) | Native identity vault. Creation, signed records, domain verification, sign in approvals |
| [Accounts](packages/accounts/) | Keyless account management: sessions, privacy, settings |
| [auth](packages/auth/) | `auth.oxy.so`, the OAuth authorize and consent provider |
| [Console](packages/console/) | `console.oxy.so`, application registry and credentials |

### 🛠 Tooling

| Package | What it is |
|---|---|
| [`create-oxy-app`](packages/create-oxy-app/) | `bun create oxy-app`, scaffolds a new app in the canonical shape |
| [`@oxy.so/app-preset`](packages/app-preset/) | The Oxy distro of Expo: config plugin and Metro, Babel, CSS, ESLint bases |
| [`@oxy.so/expo-splash`](packages/expo-splash/) | Shared native splash toolkit |
| [`@oxy.so/ship`](packages/ship/) | `oxy-ship`, publishes Expo OTA updates |

</td>
</tr>
</table>

> There is no separate web only auth SDK. Web apps use `@oxy.so/services` through React Native Web, so every platform shares one provider and one auth UI.

## Quick start

```bash
bun install && bun run build:all
```

Requires Node 18+ and Bun 1.3+. Build order comes from the dependency graph: `contracts` → `protocol` → `core` → `services` → everything else.

<details>
<summary><b>React: Expo, React Native, or web</b></summary>

<br>

Use [Expo Router with JSX and NativeWind](docs/engineering/oxy-sdk-usage.md#expo-and-react).
Pass the public client ID registered for the application to the root.

```tsx
import { ActivityIndicator, Text } from "react-native";
import { BloomProvider } from "@oxy.so/bloom/provider";
import { OxyProvider, OxySignInButton, useAuth } from "@oxy.so/services";

export function App({ clientId }: { clientId: string }) {
  return (
    <BloomProvider>
      <OxyProvider clientId={clientId} baseURL="https://api.oxy.so">
        <Account />
      </OxyProvider>
    </BloomProvider>
  );
}

function Account() {
  const { isAuthResolved, isAuthenticated } = useAuth();
  if (!isAuthResolved) return <ActivityIndicator />;
  return isAuthenticated ? <Text>Signed in</Text> : <OxySignInButton />;
}
```

The SDK restores the session and selects the sign-in flow registered for the app.
See the [Expo](examples/expo-54-universal-auth.tsx) and [React web](examples/web-react-auth.tsx) examples.

</details>

<details>
<summary><b>Node backends</b></summary>

<br>

```ts
import { OxyServices, oxyClient } from "@oxy.so/core";

const user = await oxyClient.getUserById("user-id");

const oxy = new OxyServices({ baseURL: "https://api.oxy.so" });
const profile = await oxy.getProfileByUsername("johndoe");
```

Protect routes with `@oxy.so/core/server`: `createOxyAuthMiddleware`, `requireOxyAuth`, `getRequiredOxyUserId`, plus `safeFetch` for SSRF safe outbound requests and `createOxyCors` for a deny by default CORS policy.

</details>

<details>
<summary><b>Development commands</b></summary>

<br>

```bash
bun run build:all   # build every package in dependency order
bun run start       # run the API server
bun run dev         # dev mode across workspaces
bun run test        # tests, turbo dispatches each package's own runner
bun run lint        # read-only style and lint checks (bun run format writes)
bun run typecheck   # type checks
bun run check       # what CI runs: lint, typecheck and test, never writing
```

Packages never re-export from one another. Apps import `@oxy.so/services` for the provider and UI, `@oxy.so/core` for types and services, and `@oxy.so/contracts` for schemas.

</details>

## Contributing

Issues and pull requests are welcome, especially from people who will tell us when something is badly designed. The mission is not a marketing layer, it is the part we are trying to protect.

<br>

<div align="center">
<sub>Breathe License 1.0 · Oxy Platforms, Inc. · <a href="LICENSE">LICENSE</a></sub>
</div>
