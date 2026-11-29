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
# Wait for a clear guard inside the window (every 5 min), never start on a trip.
until python3 "$here/guard.py" --once | tee /dev/stderr | grep -q ' ok$'; do
  if (( 10#$(date -u +%H) >= 5 && 10#$(date -u +%M) >= 30 )) && [[ "${ALLOW_PEAK:-}" != 1 ]]; then
    echo "guard still trips at $(date -u +%H:%M) UTC; not starting tonight" >&2
    exit 1
  fi
  sleep 300
done

svc=$(aws_ ecs describe-services --cluster oxy-cluster --services oxy-asset-variant-worker --output json)
td=$(jq -r '.services[0].taskDefinition' <<<"$svc")
net=$(jq -c '.services[0].networkConfiguration' <<<"$svc")
b64=$(base64 -w0 "$here/relabel.mjs")
overrides=$(jq -nc --arg b "$b64" --arg m "$mode" '{containerOverrides: [{name: "oxy-asset-variant-worker",
  environment: [{name: "MODE", value: $m}],
  command: ["sh", "-c", ("cd packages/api && echo " + $b + " | base64 -d > /tmp/relabel.mjs && bun /tmp/relabel.mjs")]}]}')
task=$(aws_ ecs run-task --cluster oxy-cluster --task-definition "$td" \
  --capacity-provider-strategy capacityProvider=oxy-ec2-spot,weight=1 \
  --network-configuration "$net" --overrides "$overrides" --started-by "rendition-relabel-$mode" \
  --query 'tasks[0].taskArn' --output text)
id="${task##*/}"
echo "task $id ($mode) from $td"
python3 "$here/guard.py" "$id" &
guard=$!
trap 'kill $guard 2>/dev/null || true' EXIT
while [[ "$(aws_ ecs describe-tasks --cluster oxy-cluster --tasks "$id" --query 'tasks[0].lastStatus' --output text)" != STOPPED ]]; do
  sleep 30
done
aws_ ecs describe-tasks --cluster oxy-cluster --tasks "$id" --query 'tasks[0].[containers[0].exitCode,stoppedReason]' --output text
aws_ logs get-log-events --log-group-name /oxy/ecs \
  --log-stream-name "oxy-asset-variant-worker/oxy-asset-variant-worker/$id" --limit 10000 \
  --query 'events[].message' --output text | tr '\t' '\n' | grep '^RELABEL ' | tail -5
