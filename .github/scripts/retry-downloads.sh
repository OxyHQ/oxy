#!/usr/bin/env bash
# Runs a command that resolves Gradle dependencies (`bloom build android --check-only`), and runs it again after a pause when it
# failed fetching one: three attempts in all, pausing 60 s and then 120 s. Any other failure (a Kotlin error, a missing artifact)
# fails at once.
#   bash .github/scripts/retry-downloads.sh "$BLOOM" build android --check-only
#
# Gradle retries a request once on a timeout, 408, 429 or 5xx, then disables that repository for the rest of the build: Maven
# Central answered the shared runners 429 for minutes and the SDK consumer guard failed on io.livekit:livekit-android (Mention),
# with nothing wrong in the change. Whatever an attempt downloaded stays in the Gradle cache, so the next one resumes. Bloom's
# .github/scripts/gradle-retrying-downloads.sh does the same around its own Gradle runs.
set -uo pipefail

attempts=${RETRY_ATTEMPTS:-3}
pause=${RETRY_PAUSE_SECONDS:-60}
# How Gradle reports a request that failed in transit or was refused.
download_failure="Could not (GET|HEAD) '|Received status code (403|408|429|5[0-9][0-9])|Could not resolve [^ ]+:[^ ]+:[^ ]+\.$|Could not resolve all (files|dependencies)"
log="$(mktemp)"
trap 'rm -f "$log"' EXIT

for attempt in $(seq 1 "$attempts"); do
  "$@" 2>&1 | tee "$log"
  status="${PIPESTATUS[0]}"
  [ "$status" -eq 0 ] && exit 0
  if ! grep -qE "$download_failure" "$log" || grep -qE "Could not find [^ ]+:[^ ]+:" "$log"; then
    exit "$status"
  fi
  if [ "$attempt" -lt "$attempts" ]; then
    echo "::warning::a dependency download failed (attempt $attempt of $attempts); trying again in $((pause * attempt)) s"
    sleep $((pause * attempt))
  fi
done
exit "$status"
