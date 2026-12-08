# OxyHost: the Oxy account of a Bloom app, on Android and the web

> Update 2026-12-08: an app uses `OxyAccount(clientId:)` (`OxyAccount.bloom`) on both
> platforms: the registry check, the boot, "Sign in with Oxy", the email calls, the refresh, the user and
> `client(_:)`. On the web "Sign in with Oxy" is the browser bridge then the QR, and the credential is the
> React app's own `localStorage` keys (`WebCredentialStore`). `OxyNativeHost` and the ContentProvider port are module `OxyAndroidHost`; the web's
> `OxyWebHost` is in `OxyHost`; the shared wire is `OxyClient` (in `../bloom`). Guide:
> [`docs/auth/bloom-client-sign-in.md`](../../../docs/auth/bloom-client-sign-in.md). The text below
> predates it where it says Android-only.

`OxyHost` is the Android host of `@oxy.so/core`'s Bloom lane (`../bloom`: `OxyCore`, `OxyDeviceSession`).
A Bloom app with no React Native and no JavaScript imports it and gets the whole session: the cold boot
(its own Keystore credential, else the one the device already holds), "Sign in with Oxy" proven by
Commons, the calls to the Oxy API with the 401 refresh, and the sign-out every official app shares.

```
bloom.json                       package "OxyHost", laid out by its folders (Bloom ADR 0012)
*.bloom                          module OxyHost: OxyAccount, AccountBackend (the web's; .native: Android's),
                                 the web host and its store (*.web.bloom, which the Kotlin build leaves out)
*.test.bloom                     OxyHostTests, beside the module (`bloom test`)
lib/OxyAndroidHost/              module OxyAndroidHost: OxyNativeHost and the ContentProvider port
modules/OxyPlatform/             native module "OxyPlatform": `extern native` and, in android/, the 82 lines of Kotlin behind it
conformance/                     run.sh (JVM run), check-package.sh (the package by path), android.txt
```

This folder was `packages/core/bloom-android` until 2026-12-08: it holds the web host too, so it is named for
the host. Nothing here changes `@oxy.so/core`'s TypeScript: this package is read by the Bloom builds only, and
`scripts/bloom.mjs` takes `bloom/` (`OxyCore`) as before. The account adapter, `OxyHostAccount`, is a
package of `@oxy.so/services`: [`../../services/bloom-android`](../../services/bloom-android/bloom.json).

## Using it from an app

An app lists every package whose modules it imports, `OxyCore` too; its modules depend on what they import:

```jsonc
// bloom.json
{
  "name": "MyApp",
  "app": { "id": "ai.gemies.app", /* ... */ "permissions": [...], "queries": [...], "platforms": { "android": 26, "web": true } },
  "dependencies": {
    "Bloom": "24.5.0",
    "OxyCore": { "path": "<oxy>/packages/core/bloom" },
    "OxyHost": { "path": "<oxy>/packages/core/bloom-host" },
  },
}
```

A `Package.bloom` app names the same paths: `.package("OxyHost", path: "<oxy>/packages/core/bloom-host")`.

```swift
import OxyCore          // OxySession, BootOutcome, SignInFailure ...
import OxyDeviceSession // the device session: the broker, SharedMirroringStore, bootJoiningDevice ...
import OxyAndroidHost   // OxyNativeHost (a module of this package)

let host = OxyNativeHost(clock: { Date.now.millisecondsSince1970 })   // apiURL defaults to https://api.oxy.so
let outcome = await host.boot()               // .session(_, _, user) | .signedOut(_); never signs in by itself
let signedIn = try await host.signInWithOxy() // false: Commons absent, holds no identity or refuses this app
let ended = await host.signOut()              // the active account leaves the device's one session
```

`import OxyDeviceSession` needs no package of its own: it is a module of `OxyCore`
(`../bloom/lib/OxyDeviceSession`). A working manifest and screen are in
[`docs/auth/examples/oxy-host-app`](../../../docs/auth/examples/oxy-host-app); it is the acceptance test of
Bloom's path dependencies (`conformance/check-package.sh`).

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

`bloom build android --target native` compiles the modules the app imports (and the ones they import)
into the app's Kotlin package and copies the native module's Kotlin (`OxyPlatform.kt`, in
`so.oxy.bloom.std`) into the Gradle project. An app that also builds for the web or iOS cannot import this package there: `OxyPlatform` is Android's
(`platforms: [.android(26)]`). It keeps the code that uses `OxyHost` in the native alternative of a file
(`X.native.bloom` replaces `X.bloom` in the native build, `bloom-toolchain.mdx`, "platform alternatives"), as
Gemies does for its settings storage.

## Checks

- `conformance/check-package.sh`: `bloomc check` of this package and of the example app that imports it by
  path, and the Kotlin backend over that app. Needs a Bloom that reads `.package(_, path:)`.
- `conformance/run.sh`: the JVM run, with no device. It assembles the sources into one temporary package
  (OxyAccountUI with the shape it will have once it imports OxyCore) and runs them against Kotlin stand-ins
  for what Android supplies and for the other Oxy apps' providers; it prints `conformance/android.txt`.
- Not verified without a device: `ContentResolver` and Binder, the Keystore, the signature permission and
  certificate check, package visibility, and the `Authorization` header
  ([`docs/auth/bloom-native-migration.md`](../../../docs/auth/bloom-native-migration.md), section 0).

[`docs/auth/bloom-native-gaps.md`](../../../docs/auth/bloom-native-gaps.md) lists what Bloom still lacks and
what here waits for it.
