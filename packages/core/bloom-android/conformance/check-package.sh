#!/usr/bin/env bash
# The host as a package an app imports by path: `../Package.bloom` is checked as it stands, and the
# app in docs/auth/examples/oxy-host-app (the manifest an app writes) is checked and compiled by the
# Kotlin backend against it. It needs a Bloom that reads `.package(_, path:)` (docs/auth/bloom-native-gaps.md,
# G3); an older one stops at B0801 on the first `import OxyCore`.
#
#   BLOOMC=<bloomc> BLOOM_NATIVE=<bloom-native> check-package.sh
#
# `OxyHostAccount` (../../../services/bloom-android) is reported and not asserted: it reads OxyCore and
# OxyAccountUI, which both declare the sign-in types (G11), so its only errors are B0807 and what they
# cause until OxyAccountUI imports OxyCore. `run.sh` runs it with OxyAccountUI assembled that way.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ANDROID=$(cd "$HERE/.." && pwd)
ACCOUNT=$(cd "$ANDROID/../../services/bloom-android" && pwd)
EXAMPLE=$(cd "$ANDROID/../../../docs/auth/examples/oxy-host-app" && pwd)
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT

echo "== bloom check: OxyHost"
"$BLOOMC" check "$ANDROID" 2>&1 | tee "$OUT/host.txt" | grep -E "^(error|warning|bloomc)" || true
grep -q "(0 errors" "$OUT/host.txt" || { echo "NO: OxyHost does not check"; exit 1; }

echo "== bloom check: an app that imports OxyHost by path"
"$BLOOMC" check "$EXAMPLE" 2>&1 | tee "$OUT/app.txt" | grep -E "^(error|warning|bloomc)" || true
grep -q "(0 errors" "$OUT/app.txt" || { echo "NO: the example app does not check"; exit 1; }

echo "== Kotlin backend: the same app"
"$BLOOM_NATIVE" emit --target kotlin-compose "$EXAMPLE" --out "$OUT/kt" 2>&1 | tail -1
for f in oxyandroidhost/OxyNativeHost oxyhost/OxyAccount oxyclient/HttpWire oxycore/Session oxydevicesession/CommonsIdentity oxyhostapp/App; do
  [ -f "$OUT/kt/bloom/oxyhostapp/$f.kt" ] || { echo "NO: $f.kt was not emitted"; exit 1; }
done
echo "yes"

echo "== OxyHostAccount (reported, not asserted: G11)"
"$BLOOMC" check "$ACCOUNT" 2>&1 | grep -E "^(error|bloomc)" | sort | uniq -c || true
