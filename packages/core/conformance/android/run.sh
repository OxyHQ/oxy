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
# The sources are assembled into one package in a temporary directory, a module per folder of core's Bloom
# package (`../../lib/OxyCore`, `OxyDeviceSession`, `OxyClient`, `OxyHost` with its Android files,
# `../../modules/OxyPlatform`) and of services' (`ui/OxyAccountUI`, whose `OxyHostAccount.android.bloom` is the
# account adapter this runs), each module's files without its tests (`*.test.bloom`). bloom-native resolves each
# module's platform files (`X.android.bloom`, `X.native.bloom` over `X.bloom`; `X.web.bloom` left out).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
CORE=$(cd "$HERE/../.." && pwd)
SERVICES=$(cd "$CORE/../services" && pwd)
NATIVE=$BLOOM_NATIVE_SRC/packages/bloom-language-compiler/crates/native
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT

PKG=$OUT/pkg
mkdir -p "$PKG/Sources" "$PKG/Native"
# A module's own files: the `.bloom` files of its folder (not its subfolders, other modules) without its tests.
module() {
  mkdir -p "$PKG/Sources/$2"
  find "$1" -maxdepth 1 -type f -name '*.bloom' ! -name '*.test.bloom' ! -name '*.test.*.bloom' -exec cp {} "$PKG/Sources/$2/" \;
}
module "$CORE/lib/OxyCore" OxyCore
module "$CORE/lib/OxyDeviceSession" OxyDeviceSession
module "$CORE/lib/OxyClient" OxyClient
module "$CORE/lib/OxyHost" OxyHost
module "$SERVICES/ui/OxyAccountUI" OxyAccountUI
cp -R "$CORE/modules/OxyPlatform" "$PKG/Native/"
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
    .module("OxyHost", dependencies: ["OxyCore", "OxyDeviceSession", "OxyClient", "OxyPlatform"]),
    .module("OxyAccountUI", dependencies: ["OxyCore", "OxyDeviceSession", "OxyClient", "OxyHost"]),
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
  "$NATIVE"/tests/jvm/{JvmStubs,ComposeStubs,ModifierStubs,BloomUiStubs}.kt "$CORE/conformance/StateStubs.kt" 2>&1 | grep -v "^warning" || true
java -cp "$OUT/classes:$STDLIB:$COROUTINES:$ICU4J" AndroidHostKt | tee "$OUT/android.txt"

echo "== Lines are android.txt"
if diff "$OUT/android.txt" "$HERE/android.txt"; then echo "yes"; else echo "NO: the Android host changed what it prints"; exit 1; fi
