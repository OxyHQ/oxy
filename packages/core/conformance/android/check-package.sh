#!/usr/bin/env bash
# Core's Bloom package as an app imports it by path: `../../bloom.json` is checked as it stands, services'
# Bloom package (which imports it by path too) is checked, and the app in docs/auth/examples/oxy-host-app (the
# manifest an app writes) is checked and compiled by the Kotlin backend against it. It needs a Bloom that
# reads path dependencies (docs/auth/bloom-native-gaps.md, G3); an older one stops at B0801 on the first
# `import OxyCore`.
#
#   BLOOMC=<bloomc> BLOOM_NATIVE=<bloom-native> check-package.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
CORE=$(cd "$HERE/../.." && pwd)
SERVICES=$(cd "$CORE/../services" && pwd)
EXAMPLE=$(cd "$CORE/../../docs/auth/examples/oxy-host-app" && pwd)
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT

echo "== bloom check: OxyCore (packages/core)"
"$BLOOMC" check "$CORE" 2>&1 | tee "$OUT/core.txt" | grep -E "^(error|warning|bloomc)" || true
grep -q "(0 errors" "$OUT/core.txt" || { echo "NO: core's Bloom package does not check"; exit 1; }

echo "== bloom check: OxyServices (packages/services), which imports it by path"
"$BLOOMC" check "$SERVICES" 2>&1 | tee "$OUT/services.txt" | grep -E "^(error|warning|bloomc)" || true
grep -q "(0 errors" "$OUT/services.txt" || { echo "NO: services' Bloom package does not check"; exit 1; }

echo "== bloom check: an app that imports OxyCore by path"
"$BLOOMC" check "$EXAMPLE" 2>&1 | tee "$OUT/app.txt" | grep -E "^(error|warning|bloomc)" || true
grep -q "(0 errors" "$OUT/app.txt" || { echo "NO: the example app does not check"; exit 1; }

echo "== Kotlin backend: the same app"
"$BLOOM_NATIVE" emit --target kotlin-compose "$EXAMPLE" --out "$OUT/kt" 2>&1 | tail -1
for f in oxyhost/OxyNativeHost.android oxyhost/OxyAccount oxyclient/HttpWire oxycore/Session oxydevicesession/CommonsIdentity oxyhostapp/App; do
  [ -f "$OUT/kt/bloom/oxyhostapp/$f.kt" ] || { echo "NO: $f.kt was not emitted"; exit 1; }
done
echo "yes"
