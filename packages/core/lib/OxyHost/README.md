# OxyHost: the Oxy account of a Bloom app, on Android and the web

`OxyHost` is a module of core's Bloom package (`packages/core/bloom.json`, package `OxyCore`): an app uses
`OxyAccount(clientId:)` (`OxyAccount.bloom`) on both platforms: the registry check, the boot, "Sign in with
Oxy", the email calls, the refresh, the user and `client(_:)`. On the web "Sign in with Oxy" is the browser
bridge then the QR, and the credential is the React app's own `localStorage` keys (`WebCredentialStore`). On
Android it is Commons over the ContentProviders, and the credential is the Keystore's. Guide:
[`docs/auth/bloom-client-sign-in.md`](../../../../docs/auth/bloom-client-sign-in.md).

A Bloom app with no React Native and no JavaScript imports it and gets the whole session: the cold boot (its
own credential, else on Android the one the device already holds), "Sign in with Oxy", the calls to the Oxy
API with the 401 refresh, and the sign-out every official app shares. Its live events are `OxyEvents.shared(account).on(event)`:
the server's events for the signed-in account over the app's ONE connection to Oxy (`SocketIOClient.shared(apiURL)`, `auth: { token }`),
as the React SDK's `useOxyEvent` hears them; an app never opens a second socket to Oxy.

```
OxyAccount.bloom                 the account, one observable for every app
OxyEvents.bloom                  Oxy's live events for the account (`useOxyEvent`), on the app's one Socket.IO connection
AccountBackend.bloom             the web's backend (`OxyWebHost`); what `bloom test` runs
AccountBackend.native.bloom      Android's backend (`OxyNativeHost`)
*.web.bloom                      the web: OxyWebHost, its credential store, the browser bridge's run
*.android.bloom                  Android: OxyNativeHost and the ContentProvider port, over `OxyPlatform`
*.test.bloom                     OxyHostTests, beside the module (`bloom test`)
../../modules/OxyPlatform/       native module "OxyPlatform": `extern native` and, in android/, the Kotlin behind it
../../conformance/android/       run.sh (JVM run), check-package.sh (the packages by path), android.txt
```

A build takes its own platform's files: a web build leaves the `.android` files (and so `OxyPlatform`) out, an
Android build the `.web` ones. This was the package `OxyHost` (`packages/core/bloom-host`, before that
`bloom-android`) until 2026-12-08; Android's host was its module `OxyAndroidHost`. Nothing here changes
`@oxy.so/core`'s TypeScript: `scripts/bloom.mjs` takes `lib/OxyCore` only. The signed-in account, the device's other
accounts (`refreshDirectory`, `switcherRows`) and switching (`activateContext`) are `OxyAccount`'s, the same code on Android
and the web; services' `OxyAccountMenu` draws them.

## Using it from an app

An app depends on core's Bloom package once; its modules depend on what they import:

```jsonc
// bloom.json
{
  "name": "MyApp",
  "app": { "id": "ai.gemies.app", /* ... */ "permissions": [...], "queries": [...], "platforms": { "android": 26, "web": true } },
  "dependencies": {
    "Bloom": "24.5.0",
    "OxyCore": { "path": "<oxy>/packages/core" },
  },
}
```

A `Package.bloom` app names the same path: `.package("OxyCore", path: "<oxy>/packages/core")`.

```swift
import OxyCore          // OxySession, BootOutcome, SignInFailure ...
import OxyClient        // OxyUser, accountDisplayName, the HTTP wire ...
import OxyHost          // OxyAccount; on Android also OxyNativeHost

@State private var account = OxyAccount(clientId: "<the app's Oxy application id>", apiURL: BuildConfig.oxyApi)
.task { await account.start() }
```

On Android an app may also drive the host itself:

```swift
import OxyDeviceSession // the device session: the broker, SharedMirroringStore, bootJoiningDevice ...

let host = OxyNativeHost(apiURL: BuildConfig.oxyApi, clock: { Date.now.millisecondsSince1970 })   // the app's bloom.json `config`
let outcome = await host.boot()               // .session(_, _, user) | .signedOut(_); never signs in by itself
let signedIn = try await host.signInWithOxy() // false: Commons absent, holds no identity or refuses this app
let ended = await host.signOut()              // the active account leaves the device's one session
```

That code belongs in an Android file of the app (`X.android.bloom`), as `OxyNativeHost` is. A working manifest
and screen are in [`docs/auth/examples/oxy-host-app`](../../../../docs/auth/examples/oxy-host-app); it is the
acceptance test of Bloom's path dependencies (`conformance/android/check-package.sh`).

`OxyNativeHost` is `@MainActor`. Pass `claims:` to read tokens another way than `decodeAccessTokenClaims` (OxyClient), and
`apiURL:` for another API (a development server).

### What the app's manifest must say

The native build writes the manifest from `App(...)`; there is nothing to patch afterwards. The host reads
two ContentProviders of the other Oxy apps (Commons' identity, and the device session of Commons and
Accounts), each guarded by a signature permission and invisible on Android 11+ unless `<queries>` lists it:

```swift
permissions: ["so.oxy.permission.IDENTITY", "so.oxy.permission.DEVICE_SESSION"],
declaredPermissions: ["so.oxy.permission.IDENTITY", "so.oxy.permission.DEVICE_SESSION"],
queries: [
  .provider("so.oxy.commons.identity"),
  .provider("so.oxy.commons.dev.identity"),
  .provider("so.oxy.commons.devicesession"),
  .provider("so.oxy.commons.dev.devicesession"),
  .provider("so.oxy.accounts.devicesession"),
  .provider("so.oxy.accounts.dev.devicesession"),
],
```

This is what `withOxySharedPermissions` (`packages/services/plugins`) writes for the Expo apps. `permissions:`
is `<uses-permission>`, `declaredPermissions:` is `<permission android:protectionLevel="signature">` (every
Oxy app declares both, so the install order never matters) and `queries:` is `<queries><provider/>`.

`declaredPermissions:` makes the app the owner of the two names on every device. An app signed with any key
but the Oxy ecosystem's cannot be installed beside Commons (`INSTALL_FAILED_DUPLICATE_PERMISSION`), and
blocks the apps that are signed with it. So a test id (`ai.gemies.app.nativedev`) leaves it out, and the id
that ships sets it together with `BLOOM_ANDROID_CERT_SHA256` for `bloom build android --target native --store`
(Bloom refuses that build without the pin: `docs/bloom-toolchain.mdx`, "The store release and the ecosystem
key"). The Oxy API needs `INTERNET`, which every native app already has.

### What the build does with it

`bloom build android --target native` compiles the modules the app imports (and the ones they import), with
their Android files, into the app's Kotlin package and copies the native module's Kotlin (`OxyPlatform.kt`, in
`so.oxy.bloom.std`) into the Gradle project. The web build takes the `.web` files instead and never reaches
`OxyPlatform`. iOS has no host yet.

## Checks

- `bloom check` and `bloom test` in `packages/core` (this module's tests run on the web build).
- `conformance/android/check-package.sh`: `bloomc check` of core's and services' Bloom packages and of the
  example app that imports core by path, and the Kotlin backend over that app.
- `conformance/android/run.sh`: the JVM run, with no device. It assembles the modules into one temporary
  package and runs them against Kotlin stand-ins for what Android supplies and for the other Oxy apps'
  providers; it prints `conformance/android/android.txt`.
- Not verified without a device: `ContentResolver` and Binder, the Keystore, the signature permission and
  certificate check, package visibility, and the `Authorization` header
  ([`docs/auth/bloom-native-migration.md`](../../../../docs/auth/bloom-native-migration.md), section 0).

[`docs/auth/bloom-native-gaps.md`](../../../../docs/auth/bloom-native-gaps.md) lists what Bloom still lacks and
what here waits for it.
