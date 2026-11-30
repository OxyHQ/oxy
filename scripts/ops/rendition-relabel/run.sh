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

# The remote writer never runs unwatched. Whatever ends this launcher (Ctrl+C,
# an error, the guard dying), the owned ECS task is stopped and the launcher waits
# until ECS reports it STOPPED.
task_id=""
stop_owned_task() {
  [[ -z "$task_id" ]] && return 0
  local why="${1:-launcher exit}" n
  for n in $(seq 1 60); do
    [[ "$(aws_ ecs describe-tasks --cluster oxy-cluster --tasks "$task_id" --query 'tasks[0].lastStatus' --output text 2>/dev/null)" == STOPPED ]] && { task_id=""; return 0; }
    aws_ ecs stop-task --cluster oxy-cluster --task "$task_id" --reason "relabel launcher: $why" >/dev/null 2>&1 \
      || echo "stop-task refused or failed (attempt $n)" >&2
    sleep 10
  done
  echo "TASK $task_id NOT STOPPED after 10 min: stop it by hand" >&2
  return 1
}
guard_pid=""
cleanup() {
  local rc=$?
  [[ -n "$guard_pid" ]] && kill "$guard_pid" 2>/dev/null || true
  stop_owned_task "launcher exit (rc $rc)" || rc=3
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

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
  task_id="${task##*/}"
  [[ -n "$task_id" && "$task_id" != None ]] || { echo "run-task returned no task" >&2; exit 1; }
  echo "attempt $attempt: task $task_id ($mode) from $td"
  python3 "$here/guard.py" "$task_id" &
  guard_pid=$!
  while [[ "$(aws_ ecs describe-tasks --cluster oxy-cluster --tasks "$task_id" --query 'tasks[0].lastStatus' --output text)" != STOPPED ]]; do
    if ! kill -0 "$guard_pid" 2>/dev/null; then
      wait "$guard_pid"; grc=$?
      guard_pid=""
      # 2: the guard tripped and saw the task STOPPED. Anything else while the
      # task still runs means it is unwatched: stop it now.
      if [[ $grc -ne 2 ]]; then
        echo "guard exited with $grc while the task runs; stopping the task" >&2
        stop_owned_task "guard exited ($grc)" || exit 3
        exit 1
      fi
    fi
    sleep 15
  done
  [[ -n "$guard_pid" ]] && { kill "$guard_pid" 2>/dev/null || true; wait "$guard_pid" 2>/dev/null || true; guard_pid=""; }
  aws_ ecs describe-tasks --cluster oxy-cluster --tasks "$task_id" --query 'tasks[0].[containers[0].exitCode,stoppedReason]' --output text
  out=$(aws_ logs get-log-events --log-group-name /oxy/ecs \
    --log-stream-name "oxy-asset-variant-worker/oxy-asset-variant-worker/$task_id" --limit 10000 \
    --query 'events[].message' --output text | tr '\t' '\n' | grep '^RELABEL ' || true)
  task_id=""
  tail -3 <<<"$out"
  grep -q '"done":true' <<<"$out" && { echo "relabel done"; exit 0; }
done
echo "gave up after 8 attempts" >&2
exit 1
