#!/usr/bin/env bash
# The Android host on the JVM, with no device: OxyHost (the ContentProvider port, the HTTP wire, the
# Keystore credential store) compiled by bloom-native together with `OxyPlatform.kt`, and run
# against Kotlin stand-ins for what Android supplies (`Bundle`, `Uri`, `ContentResolver`,
# `PackageManager`, the Keystore store) and for what the other Oxy apps host: a provider that
# answers as `OxyDeviceSessionProvider` and `OxyIdentityHostProvider` do, and a server that answers
# as the Oxy API does. It prints `android.txt`; the lines must not change.
#
#   BLOOM_NATIVE=<bloom-native> BLOOM_NATIVE_SRC=<Bloom checkout> ICU4J=<icu4j.jar> run.sh
#
# The sources are assembled into one package in a temporary directory, from `../../bloom` (OxyCore,
# OxyDeviceSession, OxyClient), `..` (OxyHost, `lib/OxyAndroidHost`, `modules/OxyPlatform`), `../../../services/bloom-android` (OxyHostAccount) and
# `../../../services/bloom` (OxyAccountUI), each module's files without its tests (`*.test.bloom`). Bloom can import a package by path now
# (`../bloom.json` is checked that way by `check-package.sh`), but OxyHostAccount reads OxyCore and OxyAccountUI, which
# both declare the sign-in types (docs/auth/bloom-native-gaps.md, G11): the assembly gives OxyAccountUI
# the shape it will have once it imports OxyCore, which is the only reason it is still assembled here.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ANDROID=$(cd "$HERE/.." && pwd)
CORE=$(cd "$ANDROID/../bloom" && pwd)
SERVICES=$(cd "$ANDROID/../../services/bloom" && pwd)
ACCOUNT=$(cd "$ANDROID/../../services/bloom-android" && pwd)
NATIVE=$BLOOM_NATIVE_SRC/packages/bloom-language-compiler/crates/native
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT

PKG=$OUT/pkg
mkdir -p "$PKG/Sources" "$PKG/Native"
# A module's own files: the `.bloom` files of its folder (not its subfolders, other modules) without its tests.
module() {
  mkdir -p "$PKG/Sources/$2"
  find "$1" -maxdepth 1 -name '*.bloom' ! -name '*.test.bloom' ! -name '*.test.*.bloom' -exec cp {} "$PKG/Sources/$2/" \;
}
module "$CORE" OxyCore
module "$CORE/lib/OxyDeviceSession" OxyDeviceSession
module "$CORE/lib/OxyClient" OxyClient
module "$ANDROID/lib/OxyAndroidHost" OxyAndroidHost
module "$ANDROID" OxyHost
cp -R "$ACCOUNT/Sources/OxyHostAccount" "$SERVICES/Sources/OxyAccountUI" "$PKG/Sources/"
# OxyAccountUI as it will be once it imports OxyCore: its copy of the sign-in types (SignInService.bloom,
# "moved verbatim" into OxyCore's SignIn.bloom) goes, and each file reads OxyCore's.
rm "$PKG/Sources/OxyAccountUI/SignInService.bloom"
for f in "$PKG"/Sources/OxyAccountUI/*.bloom; do
  { echo "import OxyCore"; cat "$f"; } > "$f.tmp" && mv "$f.tmp" "$f"
done
cp -R "$ANDROID/modules/OxyPlatform" "$PKG/Native/"
cat > "$PKG/Package.bloom" <<'BLOOM'
let package = Package(
  name: "OxyAndroid",
  platforms: [.android(26)],
  dependencies: [.package("Bloom", from: "23.9.1")],
  targets: [
    .module("OxyCore"),
    .module("OxyDeviceSession", dependencies: ["OxyCore"]),
    .module("OxyClient", dependencies: ["OxyCore", "OxyDeviceSession"]),
    .native("OxyPlatform", kotlin: "Native/OxyPlatform/android"),
    .module("OxyAccountUI", dependencies: ["OxyCore"]),
    .module("OxyAndroidHost", dependencies: ["OxyCore", "OxyDeviceSession", "OxyClient", "OxyPlatform"]),
    .module("OxyHost", dependencies: ["OxyCore", "OxyDeviceSession", "OxyClient", "OxyAndroidHost"]),
    .module("OxyHostAccount", dependencies: ["OxyCore", "OxyDeviceSession", "OxyClient", "OxyAndroidHost", "OxyAccountUI"]),
  ]
)
BLOOM

echo "== bloom check"
"$BLOOMC" check "$PKG" 2>&1 | grep -v "B0602\|NativeOxyPlatformBridge\|^ *|\|^ *=\|^$\|^help:\|^ *-->\|^ *[0-9]* |" || true

echo "== Kotlin backend"
"$BLOOM_NATIVE" emit --target kotlin-compose "$PKG" --std Concurrency,Core,Time,JSON,URL,HTTP,Storage --out "$OUT/kt" 2>&1 | tail -1
STD=$NATIVE/runtime/android/so/oxy/bloom/std
mkdir -p "$OUT/shim"
for f in TimeExterns LocalizationExterns; do
  # G9 (docs/auth/bloom-native-gaps.md): the same ICU4J stand-in and `registerBundledCatalogs` cut as core's run.sh.
  sed 's/android\.icu\./com.ibm.icu./g; s/android\.os\.Build\.VERSION\.SDK_INT/34/g' "$STD/$f.kt" | sed '/^\/\*\* Where the Android project carries/,$d' > "$OUT/shim/$f.kt"
done
G=${GRADLE_USER_HOME_DIR:-$HOME/.gradle}/caches/modules-2/files-2.1
jar() { find "$G/$1" -name "*.jar" ! -name "*sources*" | sort | tail -1; }
STDLIB=$(jar org.jetbrains.kotlin/kotlin-stdlib/2.2.10)
COROUTINES=$(jar org.jetbrains.kotlinx/kotlinx-coroutines-core-jvm)
CP="$(jar org.jetbrains.kotlin/kotlin-compiler-embeddable/2.2.10):$STDLIB:$(jar org.jetbrains.kotlin/kotlin-script-runtime/2.2.10):$(jar org.jetbrains.kotlin/kotlin-reflect/1.6.10):$(jar org.jetbrains.kotlin/kotlin-daemon-embeddable/2.2.10):$(jar org.jetbrains.intellij.deps/trove4j):$COROUTINES:$(jar org.jetbrains/annotations/13.0)"
RUNTIME=()
for f in Std Builtins Externs InPlace KeyPaths Tuples ConcurrencyExterns MainActor CharacterKinds HttpExterns LoggerExterns StorageExterns; do
  RUNTIME+=("$STD/$f.kt")
done
java -cp "$CP" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -classpath "$STDLIB:$COROUTINES:$ICU4J" -d "$OUT/classes" \
  $(find "$OUT/kt" -name '*.kt') "${RUNTIME[@]}" "$OUT"/shim/*.kt \
  "$PKG/Native/OxyPlatform/android/so/oxy/bloom/std/OxyPlatform.kt" "$HERE"/stubs/*.kt "$HERE"/AndroidHost.kt \
  "$NATIVE"/tests/jvm/{JvmStubs,ComposeStubs,ModifierStubs,BloomUiStubs}.kt "$ANDROID/../bloom/conformance/StateStubs.kt" 2>&1 | grep -v "^warning" || true
java -cp "$OUT/classes:$STDLIB:$COROUTINES:$ICU4J" AndroidHostKt | tee "$OUT/android.txt"

echo "== Lines are android.txt"
if diff "$OUT/android.txt" "$HERE/android.txt"; then echo "yes"; else echo "NO: the Android host changed what it prints"; exit 1; fi
