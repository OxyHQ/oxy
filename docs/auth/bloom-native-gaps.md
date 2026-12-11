# Bloom gaps found while moving the Oxy session to native Bloom

- Status: findings of the branch `claude/oxy-bloom-native`. Bloom was **not edited**; each gap lists a
  minimal reproduction and the smallest workaround this repository uses.
- Date: 2026-12-04
- Toolchain: `bloomc` and `bloom-native` built locally on 2026-12-04
  (`/Users/nate/Developer/OxyHQ/.android-build/bloom-toolchain/standalone-product-target/debug`), with the
  runtime sources of Bloom `97ace6e0` (`BLOOM_NATIVE_SRC`). `@oxy.so/core`'s TypeScript is generated with
  the pinned `@oxy.so/bloom-language-compiler` 1.19.0 (from the bun cache); where a gap was seen only with
  the local build it says so.

Every reproduction below was run; the ones marked (source) were read in the Bloom source and not run.

## Update 2026-12-05: the host is a package an app imports by path

Update 2026-12-08: there is one Bloom package per npm package, in that package's own folder. Core's
(`packages/core/bloom.json`, package `OxyCore`) holds `lib/OxyCore`, `lib/OxyClient`, `lib/OxyDeviceSession`,
`lib/OxyHost` (the host, which was the package `OxyHost` in `packages/core/bloom-host`, before that
`bloom-android`, with Android's host, module `OxyAndroidHost`, now its `*.android.bloom` files) and the native
module `modules/OxyPlatform`. Services' (`packages/services/bloom.json`, package `OxyServices`) holds
`ui/OxyAccountUI`, which imports OxyCore by path; the account adapter (`OxyHostAccount`, the package
`packages/services/bloom-android` before) is its Android file. `docs/auth/examples/oxy-host-app` is an app that
imports core's package. How an app uses it: [`packages/core/lib/OxyHost/README.md`](../../packages/core/lib/OxyHost/README.md).

| Gap | State |
|---|---|
| G1 manifest | Closed in Bloom (`App(permissions:, declaredPermissions:, queries:)`, written by the native manifest; a `--store` build that declares permissions needs `BLOOM_ANDROID_CERT_SHA256`). The example's generated manifest has both `<permission>`, both `<uses-permission>` and the six `<provider>` queries. Bloom `52597d782`, on the branch `claude/toolbar-rename`, not yet in a release. |
| G3 path dependencies | Closed in Bloom (`27779661c`, same branch). Verified here: `bloomc check` of `OxyHost` (0 errors), of the example app (0 errors), `bloom-native emit` of it (31 files) and a real `bloom build android --target native` of it (Gradle `BUILD SUCCESSFUL`, an APK). Depends on Bloom: **a Bloom that has not shipped that commit stops at B0801 on `import OxyCore`**. |
| G4 `.native` Kotlin | Closed in Bloom (`79c92b001`): `OxyPlatform.kt` is copied into the generated project (`so/oxy/bloom/std/OxyPlatform.kt`, seen in the build above). |
| `Concurrency` not linked (`Task` of OxyCore) | The build above links it: Bloom `be8491abb` (same branch; the snapshot below had it as an uncommitted change). Depends on Bloom. |
| G11 (new) | Closed 2026-12-08: OxyAccountUI imports OxyCore, see below. |

The toolchain of the checks above is a copy of `target-bloom2/debug` (`bloomc`, `bloom-native`, `bloom`) taken
on 2026-12-05 00:00: Bloom's worktree `sheet-optical-scope` at `27779661c` plus the uncommitted Concurrency
change that became `be8491abb`. The
toolchains `standalone-product-target` and `a60bf349-target` do not read path dependencies (the same
`check-package.sh` fails there with B0801). `conformance/run.sh` still runs on `standalone-product-target`.

### G11. `OxyHostAccount` cannot be imported until OxyAccountUI imports OxyCore  (closed 2026-12-08)

Closed: `OxyAccountUI` (now `packages/services/ui/OxyAccountUI`) imports OxyCore and its `SignInService.bloom`
is gone; services' bloom.json depends on `OxyCore` by path (`../core`), and `OxyHostAccount` is
`OxyHostAccount.android.bloom` of that module. `bloom check` of `packages/services` has 0 errors. The pinned
1.19.0 lane (`check:bloom`, `checks/run.mjs`) still cannot build another package's module, so it stages
OxyCore's files as a module of the staged package, as `conformance/run.sh` did. What follows is the gap as it
was found.

`OxyHostAccount` reads `OxyCore` (`SignInFailure`, ...) and `OxyAccountUI` (`AccountHost`, ...), and both declare
the sign-in types (`SignInService.bloom` is "moved verbatim" into OxyCore's `SignIn.bloom`):

```
$ bloomc check packages/services/bloom-android
error[B0807]: `SignInFailure` is declared in more than one place
error[B0807]: `AccountOption` is declared in more than one place   (and the two constructors, 6 errors in all)
```

Not a Bloom bug: the fix is in `packages/services/bloom`, `OxyAccountUI` dropping `SignInService.bloom` and
declaring `.package("OxyCore", path: ...)`. With that change (tried on a copy, not committed) `bloomc check`
passes with 0 errors, but the TypeScript library build, which is `@oxy.so/services`' published lane, stops:

```
$ bloomc build svc --out out --lib --emit ts
bloomc: .../svc/Sources/OxyAccountUI/SignUpRules.bloom: .../core/Sources/OxyCore/SignIn.bloom is outside the package
        .../svc: a library's modules are its own
```

(Bloom's documentation says a dependency that is also an npm package is imported from its `bloom` entry:
`.package("OxyCore", npm: "@oxy.so/core")`, which needs the pinned `@oxy.so/bloom-language-compiler` 1.19.0
to be replaced by one that reads it, and a core release to point at.) So it is not done here: it changes the
published Bloom lane of `@oxy.so/services` (`check:bloom`, its TypeScript output). Decision for the owner.
Until then `OxyHostAccount` is its own package (it cannot sit in `OxyHost`, which must check), it is not in
services' `files`, and `conformance/run.sh` assembles OxyAccountUI with the copy removed and runs the adapter
(53 lines, unchanged). Gemies does not need it yet: it signs in through `OxyNativeHost`.

## Blockers for a 100 % native Gemies

### G1. The native Android manifest ignores `App(permissions:)` and has no `<permission>` or `<queries>`  (source; closed in Bloom, see the update above)

`bloom-native emit --target kotlin-compose --android-project` writes a fixed manifest template
(`crates/native/src/android.rs:689-707`): `INTERNET`, `ACCESS_NETWORK_STATE`, one activity and the
`BloomPlatformInit` provider. `grep -n permission crates/native/src/android.rs` finds only the two
`INTERNET`-class lines. So, in the native build:

- `app: App(id: "ai.gemies.app", permissions: ["so.oxy.permission.IDENTITY", ...])` is not read;
- a signature permission cannot be declared (`<permission android:protectionLevel="signature">`);
- there is no `queries:` (providers, packages), so Android 11+ package visibility hides Commons' and
  Accounts' providers and `ContentResolver.call` silently answers nothing.

What the app must end up with, and what the Expo plugin emits today, is in
[`bloom-native-migration.md` section 4.4](./bloom-native-migration.md#44-what-a-native-gemies-manifest-must-end-up-with).
Smallest Bloom change: `App(permissions:, declaredPermissions:, queries:)` written by both manifests
(the hybrid build already writes `<uses-permission>`, `crates/bloomc/src/android/mod.rs:741`), or a raw
`manifestExtra`. Without it, the manifest has to be patched after generation.

There is also no native equivalent of `withOxyReleaseSigning`, the guard that fails a release build unless
it is signed with the Oxy ecosystem key. An app that declares the permissions under another key takes
ownership of them and blocks every correctly signed Oxy app (`INSTALL_FAILED_DUPLICATE_PERMISSION`). It must
exist before a native `ai.gemies.app` ships.

### G2. A `.native` target stops the TypeScript library build

`@oxy.so/core/bloom` is generated from `packages/core/bloom` by `bloomc build --lib --emit ts`
(`scripts/bloom.mjs`, `check:bloom` in core's `test`). A `.native` target in that package's `Package.bloom`
makes the build fail:

```
// Package.bloom
.module("Host", dependencies: ["Platform"]),
.native("Platform", kotlin: "Native/Platform/kt"),
// Native/Platform/Platform.bloom
extern native "Platform" { @extern("ask") public func ask(_ x: String) async throws -> String }

$ bloomc build . --out out --lib --emit ts
bloomc: .../Native/Platform/Platform.bloom: cannot find the module ./NativePlatformBridge
        (a platform's alternative needs `--platform`)
```

(`bloomc check` only warns, B0602.) Workaround here: until 2026-12-08 the Android sources lived in a package of
their own (`OxyHost`, `packages/core/bloom-android`, then `bloom-host`), which imported `OxyCore` by path (G3).
Since then they are in core's one Bloom package (`modules/OxyPlatform`, `lib/OxyHost/*.android.bloom`), and each
build that needs TypeScript stages only the modules it builds: `scripts/bloom.mjs` takes `lib/OxyCore`,
`conformance/run.sh` `lib/OxyCore`, `OxyDeviceSession` and `OxyClient`.

**Closed in Bloom's `bloom` branch (2026-12-08, not yet in a release):** `--lib` writes a package's `extern native`
module's bridge as a stub (`isAvailable()` false, every call throws or rejects naming the module), takes one file
of a module's platform alternatives, leaves the tests out and declares a default before a required parameter as
TS accepts it. `bloomc build packages/core --lib --platform web` (or `android`) builds the whole package, and
`conformance/run.sh` builds core as it stands. `scripts/bloom.mjs` and services' `checks/run.mjs` keep staging
until core pins a compiler release that reads `bloom.json`.

### G3. A package cannot import another package's modules by `path:`  (closed in Bloom, see the update above)

```
// B/Package.bloom
dependencies: [.package("A", path: "../A")], targets: [.module("B", dependencies: ["A"])]
// B/Sources/B/File.bloom
import A          // A is ../A/Sources/A
$ bloomc check B
error[B0801]: no module `A`  (not a target of this package or a package it depends on)
```

Also with `build --lib` and `bloom-native emit`. The docs say a package from npm is read from
`node_modules/@oxy.so/core/bloom/Package.bloom` (`.package("OxyCore", npm: ...)`), "the React Native and web
builds only: the native build does not read it yet" (`bloom-toolchain.mdx`). Consequences:

- a native app cannot `import OxyCore`, `OxyDeviceSession` or `OxyAccountUI` from this repository;
- `OxyAccountUI` cannot drop its copy of the sign-in types (`SignInService.bloom`, "moved verbatim" into
  OxyCore's `SignIn.bloom`), and a file that reads both gets `B0807` (`AccountOption is declared in more than
  one place`). `OxyHostAccount` was the first such file; the Android conformance run assembled
  `OxyAccountUI` the way it would be once it imported OxyCore, which it now does (G11).

### G4. The native backend does not wire `.native` Kotlin  (closed in Bloom, see the update above)

With a `.native` target imported by a module, `bloom-native emit` writes a bare call and copies nothing:

```
// Native/OxyProbe/OxyProbe.bloom
extern native "OxyProbe" { @extern("readSlot") public func readSlot(_ a: String) async throws -> [String: String] }
// Sources/Proto/Probe.bloom
import OxyProbe
public func run() async -> String { let m = try await readSlot("a") ... }

$ bloom-native emit --target kotlin-compose . --out out
out/bloom/proto/proto/Probe.kt:   val m = readSlot("a")        // imports so.oxy.bloom.std.* only
```

So the Kotlin must be a top-level function in `so.oxy.bloom.std` (or the caller's package), as the standard
library's own externs are, and the app's Gradle project must compile it: `--android-project` does not copy a
`.native` target's `kotlin:` directory (no code for it in `crates/native/src`; the hybrid build does wire it,
`crates/bloomc/src/android/mod.rs:364`). `Platform.kt`'s comment mentions `object Name : NameSpec` for an app's
`extern native` objects; nothing in `kotlin.rs` emits calls that way (searched). This branch writes
`Native/OxyPlatform/kt/so/oxy/bloom/std/OxyPlatform.kt` accordingly and compiles it with the generated code
in `conformance/run.sh`; copying it into the Gradle project is the app's build step until Bloom does it.

## Bugs in the compilers

### G5. TypeScript backend: two optional-chained bindings in one `guard`

```
public func f(_ payload: JSONValue?) -> String? {
  guard let o = payload?.object else { return none }
  guard let token = o["a"]?.string, let e = o["b"]?.string else { return none }
  return "\(token)\(e)"
}
$ bloomc build . --out out --lib --emit ts
bloomc: out/Sources/B/A.ts: Unexpected token
```

One binding per `guard` works (and `guard let a = p.x, let b = p.y`). Seen with the local `bloomc`; the file is
not written. `DeviceMint.bloom` uses one binding per `guard`.

### G6. Kotlin backend: a fieldless struct with an explicit `init() {}`

```
public protocol Port { func ask() async -> String }
public struct Empty: Port { public init() {}  public func ask() async -> String { "x" } }
$ bloom-native emit --target kotlin-compose . --out out
fun Empty__init(): Empty { var self: Empty; return self }     // kotlinc: variable 'self' must be initialized
```

Without the explicit `init`, the struct emits as `data object Empty` and is used as `Empty` (no call).
`AndroidContentProviderPort` has no `init`.

### G7. Kotlin backend: `error as? HTTPError` inside a `catch` never matches

The standard library says `error as? HTTPError` reads one from any error. On Kotlin the thrown value is a
`BloomError` that holds the `HTTPError`, and the emitted cast is `(error as? HTTPError)` with no unwrap:

```
do { _ = try await client.send(.post, "/x") }
catch { if let failed = error as? HTTPError { return failed.status }  return -1 }    // Kotlin: always -1
catch let failed as HTTPError { return failed.status }                                  // works on both
```

Found by the JVM run: every non-2xx of the first version of `HttpAuthTransport` read as "offline". The
transports use `catch let failed as HTTPError`.

### G8. A Bloom member lookup conflates JSON `null` and absent

`o["userId"]` answers `none` for `{"userId": null}` and for `{}`. Core's TypeScript lane keeps them apart
(`Claim.empty` and `Claim.absent`, `utils/tokenClaims.ts: claimOf`). `tokenClaims(ofPayload:)` reads both as
absent; no Oxy token carries a null claim.

## Toolchain and test-harness drift

### G9. `conformance/run.sh` (then `packages/core/bloom/conformance/run.sh`) did not run on a current toolchain

On this machine (no `node_modules` in this worktree, the toolchain above):

- the TypeScript half needs `@oxy.so/bloom` resolvable from the temporary build (the standard library's
  `system-dialogs.js` imports `@oxy.so/bloom/surfaces`);
- the Kotlin half lists eight runtime files, but a current `bloom-native` also emits `Core.kt`, `HTTP.kt` and
  `Logger.kt`, whose externs live in `CharacterKinds.kt`, `HttpExterns.kt` and `LoggerExterns.kt`, and the
  `LocalizationExterns.kt` shim needs its `registerBundledCatalogs` (Android assets, `org.json`) cut.

`run.sh` now handles the second and third (it adds the externs of the modules the backend emitted, and cuts
`registerBundledCatalogs` from the ICU4J stand-in; both are no-ops on a runtime without them) and runs to
exit 0 here, with the same lines on both backends and the five line files matching. `packages/core/conformance/android/run.sh`
and `packages/services/checks/run-kotlin.sh` carry the same two workarounds, each marked G9. What stays outside the
repository is the first point: `@oxy.so/bloom` has to be resolvable from the temporary build, as it is in CI
(`node_modules`); here it was a stub package in the parent of the temporary directory.

2026-12-08, with the toolchain `dev-dots-target` (Bloom's `bloom` branch): the TypeScript half stops again,
before and after core's packages were merged, at the build's own type check of the standard library
(`std/Bloom/HTTP.d.ts: A required parameter cannot follow an optional parameter`), with `--emit ts` and
`--emit js`. A Bloom bug, not fixed here.

### G10. The HTTP intercept has no headers

`BloomHttp.intercept` is `(method, url, body) -> HTTPReply?`: a JVM run cannot assert that a request carried
`Authorization: Bearer ...`. The JVM run therefore proves the 401 → refresh → retry path by the requests it
sees, not by their header. A device is needed for the header (see the report).

## Update 2026-12-08: the client sign-in port

New gaps met while porting the sign-in to pure Bloom (B9 to B14, and what the 1.19.0 pin keeps out) are listed
with what each blocks in [`bloom-client-sign-in.md`](./bloom-client-sign-in.md#what-bloom-must-add). G5 is
still met with the pinned 1.19.0 (`ApplicationLane.bloom` uses one binding per `guard`).

## Update 2026-12-08 (later): what Bloom added for the web sign-in

Bloom's `bloom` branch now has the secure random, the raw `localStorage`, the deadline, the foreground event,
the popup and the QR the client sign-in needed, plus B9 (Kotlin takes one platform alternative), B10
(`bloom test` finds a file that is only alternatives) and B8 (`--lib` builds over a `path:` dependency).
`OxyHost` uses them; the table, with what is still open, is in
[`bloom-client-sign-in.md`](./bloom-client-sign-in.md#what-bloom-must-add).
