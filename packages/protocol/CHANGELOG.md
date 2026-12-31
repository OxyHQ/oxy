# Changelog: `@oxy.so/protocol`

## 1.11.2

### Changed

- The `expo-modules-core` peer is optional, like every other peer of this package. It was the one required peer, so every app and server that installs `@oxy.so/core` (Bloom apps and backends included) installed `expo-modules-core` and, through its required `react-native` peer, React Native and Metro. Expo apps are unaffected: `expo` depends on `expo-modules-core`, and the React Native fork still finds the `OxyIdentity` native module through it. It is now loaded with a string-literal `require` inside a `try`, the way `expo-crypto` and `expo-secure-store` already are, and when it is missing the Commons bridge and the keychain probes answer "not linked".

## 1.11.1

- Depends on `@oxy.so/contracts` 7.

## 1.11.0

### Added

- `loadKeychainReadWithoutInteraction()` (`KeychainReadWithoutInteraction`): on iOS a reader of one expo-secure-store item that never asks the user — it tries the item's `<service>:no-auth` and legacy `<service>` copies with an `LAContext` that refuses interaction, never the `<service>:auth` copy an app can plant with `requireAuthentication` — as the `OxyIdentity` native module of `@oxy.so/services` 14.13.0 answers it; `null` off iOS or on an older native module. `@oxy.so/core` reads the shared keychain group through it (round-5 review R5-9).

## 1.10.0

### Added

- `loadKeychainApplicationAccessGroup(prefix)` (`KeychainApplicationAccessGroup`): on iOS this app's own keychain group, `<prefix><bundle id>`, as the `OxyIdentity` native module proved it by writing a probe item there (`resolved`); `unsupported` off iOS, on a native module that predates the probe, when the keychain refuses the group, or for an answer that is not this team's group; `unavailable` while the keychain refuses (never memoized). `@oxy.so/core` keeps each app's own items there (ADR 0062 D6).

## 1.9.0

### Added

- `CommonsIdentityBridge.listRetiredKeys(accountId?)`, `deriveRetiredScopedSeed(info, publicKey, accountId?)` and `signRetiredSocialReceive(index, digest, publicKey, accountId?)`: a key the person (or, with `accountId`, the organization) rotated away from, kept by Commons for spending only (Commons identity host protocol 4, the `keyPublicKey` extra). Every answer must echo the key (and the account) asked for, so a Commons that predates them answers `null`, never the current key. A list with one malformed entry is refused whole.

## 1.8.0

### Added

- `loadKeychainDefaultAccessGroup()` (`KeychainDefaultAccessGroup`): on iOS the default keychain access group the `OxyIdentity` native module's probe reports (`resolved`), `unsupported` off iOS or on a native module that predates the probe, `unavailable` while the keychain refuses (never memoized). `@oxy.so/core` derives the keychain role and team prefix from it (ADR 0062).


## 1.7.0

### Added

- `CommonsIdentityBridge.describe`, `deriveScopedSeed` and `signSocialReceive` take an optional `accountId`: an organization's identity key held by Commons (ADR 0061 D6). An organization answer is accepted only when Commons echoes the account id, so a Commons that predates organization keys answers `null`, never the personal key. `CommonsIdentityDescription.accountId` names the organization an answer is for.

## 1.6.1

### Changed

- `createNodeApp` runs on Express 5 (already in the peer range): the blob read infers its `:hash` param from the route instead of typing the request by hand. Repeated query params (`?limit=2&limit=99`) still read as their first value under either Express's query parser.

## 1.6.0

### Changed

- `@noble/curves` 2. The secp256k1 wire formats are unchanged: signing and verification pass `prehash: false` (the input is already a SHA-256 digest; noble 2 hashes by default) and `format: 'der'`, and the historical high-S and low-S DER vectors still match byte for byte.
- `@noble/curves` 2 ships ESM only, so the CommonJS build `require`s an ES module: `engines.node` is `^20.19.0 || >=22.12.0`, the Node lines with `require(esm)` (bundlers and the ESM build are unaffected).
- `@react-native-async-storage/async-storage` peer is `<4.0.0`: 3.x is supported, 2.x still is.

## 1.5.1

### Changed

- Remove the unused Zod dependency; protocol validation continues through the shared client checks.
- Package against contracts 6. Protocol exports and signed wire formats are unchanged.

## 1.5.0

Same `@oxy.so/contracts`.

### Fixed

- `readBoundedBytes` / `readBoundedJson` give the WHOLE body a deadline
  (`timeoutMs`, third argument, default `DEFAULT_CLIENT_BODY_TIMEOUT_MS`,
  15 s), not only a byte cap. A node that sent its headers and then stalled
  the body held the reader, and with it the background ingest, open forever;
  it now ends with the stream destroyed and a `ResponseTimeoutError`, distinct
  from `ResponseTooLargeError`, which a caller treats as transient.

### Added

- `ResponseTimeoutError` (carries `timeoutMs`).
- `NodeClientOptions.bodyTimeoutMs` (JSON responses, default
  `DEFAULT_CLIENT_BODY_TIMEOUT_MS`) and `blobBodyTimeoutMs` (`getBlob`,
  default `DEFAULT_BLOB_BODY_TIMEOUT_MS`, 60 s);
  `DidWebResolverOptions.bodyTimeoutMs` for the `did.json` read.

## 1.4.1

Needs `@oxy.so/contracts` ^5.0.0.

### Fixed

- Depends on `@oxy.so/contracts` `^5.0.0` (1.4.0 was published with
  `^4.24.0`). `@oxy.so/core` 6 pins contracts 5.0.0 and `@oxy.so/services`
  11.16 depends on `^5.0.0`, so an app installing them with protocol 1.4.0
  nested a second, 4.x contracts under protocol. No source change: protocol
  already builds and tests against contracts 5.

## 1.4.0

Same `@oxy.so/contracts`.

### Changed

- The optional `expo-crypto`, `expo-secure-store` and `expo-modules-core` peers
  admit Expo SDK 58 (`<59.0.0`; they were `<58.0.0`).

## 1.3.0

Needs `@oxy.so/contracts` 4.17.0.

### Added

- `@oxy.so/protocol/sign`: `signMessage`, `verifySignature`, `signEnvelope`,
  `verifyEnvelopeSignature` on their own entry, so a client loads the signer
  (and `@noble/curves`) where it signs, while the root it imports at startup
  for hashing and platform loaders drops it under tree shaking.

### Changed

- `verifyEnvelope` checks the envelope's shape with
  `signedRecordEnvelopeCheck` from `@oxy.so/contracts/client` instead of the
  Zod schema (same verdict, by contracts' parity test), so the root entry no
  longer reaches Zod.

## 1.2.1

- No code change: the same contents as 1.2.0, republished while npm was
  still processing 1.2.0.

## 1.2.0

### Added

- `loadCommonsIdentityBridge()` and the `CommonsIdentityBridge` type: the
  client of the identity Commons holds on Android (`describe`,
  `proveIdentity`, `deriveScopedSeed`, `signSocialReceive`), over the
  `OxyIdentity` native module in `@oxy.so/services` 11. Every native answer is
  narrowed to its exact shape; anything else is `null`. Web and Node always
  resolve `null`.
- `tweakAddSecp256k1PrivateKey` in `@oxy.so/protocol/secp256k1`: the scalar
  step of BIP32 non-hardened child derivation.

### Removed

- `loadSharedIdentityBridge` and `SharedIdentityBridge`. The raw-key export
  they read (`getShared`) no longer exists: no Oxy app shares a UID, and
  Commons never hands out the private key (OxyHQ/oxy#1388).

## 1.1.4

### Changed

- Published against `@oxy.so/contracts` 4.x: 1.1.3 required `^3.0.0`, so
  every app on contracts 4 installed a second, nested contracts 3.x.

## 1.1.3

### Changed

- Published against `@oxy.so/contracts` 3.x: 1.1.2 required `^2.1.0`, so
  every app on contracts 3 installed a second, nested contracts 2.x.

## 1.1.2

### Changed

- Published against `@oxy.so/contracts` 2.x: 1.1.1 still required `^1.4.0`,
  so every app on contracts 2 installed a second, nested contracts 1.x.

## 0.2.1

### Changed

- Replaced the duplicate elliptic/bn.js secp256k1 implementations with one
  audited `@noble/curves` implementation shared by Node, browser and React
  Native builds. Public wire formats and signatures remain compatible.

## 0.2.0

### Licence: AGPL-3.0-only becomes Apache-2.0

**Breaking for anyone who tracks the licence, and for nobody else.**
`@oxy.so/protocol` is now Apache-2.0. The code, the API surface and the behaviour are
unchanged in this release. It exists to carry the licence change.

This is a widening. Every right the AGPL granted you, Apache-2.0 grants too,
and Apache-2.0 additionally drops the network copyleft and adds an express
patent grant. Nobody has to do anything, and no existing use of this package
becomes non-compliant.

Versions published before this one keep the licence they were published under,
permanently. `0.1.6` stays AGPL-3.0-only for anyone who already has it. A licence
change binds future versions only.

`@oxy.so/protocol` is below 1.0.0, where semver puts the breaking position in the minor
and `^0.1.6` does not accept `0.2.0`. Bumping the minor is therefore the
same signal a major bump gives a 1.x package: no consumer picks this up
without editing their manifest, which is the whole point.

### Added

- A `NOTICE` file, which Apache-2.0 section 4(d) requires downstream
  redistributors to reproduce, and a verbatim `LICENSE`.
