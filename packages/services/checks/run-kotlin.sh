#!/usr/bin/env bash
# The sign-in and account models' checks on the Kotlin backend (bloom-native, run on the JVM): the
# lines must be `expected.txt`, which `run.mjs` holds the TypeScript backend to.
#
#   BLOOM_NATIVE=<bloom-native> BLOOM_NATIVE_SRC=<Bloom checkout> ICU4J=<icu4j.jar> run-kotlin.sh
#
# ICU4J stands in for android.icu on the JVM (the Time and Localization externs format with it).
#
# The checks are the models', not Android's host: services' Bloom package is staged without its Android
# files (`OxyHostAccount.android.bloom`, which core's conformance/android/run.sh runs with the Android
# stand-ins it needs), its OxyCore dependency pointed at this checkout's packages/core.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SERVICES=$(cd "$HERE/.." && pwd)
CORE=$(cd "$SERVICES/../core" && pwd)
NATIVE=$BLOOM_NATIVE_SRC/packages/bloom-language-compiler/crates/native
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT

PKG=$OUT/pkg
mkdir -p "$PKG"
cp -R "$SERVICES/ui" "$SERVICES/checks" "$SERVICES/Resources" "$PKG/"
find "$PKG" -name '*.android.bloom' -delete
sed "s#\"path\": \"../core\"#\"path\": \"$CORE\"#" "$SERVICES/bloom.json" > "$PKG/bloom.json"

"$BLOOM_NATIVE" emit --target kotlin-compose "$PKG" --std Concurrency,Core,Time,JSON,URL --out "$OUT/kt" 2>&1 | tail -1
STD=$NATIVE/runtime/android/so/oxy/bloom/std
mkdir -p "$OUT/shim"
for f in TimeExterns LocalizationExterns; do
  # G9 (docs/auth/bloom-native-gaps.md): the same ICU4J stand-in and `registerBundledCatalogs` cut as core's run.sh.
  sed 's/android\.icu\./com.ibm.icu./g; s/android\.os\.Build\.VERSION\.SDK_INT/34/g' "$STD/$f.kt" | sed '/^\/\*\* Where the Android project carries/,$d' > "$OUT/shim/$f.kt"
done
cat > "$OUT/Main.kt" <<'KT'
import bloom.oxyservices.oxyaccountuichecks.runChecks
import java.util.concurrent.Executors
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.runBlocking
import so.oxy.bloom.std.BloomMain

fun main() {
  val main = Executors.newSingleThreadExecutor { work -> Thread(work, "bloom-main").apply { isDaemon = true } }
  BloomMain.dispatcher = main.asCoroutineDispatcher()
  runBlocking { for (line in runChecks()) println(line) }
  main.shutdown()
}
KT
G=${GRADLE_USER_HOME_DIR:-$HOME/.gradle}/caches/modules-2/files-2.1
jar() { find "$G/$1" -name "*.jar" ! -name "*sources*" | sort | tail -1; }
STDLIB=$(jar org.jetbrains.kotlin/kotlin-stdlib/2.2.10)
COROUTINES=$(jar org.jetbrains.kotlinx/kotlinx-coroutines-core-jvm)
CP="$(jar org.jetbrains.kotlin/kotlin-compiler-embeddable/2.2.10):$STDLIB:$(jar org.jetbrains.kotlin/kotlin-script-runtime/2.2.10):$(jar org.jetbrains.kotlin/kotlin-reflect/1.6.10):$(jar org.jetbrains.kotlin/kotlin-daemon-embeddable/2.2.10):$(jar org.jetbrains.intellij.deps/trove4j):$COROUTINES:$(jar org.jetbrains/annotations/13.0)"
RUNTIME=()
# The runtime files of the standard library modules the emitter wrote (HTTP.kt wants HttpExterns, and so on).
for f in Std Builtins Externs InPlace KeyPaths Tuples ConcurrencyExterns MainActor; do
  RUNTIME+=("$STD/$f.kt")
done
[ -f "$OUT/kt/so/oxy/bloom/std/Core.kt" ] && RUNTIME+=("$STD/CharacterKinds.kt")
[ -f "$OUT/kt/so/oxy/bloom/std/HTTP.kt" ] && RUNTIME+=("$STD/HttpExterns.kt")
[ -f "$OUT/kt/so/oxy/bloom/std/Logger.kt" ] && RUNTIME+=("$STD/LoggerExterns.kt")
java -cp "$CP" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -classpath "$STDLIB:$COROUTINES:$ICU4J" -d "$OUT/classes" \
  $(find "$OUT/kt" -name '*.kt') "${RUNTIME[@]}" "$OUT"/shim/*.kt "$OUT/Main.kt" \
  "$NATIVE"/tests/jvm/{JvmStubs,ComposeStubs,ModifierStubs,BloomUiStubs}.kt "$CORE/conformance/StateStubs.kt" 2>&1 | grep -v "^warning" || true
java -cp "$OUT/classes:$STDLIB:$COROUTINES:$ICU4J" MainKt > "$OUT/kt.txt"

echo "== The Kotlin backend prints expected.txt"
if diff "$OUT/kt.txt" "$HERE/expected.txt"; then echo "yes ($(wc -l < "$OUT/kt.txt" | tr -d ' ') lines)"; else echo "NO: the Kotlin backend disagrees with the TypeScript one"; exit 1; fi
