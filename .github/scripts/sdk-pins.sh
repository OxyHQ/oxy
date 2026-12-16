#!/usr/bin/env bash
# The commit of each repository the accounts app reads by path, other than oxy (packages/accounts/bloom/bloom.json: Bloom's
# BloomUI, Gemies' GemiesSDK), from the app's pins: `packages/accounts/bloom/pins/<Repo>.pin`, one commit each
# (docs/engineering/build-and-deploy.md#the-sdk-pins). The accounts deploy (deploy-cloudflare.yml) builds against these
# commits, never a branch head: another repository's change reaches accounts.oxy.so only through a pull request that moves its
# pin (bloom-pin-accounts.yml, bloom-pin.yml and dep-pin.yml), whose checks run first. Why: Mention built against Allo's `main`
# as it moved, and AlloSDK making a parameter required broke Mention's main.
#
#   sdk-pins.sh [<oxy checkout>]     prints `Repo=<sha>` per line (the GITHUB_OUTPUT form); fails on a missing or malformed pin
set -euo pipefail

app="${1:-.}"
for repo in Bloom Gemies; do
  file="$app/packages/accounts/bloom/pins/$repo.pin"
  [[ -f "$file" ]] || { echo "::error::$file is missing: the app pins every repository it reads by path" >&2; exit 1; }
  sha="$(tr -d '[:space:]' <"$file")"
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "::error::$file holds no commit (40 hex characters)" >&2; exit 1; }
  echo "$repo=$sha"
done
