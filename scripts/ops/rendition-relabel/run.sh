#!/usr/bin/env bash
# Run the file_rendition_requests relabel (relabel.mjs) as an ECS one-shot from the
# asset-variant worker's LIVE task definition, in the service's own subnets and
# security group, with guard.py watching from this machine and stopping the task
# on any trip. Off-peak only (02:00-06:00 UTC). Each batch commits on its own, so
# a stop leaves nothing half-done; re-running continues where it stopped.
#
#   scripts/ops/rendition-relabel/run.sh            # forward: fresh -> bulk
#   MODE=inverse scripts/ops/rendition-relabel/run.sh   # the exact rollback
#
# Needs the `oxy` AWS profile (ecs:RunTask/StopTask/DescribeTasks, logs, cloudwatch
# and the PlanetScale service-token SSM parameters). Prints no secret.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
mode="${MODE:-forward}"
aws_() { aws --profile oxy --region us-west-2 "$@"; }

hour=$(date -u +%H)
if (( 10#$hour < 2 || 10#$hour >= 6 )) && [[ "${ALLOW_PEAK:-}" != 1 ]]; then
  echo "refusing: $(date -u +%H:%M) UTC is outside 02:00-06:00 (set ALLOW_PEAK=1 to override)" >&2
  exit 1
fi
late() { (( 10#$(date -u +%H) >= 6 || (10#$(date -u +%H) == 5 && 10#$(date -u +%M) >= 30) )) && [[ "${ALLOW_PEAK:-}" != 1 ]]; }

svc=$(aws_ ecs describe-services --cluster oxy-cluster --services oxy-asset-variant-worker --output json)
td=$(jq -r '.services[0].taskDefinition' <<<"$svc")
net=$(jq -c '.services[0].networkConfiguration' <<<"$svc")
b64=$(base64 -w0 "$here/relabel.mjs")
overrides=$(jq -nc --arg b "$b64" --arg m "$mode" '{containerOverrides: [{name: "oxy-asset-variant-worker",
  environment: [{name: "MODE", value: $m}],
  command: ["sh", "-c", ("cd packages/api && echo " + $b + " | base64 -d > /tmp/relabel.mjs && bun /tmp/relabel.mjs")]}]}')

# A guard trip stops the task (each batch is already committed); the loop then
# waits for a clear guard and starts again, until the relabel reports done or
# the window closes at 05:30 UTC.
for attempt in 1 2 3 4 5 6 7 8; do
  until python3 "$here/guard.py" --once | tee /dev/stderr | grep -q ' ok$'; do
    late && { echo "guard still trips at $(date -u +%H:%M) UTC; stopping for tonight" >&2; exit 1; }
    sleep 300
  done
  late && { echo "window closed; stopping for tonight" >&2; exit 1; }
  task=$(aws_ ecs run-task --cluster oxy-cluster --task-definition "$td" \
    --capacity-provider-strategy capacityProvider=oxy-ec2-spot,weight=1 \
    --network-configuration "$net" --overrides "$overrides" --started-by "rendition-relabel-$mode" \
    --query 'tasks[0].taskArn' --output text)
  id="${task##*/}"
  echo "attempt $attempt: task $id ($mode) from $td"
  python3 "$here/guard.py" "$id" &
  guard=$!
  while [[ "$(aws_ ecs describe-tasks --cluster oxy-cluster --tasks "$id" --query 'tasks[0].lastStatus' --output text)" != STOPPED ]]; do
    sleep 30
  done
  kill "$guard" 2>/dev/null || true
  aws_ ecs describe-tasks --cluster oxy-cluster --tasks "$id" --query 'tasks[0].[containers[0].exitCode,stoppedReason]' --output text
  out=$(aws_ logs get-log-events --log-group-name /oxy/ecs \
    --log-stream-name "oxy-asset-variant-worker/oxy-asset-variant-worker/$id" --limit 10000 \
    --query 'events[].message' --output text | tr '\t' '\n' | grep '^RELABEL ' || true)
  tail -3 <<<"$out"
  grep -q '"done":true' <<<"$out" && { echo "relabel done"; exit 0; }
done
echo "gave up after 8 attempts" >&2
exit 1
