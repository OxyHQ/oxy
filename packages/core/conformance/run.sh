#!/usr/bin/env bash
# The credential lane's conformance program (module Conformance, the `.bloom` files beside this script), compiled by the TypeScript
# backend (`bloomc build --lib`, run on plain Node) and by the Kotlin backend (bloom-native, run on
# the JVM); both must print the same lines.
#
#   BLOOMC=<bloomc> BLOOM_NATIVE=<bloom-native> BLOOM_NATIVE_SRC=<Bloom checkout> ICU4J=<icu4j.jar> run.sh
#
# BLOOMC is a compiler that reads bloom.json (Bloom ADR 0012: the toolchain's `bloom`); the one
# core pins predates it and reads only Package.bloom (scripts/bloom.mjs builds OxyCore alone, staged
# as such a package, for that reason). ICU4J stands in for android.icu on the JVM
# (the Time and Localization externs format with it). The Kotlin runtime is BLOOM_NATIVE_SRC's
# crates/native.
#
# The program reads OxyCore and OxyDeviceSession; it is built with them and OxyClient (lib/), staged as
# a package of their own (core's bloom.json and those folders). The rest of the package is the app
# host: `bloomc build --lib` of all of it stops at modules/OxyPlatform, Android's `extern native`
# module, which has no TypeScript bridge (docs/auth/bloom-native-gaps.md, G2), and its Kotlin would
# need the Android stand-ins of android/run.sh, which runs it.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
CORE=$(cd "$HERE/.." && pwd)
NATIVE=$BLOOM_NATIVE_SRC/packages/bloom-language-compiler/crates/native
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT

PKG=$OUT/pkg
mkdir -p "$PKG/lib" "$PKG/conformance"
cp "$CORE/bloom.json" "$PKG/"
for module in OxyCore OxyDeviceSession OxyClient; do cp -R "$CORE/lib/$module" "$PKG/lib/"; done
cp "$HERE"/*.bloom "$PKG/conformance/"

echo "== TypeScript backend"
BLOOMC=${BLOOMC:?set BLOOMC to a bloom that reads bloom.json (Bloom ADR 0012)}
case "$BLOOMC" in *.js) RUN_BLOOMC=(node "$BLOOMC") ;; *) RUN_BLOOMC=("$BLOOMC") ;; esac
"${RUN_BLOOMC[@]}" build "$PKG" --out "$OUT/lib" --lib --no-cache > /dev/null
cp "$HERE/run.mjs" "$OUT/lib/"
node "$OUT/lib/run.mjs" | tee "$OUT/ts.txt"

echo "== Kotlin backend"
"$BLOOM_NATIVE" emit --target kotlin-compose "$PKG" --std Concurrency,Core,Time,JSON,URL,HTTP,Storage --out "$OUT/kt" 2>&1 | tail -1
STD=$NATIVE/runtime/android/so/oxy/bloom/std
mkdir -p "$OUT/shim"
for f in TimeExterns LocalizationExterns; do
  # G9 (docs/auth/bloom-native-gaps.md): `registerBundledCatalogs` reads Android assets with org.json, which the
  # JVM has no stand-in for; it is cut (a runtime that has no such function is left as it is).
  sed 's/android\.icu\./com.ibm.icu./g; s/android\.os\.Build\.VERSION\.SDK_INT/34/g' "$STD/$f.kt" | sed '/^\/\*\* Where the Android project carries/,$d' > "$OUT/shim/$f.kt"
done
G=${GRADLE_USER_HOME_DIR:-$HOME/.gradle}/caches/modules-2/files-2.1
jar() { find "$G/$1" -name "*.jar" ! -name "*sources*" | sort | tail -1; }
STDLIB=$(jar org.jetbrains.kotlin/kotlin-stdlib/2.2.10)
COROUTINES=$(jar org.jetbrains.kotlinx/kotlinx-coroutines-core-jvm)
CP="$(jar org.jetbrains.kotlin/kotlin-compiler-embeddable/2.2.10):$STDLIB:$(jar org.jetbrains.kotlin/kotlin-script-runtime/2.2.10):$(jar org.jetbrains.kotlin/kotlin-reflect/1.6.10):$(jar org.jetbrains.kotlin/kotlin-daemon-embeddable/2.2.10):$(jar org.jetbrains.intellij.deps/trove4j):$COROUTINES:$(jar org.jetbrains/annotations/13.0)"
RUNTIME=()
for f in Std Builtins Externs InPlace KeyPaths Tuples ConcurrencyExterns MainActor; do
  [ -f "$STD/$f.kt" ] && RUNTIME+=("$STD/$f.kt")
done
# G9: the standard library modules the backend emitted bring their externs (Core.kt wants CharacterKinds,
# HTTP.kt HttpExterns, Logger.kt LoggerExterns); an older backend emits fewer modules.
[ -f "$OUT/kt/so/oxy/bloom/std/Core.kt" ] && RUNTIME+=("$STD/CharacterKinds.kt")
[ -f "$OUT/kt/so/oxy/bloom/std/HTTP.kt" ] && RUNTIME+=("$STD/HttpExterns.kt")
[ -f "$OUT/kt/so/oxy/bloom/std/Logger.kt" ] && RUNTIME+=("$STD/LoggerExterns.kt")
# OxyClient (the HTTP wire, the credential store) brings HTTP and Storage.
[ -f "$OUT/kt/so/oxy/bloom/std/Storage.kt" ] && RUNTIME+=("$STD/StorageExterns.kt")
java -cp "$CP" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -classpath "$STDLIB:$COROUTINES:$ICU4J" -d "$OUT/classes" \
  $(find "$OUT/kt" -name '*.kt') "${RUNTIME[@]}" "$OUT"/shim/*.kt "$HERE/Conformance.kt" \
  "$NATIVE"/tests/jvm/{JvmStubs,ComposeStubs,ModifierStubs,BloomUiStubs}.kt "$HERE/StateStubs.kt" 2>&1 | grep -v "^warning" || true
java -cp "$OUT/classes:$STDLIB:$COROUTINES:$ICU4J" ConformanceKt | tee "$OUT/kt.txt"

echo "== Same lines"
if diff "$OUT/ts.txt" "$OUT/kt.txt"; then echo "yes"; else echo "NO: the backends disagree"; exit 1; fi

# The pure helpers' lines are also what core's TypeScript functions print for the same table
# (helpers.txt, held to them by src/utils/__tests__/bloomHelpers.test.ts).
echo "== Helper lines are helpers.txt"
if grep -E '^(handle|links|support|locale) ' "$OUT/ts.txt" | diff - "$HERE/helpers.txt"; then echo "yes"; else echo "NO: the helpers disagree with the TypeScript ones"; exit 1; fi

# OxySession's lines are what core's TypeScript cold boot prints for the same scenarios
# (session.txt, held to it by src/boot/__tests__/oxySessionParity.test.ts).
echo "== Session lines are session.txt"
if grep -E '^(boot|mint) ' "$OUT/ts.txt" | diff - "$HERE/session.txt"; then echo "yes"; else echo "NO: OxySession disagrees with the TypeScript cold boot"; exit 1; fi

# OxyAuth's lines are what core's TypeScript `oxy.auth` prints for the same cases (auth.txt, held
# to it by src/api/__tests__/oxyAuthParity.test.ts).
echo "== Auth lines are auth.txt"
if grep -E '^auth ' "$OUT/ts.txt" | diff - "$HERE/auth.txt"; then echo "yes"; else echo "NO: OxyAuth disagrees with oxy.auth"; exit 1; fi

# The shared device session and "Sign in with Oxy" on the device (OxyDeviceSession, DeviceChecks.bloom)
# on fake ContentProviders that answer as `OxyDeviceSessionProvider` and `OxyIdentityHostProvider` do.
# Its join and publish decisions are what core's TypeScript `sharedDeviceCredential.ts` decides for
# the same slots (device.txt, held to them by src/session/__tests__/oxyDeviceSessionParity.test.ts).
echo "== Device lines are device.txt"
if grep -E '^(device|identity|mirror|join) ' "$OUT/ts.txt" | diff - "$HERE/device.txt"; then echo "yes"; else echo "NO: OxyDeviceSession changed what it prints"; exit 1; fi
