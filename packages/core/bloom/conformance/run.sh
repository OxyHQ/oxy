#!/usr/bin/env bash
# The credential lane's conformance program (Sources/Conformance), compiled by the TypeScript
# backend (bloomc, through a Bloom checkout's compiler addon) and by the Kotlin backend
# (bloom-native), each run; both must print the same lines.
#
#   BLOOM=<Bloom checkout, addon built> BLOOM_NATIVE=<bloom-native> ICU4J=<icu4j.jar> run.sh
#
# BLOOM_NODE_MODULES names a node_modules with esbuild (default: the checkout's). ICU4J stands in
# for android.icu on the JVM (the Time and Localization externs format with it). The Kotlin
# runtime is BLOOM_NATIVE_SRC's (default: BLOOM's) crates/native.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
PKG=$(cd "$HERE/.." && pwd)
NATIVE=${BLOOM_NATIVE_SRC:-$BLOOM}/packages/bloom-language-compiler/crates/native
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT

echo "== TypeScript backend"
node "$HERE/bundle.mjs" "$OUT/harness.mjs"
node "$OUT/harness.mjs" | tee "$OUT/ts.txt"

echo "== Kotlin backend"
"$BLOOM_NATIVE" emit --target kotlin-compose "$PKG" --std Concurrency,Core,Time,JSON,URL --out "$OUT/kt" 2>&1 | tail -1
STD=$NATIVE/runtime/android/so/oxy/bloom/std
mkdir -p "$OUT/shim"
for f in TimeExterns LocalizationExterns; do
  sed 's/android\.icu\./com.ibm.icu./g; s/android\.os\.Build\.VERSION\.SDK_INT/34/g' "$STD/$f.kt" > "$OUT/shim/$f.kt"
done
G=${GRADLE_USER_HOME_DIR:-$HOME/.local/share/bloom-lang/nativebackend/gradle-home}/caches/modules-2/files-2.1
jar() { find "$G/$1" -name "*.jar" ! -name "*sources*" | sort | tail -1; }
STDLIB=$(jar org.jetbrains.kotlin/kotlin-stdlib/2.2.10)
COROUTINES=$(jar org.jetbrains.kotlinx/kotlinx-coroutines-core-jvm)
CP="$(jar org.jetbrains.kotlin/kotlin-compiler-embeddable/2.2.10):$STDLIB:$(jar org.jetbrains.kotlin/kotlin-script-runtime/2.2.10):$(jar org.jetbrains.kotlin/kotlin-reflect/1.6.10):$(jar org.jetbrains.kotlin/kotlin-daemon-embeddable/2.2.10):$(jar org.jetbrains.intellij.deps/trove4j):$COROUTINES:$(jar org.jetbrains/annotations/13.0)"
RUNTIME=()
for f in Std Builtins Externs InPlace KeyPaths Tuples ConcurrencyExterns; do
  [ -f "$STD/$f.kt" ] && RUNTIME+=("$STD/$f.kt")
done
java -cp "$CP" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -classpath "$STDLIB:$COROUTINES:$ICU4J" -d "$OUT/classes" \
  $(find "$OUT/kt" -name '*.kt') "${RUNTIME[@]}" "$OUT"/shim/*.kt "$HERE/Conformance.kt" \
  "$NATIVE"/tests/jvm/{JvmStubs,ComposeStubs,ModifierStubs,BloomUiStubs}.kt "$HERE/StateStubs.kt" 2>&1 | grep -v "^warning" || true
java -cp "$OUT/classes:$STDLIB:$COROUTINES:$ICU4J" ConformanceKt | tee "$OUT/kt.txt"

echo "== Same lines"
if diff "$OUT/ts.txt" "$OUT/kt.txt"; then echo "yes"; else echo "NO: the backends disagree"; exit 1; fi
