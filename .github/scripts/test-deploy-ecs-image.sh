#!/usr/bin/env bash

set -euo pipefail

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
test_directory="$(mktemp -d)"
temporary_root="$(realpath "${TMPDIR:-/tmp}")"
test_directory="$(realpath "$test_directory")"

cleanup_test_directory() {
  if [[ "$test_directory" == "$temporary_root/"* &&
        -d "$test_directory" ]]; then
    rm -rf -- "$test_directory"
  else
    echo "Refusing to remove unexpected test directory: $test_directory" >&2
  fi
}
trap cleanup_test_directory EXIT

export DEPLOY_TEST_LOG=""
export DEPLOY_TEST_EXPECT_METRICS_ARN=false
# The SSM parameter path a case feeds to INTERNAL_METRICS_PARAMETER, and from
# which the mocked register-task-definition derives the ARN it demands. A case
# overrides it to cover a path shape the default does not.
export DEPLOY_TEST_METRICS_PARAMETER=/oxy/sampleapp/INTERNAL_METRICS_TOKEN
export DEPLOY_TEST_TASK_EXIT_CODE=0
export DEPLOY_TEST_TASK_FAILURE_NUMBER=""
export DEPLOY_TEST_EXPECT_TASK_SECRET_ARN=false
export DEPLOY_TEST_EXPECT_TASK_ENV=false
export DEPLOY_TEST_EXPECT_TASK_REMOVE=false
export DEPLOY_TEST_SERVICE_DESIRED_COUNT=1
export DEPLOY_TEST_ROLLOUT_SCENARIO=healthy
export DEPLOY_TEST_DEPLOYMENT_ID=ecs-deploy-test-2
export DEPLOY_TEST_ROLLBACK_DEPLOYMENT_ID=ecs-deploy-test-rollback
export DEPLOY_TEST_MISSING_PRIMARY_DEPLOYMENT=false
export DEPLOY_TEST_RUN_TASK_CAPACITY_FAILURES=0
FARGATE_VCPU_QUOTA_REASON="You've reached the limit on the number of vCPUs you can run concurrently"
export DEPLOY_TEST_RUN_TASK_FAILURE_REASON="$FARGATE_VCPU_QUOTA_REASON"
export DEPLOY_TEST_SCALE_IN_DESIRED_COUNT=""
export DEPLOY_TEST_RETRY_SERVICE_TASK_DEFINITION=""

aws() {
  local service_json='{
    "failures": [],
    "services": [{
      "status": "ACTIVE",
      "taskDefinition": "arn:aws:ecs:test:task-definition/deploy-test:1",
      "desiredCount": 1,
      "networkConfiguration": {
        "awsvpcConfiguration": {
          "subnets": ["subnet-test"],
          "securityGroups": ["sg-test"]
        }
      },
      "launchType": "FARGATE",
      "deployments": [
        {
          "id": "ecs-deploy-test-2",
          "taskDefinition": "arn:aws:ecs:test:task-definition/deploy-test:2",
          "status": "PRIMARY",
          "rolloutState": "COMPLETED",
          "runningCount": 1,
          "desiredCount": 1
        },
        {
          "id": "ecs-deploy-test-1",
          "taskDefinition": "arn:aws:ecs:test:task-definition/deploy-test:1",
          "status": "ACTIVE",
          "rolloutState": "COMPLETED",
          "runningCount": 1,
          "desiredCount": 1
        }
      ]
    }]
  }'
  service_json="$(jq \
    --argjson desired "$DEPLOY_TEST_SERVICE_DESIRED_COUNT" \
    '.services[0].desiredCount = $desired' \
    <<<"$service_json")"
  local service_task_file="${DEPLOY_TEST_LOG}.service-task"
  if [[ -f "$service_task_file" ]]; then
    service_json="$(jq \
      --arg task "$(<"$service_task_file")" \
      '.services[0].taskDefinition = $task' \
      <<<"$service_json")"
  fi
  if [[ -n "$DEPLOY_TEST_SCALE_IN_DESIRED_COUNT" &&
        -f "${DEPLOY_TEST_LOG}.run-task-count" ]]; then
    service_json="$(jq \
      --argjson desired "$DEPLOY_TEST_SCALE_IN_DESIRED_COUNT" \
      '.services[0].desiredCount = $desired | .services[0].runningCount = $desired' \
      <<<"$service_json")"
  fi
  if [[ -n "$DEPLOY_TEST_RETRY_SERVICE_TASK_DEFINITION" &&
        -f "${DEPLOY_TEST_LOG}.run-task-count" ]]; then
    service_json="$(jq \
      --arg task "$DEPLOY_TEST_RETRY_SERVICE_TASK_DEFINITION" \
      '.services[0].taskDefinition = $task' \
      <<<"$service_json")"
  fi

  case "$1 $2" in
    "ecs describe-services")
      local describe_count_file="${DEPLOY_TEST_LOG}.describe-count"
      local describe_count=0
      if [[ -f "$describe_count_file" ]]; then
        describe_count="$(<"$describe_count_file")"
      fi
      describe_count=$((describe_count + 1))
      printf '%s\n' "$describe_count" >"$describe_count_file"
      if [[ "$DEPLOY_TEST_ROLLOUT_SCENARIO" == "transient-zero-deployment" &&
            "$describe_count" == "2" ]]; then
        service_json="$(jq '
          .services[0].deployments |= map(
              if .id == "ecs-deploy-test-2"
              then
                .rolloutState = "IN_PROGRESS"
                | .desiredCount = 0
                | .runningCount = 0
              else .
              end
            )
        ' <<<"$service_json")"
      elif [[ "$DEPLOY_TEST_ROLLOUT_SCENARIO" == "circuit-breaker-rollback" &&
              "$describe_count" == "2" ]]; then
        service_json="$(jq '
          .services[0].deployments |= map(
              select(.id != "ecs-deploy-test-2")
            )
          | .services[0].deployments[0].status = "PRIMARY"
        ' <<<"$service_json")"
      elif [[ "$DEPLOY_TEST_ROLLOUT_SCENARIO" == "zero-service-during-deploy" &&
              "$describe_count" == "2" ]]; then
        service_json="$(jq '
          .services[0].desiredCount = 0
          | .services[0].deployments |= map(
              if .id == "ecs-deploy-test-2"
              then .desiredCount = 0 | .runningCount = 0
              else .
              end
            )
        ' <<<"$service_json")"
      elif [[ "$DEPLOY_TEST_ROLLOUT_SCENARIO" == "completed-zero-deployment" &&
              "$describe_count" == "2" ]]; then
        service_json="$(jq '
          .services[0].deployments |= map(
              if .id == "ecs-deploy-test-2"
              then .desiredCount = 0 | .runningCount = 0
              else .
              end
            )
        ' <<<"$service_json")"
      fi
      printf '%s\n' "$service_json"
      ;;
    "ecs describe-task-definition")
      printf '%s\n' '{
        "family": "deploy-test",
        "networkMode": "awsvpc",
        "requiresCompatibilities": ["FARGATE"],
        "cpu": "256",
        "memory": "512",
        "containerDefinitions": [{
          "name": "deploy-test",
          "image": "example.invalid/deploy-test:old",
          "essential": true,
          "environment": [
            {"name": "KEEP_EXISTING", "value": "preserved"},
            {"name": "REPLACE_EXISTING", "value": "old"},
            {"name": "REMOVE_ENV", "value": "obsolete"}
          ],
          "secrets": [
            {
              "name": "EXISTING_SECRET",
              "valueFrom": "arn:aws:ssm:test:123456789012:parameter/oxy/deploy-test/EXISTING_SECRET"
            },
            {
              "name": "REMOVE_SECRET",
              "valueFrom": "arn:aws:ssm:test:123456789012:parameter/oxy/deploy-test/REMOVE_SECRET"
            }
          ],
          "logConfiguration": {
            "logDriver": "awslogs",
            "options": {
              "awslogs-group": "/ecs/deploy-test",
              "awslogs-stream-prefix": "ecs"
            }
          }
        }]
      }'
      ;;
    "ecs register-task-definition")
      if [[ "$DEPLOY_TEST_EXPECT_METRICS_ARN" == "true" ]]; then
        local previous_argument=""
        local input_json=""
        local argument
        for argument in "$@"; do
          if [[ "$previous_argument" == "--cli-input-json" ]]; then
            input_json="${argument#file://}"
            break
          fi
          previous_argument="$argument"
        done
        # The verdict is written to the log rather than left to `set -e`. A
        # command that fails in the MIDDLE of this function does not abort the
        # run -- measured, and it holds whether the function is exported or
        # local -- because the caller consumes it as `v="$(aws ...)"` and only
        # the function's LAST command reaches that assignment's exit status. An
        # assertion whose only effect is its own exit status therefore cannot
        # fail, which is what this one did: pointing it at an ARN no case uses
        # left the suite green. Logging a distinct token instead puts the
        # mismatch in the expected.log diff, where it names itself.
        if jq -e \
          --arg expected \
          "arn:aws:ssm:test:123456789012:parameter${DEPLOY_TEST_METRICS_PARAMETER}" \
          '
          .containerDefinitions[]
          | select(.name == "deploy-test")
          | .secrets[]
          | select(
              .name == "INTERNAL_METRICS_TOKEN" and
              .valueFrom == $expected
            )
        ' "$input_json" >/dev/null; then
          printf 'metrics:arn\n' >>"$DEPLOY_TEST_LOG"
        else
          printf 'metrics:arn:MISMATCH\n' >>"$DEPLOY_TEST_LOG"
        fi
      fi
      if [[ "$DEPLOY_TEST_EXPECT_TASK_SECRET_ARN" == "true" ]]; then
        local previous_argument=""
        local input_json=""
        local argument
        for argument in "$@"; do
          if [[ "$previous_argument" == "--cli-input-json" ]]; then
            input_json="${argument#file://}"
            break
          fi
          previous_argument="$argument"
        done
        # Same reason as the metrics assertion above: log the verdict, do not
        # rely on this function's exit status.
        if jq -e '
          .containerDefinitions[]
          | select(.name == "deploy-test")
          | .secrets[]
          | select(
              .name == "EXTRA_TASK_SECRET" and
              .valueFrom == "arn:aws:ssm:test:123456789012:parameter/oxy/sample-app/EXTRA_TASK_SECRET"
            )
        ' "$input_json" >/dev/null; then
          printf 'task-secret:arn\n' >>"$DEPLOY_TEST_LOG"
        else
          printf 'task-secret:arn:MISMATCH\n' >>"$DEPLOY_TEST_LOG"
        fi
      fi
      if [[ "$DEPLOY_TEST_EXPECT_TASK_ENV" == "true" ]]; then
        local previous_argument=""
        local input_json=""
        local argument
        for argument in "$@"; do
          if [[ "$previous_argument" == "--cli-input-json" ]]; then
            input_json="${argument#file://}"
            break
          fi
          previous_argument="$argument"
        done
        if jq -e '
          .containerDefinitions[]
          | select(.name == "deploy-test")
          | (.environment | map({key: .name, value: .value}) | from_entries) as $environment
          | $environment.KEEP_EXISTING == "preserved" and
            $environment.REPLACE_EXISTING == "new" and
            $environment.NEW_PLAIN_SETTING == "do-not-log-sensitive-value"
        ' "$input_json" >/dev/null; then
          printf 'task-env:valid\n' >>"$DEPLOY_TEST_LOG"
        else
          printf 'task-env:MISMATCH\n' >>"$DEPLOY_TEST_LOG"
        fi
      fi
      if [[ "$DEPLOY_TEST_EXPECT_TASK_REMOVE" == "true" ]]; then
        local previous_argument=""
        local input_json=""
        local argument
        for argument in "$@"; do
          if [[ "$previous_argument" == "--cli-input-json" ]]; then
            input_json="${argument#file://}"
            break
          fi
          previous_argument="$argument"
        done
        if jq -e '
          .containerDefinitions[]
          | select(.name == "deploy-test")
          | ([.environment[].name] | index("REMOVE_ENV") == null) and
            ([.secrets[].name] | index("REMOVE_SECRET") == null) and
            ([.environment[].name] | index("KEEP_EXISTING") != null) and
            ([.secrets[].name] | index("EXISTING_SECRET") != null)
        ' "$input_json" >/dev/null; then
          printf 'task-remove:valid\n' >>"$DEPLOY_TEST_LOG"
        else
          printf 'task-remove:MISMATCH\n' >>"$DEPLOY_TEST_LOG"
        fi
      fi
      printf '%s\n' "arn:aws:ecs:test:task-definition/deploy-test:2"
      ;;
    "ecs update-service")
      local previous_argument=""
      local task_definition=""
      local desired_count=""
      local deployment_configuration=""
      local output_json=""
      local argument
      for argument in "$@"; do
        if [[ "$previous_argument" == "--task-definition" ]]; then
          task_definition="$argument"
        elif [[ "$previous_argument" == "--desired-count" ]]; then
          desired_count="$argument"
        elif [[ "$previous_argument" == "--deployment-configuration" ]]; then
          deployment_configuration="$argument"
        fi
        previous_argument="$argument"
      done
      local surge_percent="missing"
      if [[ -n "$deployment_configuration" ]]; then
        surge_percent="$(jq -r '.maximumPercent // "missing"' <<<"$deployment_configuration")"
      fi
      if [[ -z "$desired_count" ]]; then
        echo "Mocked update-service requires an explicit --desired-count." >&2
        return 1
      fi
      if [[ "$task_definition" == "arn:aws:ecs:test:task-definition/deploy-test:1" ]]; then
        output_json="$(jq -n \
          --arg id "$DEPLOY_TEST_ROLLBACK_DEPLOYMENT_ID" \
          --arg task "$task_definition" \
          '{
            service: {
              deployments: [{
                id: $id,
                taskDefinition: $task,
                status: "PRIMARY",
                rolloutState: "COMPLETED",
                runningCount: 1,
                desiredCount: 1
              }]
            }
          }')"
      else
        if [[ "$DEPLOY_TEST_MISSING_PRIMARY_DEPLOYMENT" == "true" ]]; then
          output_json="$(jq -n \
            --arg id "$DEPLOY_TEST_DEPLOYMENT_ID" \
            --arg task "$task_definition" \
            '{
              service: {
                deployments: [{
                  id: $id,
                  taskDefinition: $task,
                  status: "ACTIVE",
                  rolloutState: "IN_PROGRESS",
                  runningCount: 0,
                  desiredCount: 1
                }]
              }
            }')"
        else
        output_json="$(jq -n \
          --arg id "$DEPLOY_TEST_DEPLOYMENT_ID" \
          --arg task "$task_definition" \
          '{
            service: {
              deployments: [{
                id: $id,
                taskDefinition: $task,
                status: "PRIMARY",
                rolloutState: "COMPLETED",
                runningCount: 1,
                desiredCount: 1
              }]
            }
          }')"
        fi
      fi
      printf 'service:%s:desired=%s:surge=%s\n' \
        "$task_definition" \
        "$desired_count" \
        "$surge_percent" \
        >>"$DEPLOY_TEST_LOG"
      printf '%s\n' "$task_definition" >"$service_task_file"
      if [[ "$*" == *"--output json"* ]]; then
        printf '%s\n' "$output_json"
      else
        printf '{}\n'
      fi
      ;;
    "ecs run-task")
      local previous_argument=""
      local overrides=""
      local argument
      for argument in "$@"; do
        if [[ "$previous_argument" == "--overrides" ]]; then
          overrides="$argument"
          break
        fi
        previous_argument="$argument"
      done
      local run_task_count_file="${DEPLOY_TEST_LOG}.run-task-count"
      local run_task_count=0
      if [[ -f "$run_task_count_file" ]]; then
        run_task_count="$(<"$run_task_count_file")"
      fi
      run_task_count=$((run_task_count + 1))
      printf '%s\n' "$run_task_count" >"$run_task_count_file"
      if (( run_task_count <= DEPLOY_TEST_RUN_TASK_CAPACITY_FAILURES )); then
        printf 'run-task-refused:%s\n' "$DEPLOY_TEST_RUN_TASK_FAILURE_REASON" >>"$DEPLOY_TEST_LOG"
        jq -n --arg reason "$DEPLOY_TEST_RUN_TASK_FAILURE_REASON" \
          '{failures: [{reason: $reason}], tasks: []}'
        return 0
      fi
      if jq -e '.containerOverrides[0].command | index("packages/api/dist/db/migrate.js") != null' \
        <<<"$overrides" >/dev/null; then
        jq -r '.containerOverrides[0].command | "migration:" + join(" ")' \
          <<<"$overrides" >>"$DEPLOY_TEST_LOG"
      elif jq -e '.containerOverrides[0].command | index("packages/api/scripts/verify-inference-routing-readiness.ts") != null' \
        <<<"$overrides" >/dev/null; then
        printf 'readiness\n' >>"$DEPLOY_TEST_LOG"
      elif jq -e '.containerOverrides[0].command == ["reconcile"]' \
        <<<"$overrides" >/dev/null; then
        printf 'reconcile\n' >>"$DEPLOY_TEST_LOG"
      else
        jq -r '.containerOverrides[0].command | join(" ")' <<<"$overrides" \
          >>"$DEPLOY_TEST_LOG"
      fi
      printf '%s\n' '{
        "failures": [],
        "tasks": [{"taskArn": "arn:aws:ecs:test:task/deploy-test-reconcile"}]
      }'
      ;;
    "ecs describe-tasks")
      # A stand-in for Fargate's provisioning time, so a case can tell tasks
      # that ran side by side from tasks that ran one after another.
      if [[ -n "${DEPLOY_TEST_DESCRIBE_TASKS_SLEEP:-}" ]]; then
        sleep "$DEPLOY_TEST_DESCRIBE_TASKS_SLEEP"
      fi
      local reported_exit_code=0
      local described_run_task_count=0
      if [[ -f "${DEPLOY_TEST_LOG}.run-task-count" ]]; then
        described_run_task_count="$(<"${DEPLOY_TEST_LOG}.run-task-count")"
      fi
      if [[ -z "$DEPLOY_TEST_TASK_FAILURE_NUMBER" ||
            "$described_run_task_count" == "$DEPLOY_TEST_TASK_FAILURE_NUMBER" ]]; then
        reported_exit_code="$DEPLOY_TEST_TASK_EXIT_CODE"
      fi
      # DEPLOY_TEST_TASK_LAST_STATUS holds the TASK at a status short of
      # STOPPED (Fargate still deprovisioning it) while its container has
      # already stopped; DEPLOY_TEST_CONTAINER_EXIT_CODE_MISSING drops the
      # container's exit code, as for a container that never ran its command.
      jq -n \
        --arg taskStatus "${DEPLOY_TEST_TASK_LAST_STATUS:-STOPPED}" \
        --argjson exitCode "$reported_exit_code" \
        --arg missingExit "${DEPLOY_TEST_CONTAINER_EXIT_CODE_MISSING:-false}" '
        {
          failures: [],
          tasks: [{
            lastStatus: $taskStatus,
            stoppedReason: "Essential container exited",
            containers: [
              {name: "deploy-test", lastStatus: "STOPPED"}
              + (if $missingExit == "true" then {} else {exitCode: $exitCode} end)
            ]
          }]
        }'
      ;;
    "logs get-log-events")
      printf 'tasklogs\n' >>"$DEPLOY_TEST_LOG"
      printf '%s\n' '{
        "events": [{
          "message": "[migration] fixture failure"
        }]
      }'
      ;;
    *)
      printf 'Unexpected mocked AWS call: %s\n' "$*" >&2
      return 1
      ;;
  esac
}
export -f aws

run_release() {
  local case_name="$1"
  local expect_success="$2"
  local run_migrations="${3:-false}"
  local inject_internal_metrics="${4:-false}"
  local task_exit_code="${5:-0}"
  local inject_task_secret="${6:-false}"
  local service_desired_count="${7:-1}"
  local rollout_scenario="${8:-healthy}"
  local smoke_exit_code="${9:-0}"
  local pre_deploy_command="${10:-}"
  local task_environment_overrides="${11:-}"
  local task_remove_names="${12:-}"
  local post_deploy_tasks_json="${13:-}"
  local run_task_capacity_failures="${14:-0}"
  local scale_in_desired_count="${15:-}"
  local run_task_failure_reason="${16:-$FARGATE_VCPU_QUOTA_REASON}"
  local one_shot_start_max_wait_secs="${17:-3}"
  local retry_service_task_definition="${18:-}"
  local task_failure_number="${19:-}"
  local case_directory="$test_directory/$case_name"
  local output_file="$case_directory/output.log"
  local smoke_script="$case_directory/smoke.sh"

  mkdir -p "$case_directory"
  DEPLOY_TEST_LOG="$case_directory/aws.log"
  DEPLOY_TEST_EXPECT_METRICS_ARN="$inject_internal_metrics"
  DEPLOY_TEST_TASK_EXIT_CODE="$task_exit_code"
  DEPLOY_TEST_TASK_FAILURE_NUMBER="$task_failure_number"
  DEPLOY_TEST_EXPECT_TASK_SECRET_ARN="$inject_task_secret"
  DEPLOY_TEST_EXPECT_TASK_ENV=false
  if [[ -n "$task_environment_overrides" ]]; then
    DEPLOY_TEST_EXPECT_TASK_ENV=true
  fi
  DEPLOY_TEST_EXPECT_TASK_REMOVE=false
  if [[ -n "$task_remove_names" ]]; then
    DEPLOY_TEST_EXPECT_TASK_REMOVE=true
  fi
  DEPLOY_TEST_SERVICE_DESIRED_COUNT="$service_desired_count"
  DEPLOY_TEST_ROLLOUT_SCENARIO="$rollout_scenario"
  DEPLOY_TEST_RUN_TASK_CAPACITY_FAILURES="$run_task_capacity_failures"
  DEPLOY_TEST_RUN_TASK_FAILURE_REASON="$run_task_failure_reason"
  DEPLOY_TEST_SCALE_IN_DESIRED_COUNT="$scale_in_desired_count"
  DEPLOY_TEST_RETRY_SERVICE_TASK_DEFINITION="$retry_service_task_definition"
  export DEPLOY_TEST_LOG DEPLOY_TEST_EXPECT_METRICS_ARN
  export DEPLOY_TEST_TASK_EXIT_CODE
  export DEPLOY_TEST_TASK_FAILURE_NUMBER
  export DEPLOY_TEST_EXPECT_TASK_SECRET_ARN
  export DEPLOY_TEST_EXPECT_TASK_ENV
  export DEPLOY_TEST_EXPECT_TASK_REMOVE
  export DEPLOY_TEST_SERVICE_DESIRED_COUNT
  export DEPLOY_TEST_ROLLOUT_SCENARIO
  export DEPLOY_TEST_RUN_TASK_CAPACITY_FAILURES
  export DEPLOY_TEST_RUN_TASK_FAILURE_REASON
  export DEPLOY_TEST_SCALE_IN_DESIRED_COUNT
  export DEPLOY_TEST_RETRY_SERVICE_TASK_DEFINITION
  export DEPLOY_TEST_DEPLOYMENT_ID
  export DEPLOY_TEST_ROLLBACK_DEPLOYMENT_ID

  # The generated smoke fixture expands DEPLOY_TEST_LOG when it runs; its exit
  # code is the entire interface deploy-ecs-image.sh reads, so each case picks
  # one. 75 is the "failed, but a rollback cannot repair it" code.
  # shellcheck disable=SC2016
  printf '%s\n' \
    '#!/usr/bin/env bash' \
    'printf "smoke\n" >>"$DEPLOY_TEST_LOG"' \
    "exit $smoke_exit_code" \
    >"$smoke_script"

  local -a release_environment=(
    AWS_REGION=test
    AWS_ACCOUNT_ID=123456789012
    CLUSTER=deploy-test
    APP=deploy-test
    CONTAINER_NAME=deploy-test
    IMAGE_URI="example.invalid/deploy-test@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    POLL_INTERVAL=1
    ONE_SHOT_START_MAX_WAIT_SECS="$one_shot_start_max_wait_secs"
    RUN_MIGRATIONS="$run_migrations"
    POST_DEPLOY_SMOKE_SCRIPT="$smoke_script"
    PRE_DEPLOY_TASK_COMMAND_JSON="$pre_deploy_command"
    TASK_ENV_OVERRIDES_JSON="$task_environment_overrides"
    TASK_REMOVE_NAMES_JSON="$task_remove_names"
  )
  # Cases pin a 5s budget so a hung rollout fails the suite quickly. The one
  # case that leaves it EMPTY is asserting the script's own floor, which must
  # scale with the task count and must never override an explicit budget.
  # `-` and not `:-`: a case sets this to the EMPTY string to mean "pass no
  # budget at all", and `:-` would substitute the default over exactly that.
  if [[ -n "${DEPLOY_TEST_MAX_WAIT_SECS-5}" ]]; then
    release_environment+=(MAX_WAIT_SECS="${DEPLOY_TEST_MAX_WAIT_SECS-5}")
  fi
  # Opt-in knobs, passed only when a case sets them so every other case keeps
  # exercising the defaults other repositories' copies of this script rely on.
  if [[ -n "${DEPLOY_TEST_ROLLOUT_MAX_PERCENT:-}" ]]; then
    release_environment+=(ROLLOUT_MAX_PERCENT="$DEPLOY_TEST_ROLLOUT_MAX_PERCENT")
  fi
  if [[ -n "${DEPLOY_TEST_PRE_ROLLOUT_EXIT:-}" ]]; then
    local pre_rollout_script="$case_directory/pre-rollout.sh"
    # shellcheck disable=SC2016
    printf '%s\n' \
      '#!/usr/bin/env bash' \
      'printf "pre-rollout:%s\n" "$IMAGE_URI" >>"$DEPLOY_TEST_LOG"' \
      "exit $DEPLOY_TEST_PRE_ROLLOUT_EXIT" \
      >"$pre_rollout_script"
    release_environment+=(PRE_ROLLOUT_SCRIPT="$pre_rollout_script")
  fi
  if [[ -n "${DEPLOY_TEST_POST_DEPLOY_TASKS_CONCURRENT:-}" ]]; then
    release_environment+=(POST_DEPLOY_TASKS_CONCURRENT="$DEPLOY_TEST_POST_DEPLOY_TASKS_CONCURRENT")
  fi
  if [[ -n "$post_deploy_tasks_json" ]]; then
    release_environment+=(POST_DEPLOY_TASKS_JSON="$post_deploy_tasks_json")
  else
    release_environment+=(POST_DEPLOY_TASK_COMMAND_JSON='["reconcile"]')
  fi
  if [[ "$inject_internal_metrics" == "true" ]]; then
    release_environment+=(
      INTERNAL_METRICS_PARAMETER="$DEPLOY_TEST_METRICS_PARAMETER"
    )
  fi
  if [[ "$inject_task_secret" == "true" ]]; then
    release_environment+=(
      TASK_SECRET_OVERRIDES_JSON='{"EXTRA_TASK_SECRET":"arn:aws:ssm:test:123456789012:parameter/oxy/sample-app/EXTRA_TASK_SECRET"}'
    )
  fi

  if env "${release_environment[@]}" \
    bash "$repository_root/.github/scripts/deploy-ecs-image.sh" \
    >"$output_file" 2>&1; then
    if [[ "$expect_success" != "true" ]]; then
      echo "Expected $case_name to fail." >&2
      return 1
    fi
  elif [[ "$expect_success" == "true" ]]; then
    echo "Expected $case_name to succeed." >&2
    sed -n '1,240p' "$output_file" >&2
    return 1
  fi
}

run_release success true false true
printf '%s\n' \
  metrics:arn \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=1:surge=200' \
  smoke \
  reconcile \
  >"$test_directory/success/expected.log"
diff -u \
  "$test_directory/success/expected.log" \
  "$test_directory/success/aws.log"

# The rollout surge is ONE task, whatever the service's size — the reason
# oxy-api could not deploy at all on 2026-09-08 was a hardcoded 200, which asks
# the account for as much Fargate vCPU again as the service already holds. Six
# tasks is the shape that failed in production, so it is the shape asserted
# here; `desired=1` above already covers the degenerate case where one extra
# task IS a doubling.
run_release six-task-surge true false false 0 false 6
printf '%s\n' \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=6:surge=117' \
  smoke \
  reconcile \
  >"$test_directory/six-task-surge/expected.log"
diff -u \
  "$test_directory/six-task-surge/expected.log" \
  "$test_directory/six-task-surge/aws.log"
# `floor(6 × 117%) = 7`: one more than desired, and never two.
if ! grep -q 'Rollout surge: 117% of 6 task(s) (one extra)' \
  "$test_directory/six-task-surge/output.log"; then
  echo "Expected the six-task rollout to announce its surge." >&2
  exit 1
fi
# An explicit budget is the caller's, and the floor must not override it.
if ! grep -q 'wait budget 5s' "$test_directory/six-task-surge/output.log"; then
  echo "Expected an explicit MAX_WAIT_SECS to survive the serial-rollout floor." >&2
  exit 1
fi

# With no explicit budget, a serial rollout gets one that scales with the task
# count: 300s per replacement plus 300s of settling. The inherited 1200s default
# was sized for a rollout that replaced every task at once and would report a
# false failure on a six-task service.
DEPLOY_TEST_MAX_WAIT_SECS="" run_release six-task-wait-floor true false false 0 false 6
if ! grep -q 'wait budget 2100s' "$test_directory/six-task-wait-floor/output.log"; then
  echo "Expected the six-task rollout to raise its wait budget to 2100s." >&2
  sed -n '1,20p' "$test_directory/six-task-wait-floor/output.log" >&2
  exit 1
fi
# And a one-task service keeps the old default: its rollout is one round.
DEPLOY_TEST_MAX_WAIT_SECS="" run_release one-task-wait-floor true false false 0 false 1
if ! grep -q 'wait budget 1200s' "$test_directory/one-task-wait-floor/output.log"; then
  echo "Expected a single-task rollout to keep the 1200s default." >&2
  exit 1
fi

run_release \
  ordered-post-deploy-tasks \
  true false false 0 false 1 healthy 0 '' '' '' \
  '[{"label":"Post-deploy migration","command":["post-migrate"]},{"label":"Inbox catalog registration","command":["register-catalog"]}]'
printf '%s\n' \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=1:surge=200' \
  smoke \
  post-migrate \
  register-catalog \
  >"$test_directory/ordered-post-deploy-tasks/expected.log"
diff -u \
  "$test_directory/ordered-post-deploy-tasks/expected.log" \
  "$test_directory/ordered-post-deploy-tasks/aws.log"

# ── Concurrent post-deploy tasks (POST_DEPLOY_TASKS_CONCURRENT=true) ────────
# Both tasks run, and they run side by side: each mocked describe-tasks call
# sleeps 1s and a task makes two, so two serial tasks take at least 4s and two
# concurrent ones about 2s. The same two tasks run serially as the control, so
# the comparison needs no absolute bound that a slow runner could break.
concurrent_tasks='[{"label":"Post-deploy migration","command":["post-migrate"]},{"label":"Inbox catalog registration","command":["register-catalog"]}]'
export DEPLOY_TEST_DESCRIBE_TASKS_SLEEP=1
concurrent_started=$SECONDS
DEPLOY_TEST_POST_DEPLOY_TASKS_CONCURRENT=true run_release \
  concurrent-post-deploy-tasks \
  true false false 0 false 1 healthy 0 '' '' '' "$concurrent_tasks"
concurrent_elapsed=$(( SECONDS - concurrent_started ))
serial_started=$SECONDS
run_release \
  serial-post-deploy-tasks-control \
  true false false 0 false 1 healthy 0 '' '' '' "$concurrent_tasks"
serial_elapsed=$(( SECONDS - serial_started ))
unset DEPLOY_TEST_DESCRIBE_TASKS_SLEEP
if (( concurrent_elapsed >= serial_elapsed )); then
  echo "Concurrent post-deploy tasks took ${concurrent_elapsed}s, no faster than serial (${serial_elapsed}s)." >&2
  exit 1
fi
# Order between the two tasks is not defined, so compare sorted.
printf '%s\n' \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=1:surge=200' \
  smoke \
  post-migrate \
  register-catalog \
  | sort >"$test_directory/concurrent-post-deploy-tasks/expected.log"
sort "$test_directory/concurrent-post-deploy-tasks/aws.log" \
  | diff -u "$test_directory/concurrent-post-deploy-tasks/expected.log" -
# The smoke check and the rollout still come first: only the tasks overlap.
if [[ "$(sed -n 2p "$test_directory/concurrent-post-deploy-tasks/aws.log")" != smoke ]]; then
  echo "Concurrent post-deploy tasks started before the smoke check." >&2
  exit 1
fi

# A failed concurrent task still rolls the service back — once, and only after
# every task has finished.
DEPLOY_TEST_POST_DEPLOY_TASKS_CONCURRENT=true run_release \
  concurrent-post-deploy-task-failure \
  false false false 1 false 1 healthy 0 '' '' '' "$concurrent_tasks" 0 '' '' 3 '' 2
if [[ "$(grep -c '^service:arn:aws:ecs:test:task-definition/deploy-test:1:' \
  "$test_directory/concurrent-post-deploy-task-failure/aws.log")" != "1" ]]; then
  echo "A failed concurrent post-deploy task did not roll back exactly once." >&2
  cat "$test_directory/concurrent-post-deploy-task-failure/aws.log" >&2
  exit 1
fi
if [[ "$(tail -n 1 "$test_directory/concurrent-post-deploy-task-failure/aws.log")" != \
      'service:arn:aws:ecs:test:task-definition/deploy-test:1:desired=1:surge=200' ]]; then
  echo "The rollback did not wait for every concurrent post-deploy task." >&2
  exit 1
fi

DEPLOY_TEST_POST_DEPLOY_TASKS_CONCURRENT=maybe run_release \
  invalid-concurrent-flag false false false 0 false 1
grep -F "POST_DEPLOY_TASKS_CONCURRENT must be either 'true' or 'false'" \
  "$test_directory/invalid-concurrent-flag/output.log" >/dev/null
if [[ -s "$test_directory/invalid-concurrent-flag/aws.log" ]]; then
  echo "An invalid POST_DEPLOY_TASKS_CONCURRENT reached AWS." >&2
  exit 1
fi

# ── Full-surge rollout (ROLLOUT_MAX_PERCENT) ────────────────────────────────
# 200% of two tasks starts both replacements in one wave, and the rollback
# after a failed post-deploy task uses the same surge.
DEPLOY_TEST_ROLLOUT_MAX_PERCENT=200 run_release \
  full-surge-rollback false false false 1 false 2
printf '%s\n' \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=2:surge=200' \
  smoke \
  reconcile \
  tasklogs \
  'service:arn:aws:ecs:test:task-definition/deploy-test:1:desired=2:surge=200' \
  >"$test_directory/full-surge-rollback/expected.log"
diff -u \
  "$test_directory/full-surge-rollback/expected.log" \
  "$test_directory/full-surge-rollback/aws.log"
grep -F 'Rollout surge: 200% of 2 task(s) (2 extra)' \
  "$test_directory/full-surge-rollback/output.log" >/dev/null
# A full surge replaces six tasks in one round, so the budget floor is one
# round (600s) and the 1200s default stands.
DEPLOY_TEST_ROLLOUT_MAX_PERCENT=200 DEPLOY_TEST_MAX_WAIT_SECS="" run_release \
  full-surge-wait-floor true false false 0 false 6
grep -F 'Rollout surge: 200% of 6 task(s) (6 extra), wait budget 1200s' \
  "$test_directory/full-surge-wait-floor/output.log" >/dev/null
# It only ever RAISES the one-extra floor: 101% of one task would leave no
# spare slot, so a single-task service keeps 200.
DEPLOY_TEST_ROLLOUT_MAX_PERCENT=101 run_release \
  surge-never-below-floor true false false 0 false 1
grep -F 'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=1:surge=200' \
  "$test_directory/surge-never-below-floor/aws.log" >/dev/null
DEPLOY_TEST_ROLLOUT_MAX_PERCENT=250 run_release \
  invalid-rollout-max-percent false false false 0 false 2
grep -F 'ROLLOUT_MAX_PERCENT must be an integer above 100 and at most 200' \
  "$test_directory/invalid-rollout-max-percent/output.log" >/dev/null
if [[ -s "$test_directory/invalid-rollout-max-percent/aws.log" ]]; then
  echo "An invalid ROLLOUT_MAX_PERCENT reached AWS." >&2
  exit 1
fi

# ── Pre-rollout script (PRE_ROLLOUT_SCRIPT) ─────────────────────────────────
# It runs after the pre-deploy migration, with the release's IMAGE_URI, and
# before update-service.
DEPLOY_TEST_PRE_ROLLOUT_EXIT=0 run_release pre-rollout-script true true
printf '%s\n' \
  'migration:bun packages/api/dist/db/migrate.js --phase=pre' \
  'pre-rollout:example.invalid/deploy-test@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=1:surge=200' \
  smoke \
  reconcile \
  >"$test_directory/pre-rollout-script/expected.log"
diff -u \
  "$test_directory/pre-rollout-script/expected.log" \
  "$test_directory/pre-rollout-script/aws.log"
# A failing pre-rollout script leaves the service untouched.
DEPLOY_TEST_PRE_ROLLOUT_EXIT=1 run_release pre-rollout-script-failure false true
if grep -q '^service:' "$test_directory/pre-rollout-script-failure/aws.log"; then
  echo "A failed pre-rollout script reached update-service." >&2
  exit 1
fi
grep -F 'Pre-rollout script failed; deploy-test was not updated.' \
  "$test_directory/pre-rollout-script-failure/output.log" >/dev/null

run_release post-task-capacity-retry true false false 0 false 2 healthy 0 '' '' '' '' 2 1
printf '%s\n' \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=2:surge=150' \
  smoke \
  "run-task-refused:You've reached the limit on the number of vCPUs you can run concurrently" \
  "run-task-refused:You've reached the limit on the number of vCPUs you can run concurrently" \
  reconcile \
  >"$test_directory/post-task-capacity-retry/expected.log"
diff -u \
  "$test_directory/post-task-capacity-retry/expected.log" \
  "$test_directory/post-task-capacity-retry/aws.log"
grep -F 'waiting 1s before the next bounded retry' \
  "$test_directory/post-task-capacity-retry/output.log" >/dev/null
grep -F 'after confirming deploy-test is ACTIVE at the deployed task definition with desired=1' \
  "$test_directory/post-task-capacity-retry/output.log" >/dev/null

run_release post-task-resource-cpu-retry true false false 0 false 2 healthy 0 '' '' '' '' 1 1 RESOURCE:CPU
grep -F 'waiting 1s before the next bounded retry' \
  "$test_directory/post-task-resource-cpu-retry/output.log" >/dev/null

run_release post-task-capacity-then-failure false false false 1 false 2 healthy 0 '' '' '' '' 1 1
printf '%s\n' \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=2:surge=150' \
  smoke \
  "run-task-refused:You've reached the limit on the number of vCPUs you can run concurrently" \
  reconcile \
  tasklogs \
  'service:arn:aws:ecs:test:task-definition/deploy-test:1:desired=1:surge=200' \
  >"$test_directory/post-task-capacity-then-failure/expected.log"
diff -u \
  "$test_directory/post-task-capacity-then-failure/expected.log" \
  "$test_directory/post-task-capacity-then-failure/aws.log"
grep -F 'preserving current desiredCount=1' \
  "$test_directory/post-task-capacity-then-failure/output.log" >/dev/null

run_release post-task-non-capacity-refusal false false false 0 false 1 healthy 0 '' '' '' '' 1 '' AccessDeniedException
if [[ "$(<"$test_directory/post-task-non-capacity-refusal/aws.log.run-task-count")" != "1" ]]; then
  echo "A non-capacity RunTask refusal was retried." >&2
  exit 1
fi
if grep -F 'before the next bounded retry' \
  "$test_directory/post-task-non-capacity-refusal/output.log" >/dev/null; then
  echo "A non-capacity RunTask refusal entered the capacity retry path." >&2
  exit 1
fi

run_release post-task-capacity-timeout false false false 0 false 1 healthy 0 '' '' '' '' 99 '' \
  "You've reached the limit on the number of vCPUs you can run concurrently" 2
grep -F 'after waiting 2s for Fargate vCPU capacity' \
  "$test_directory/post-task-capacity-timeout/output.log" >/dev/null

run_release post-task-service-superseded false false false 0 false 1 healthy 0 '' '' '' '' 1 '' '' 3 \
  arn:aws:ecs:test:task-definition/deploy-test:99
if [[ "$(<"$test_directory/post-task-service-superseded/aws.log.run-task-count")" != "1" ]]; then
  echo "A post-deploy task was retried after the service task definition changed." >&2
  exit 1
fi
grep -F 'no longer has the deployed task definition active' \
  "$test_directory/post-task-service-superseded/output.log" >/dev/null

run_release pre-task-capacity-retry true true false 0 false 1 healthy 0 '' '' '' '' 1 '' '' 3
if [[ "$(<"$test_directory/pre-task-capacity-retry/aws.log.run-task-count")" != "3" ]]; then
  echo "The pre-deploy migration and reconciliation did not use the expected bounded retry path." >&2
  exit 1
fi
grep -F 'waiting 1s before the next bounded retry' \
  "$test_directory/pre-task-capacity-retry/output.log" >/dev/null
grep -F 'Running Migration with arn:aws:ecs:test:task-definition/deploy-test:2' \
  "$test_directory/pre-task-capacity-retry/output.log" >/dev/null
grep -F 'migration:bun packages/api/dist/db/migrate.js --phase=pre' \
  "$test_directory/pre-task-capacity-retry/aws.log" >/dev/null

# A hyphen in the parameter path is its own case because it is its own bug: the
# bracket expression validating this name once matched every character EXCEPT a
# hyphen, so an app whose path had none deployed and an app whose path had one
# did not -- and the only repo with a smoke fixture at the time was one of the
# former, which is why nothing here caught it.
#
# KEEP BOTH, and keep the plain one's app segment hyphen-FREE. That asymmetry is
# the entire test: rename them to two spellings that both contain a hyphen and
# this pair silently stops discriminating, while the suite still passes and still
# goes red under a mutation -- just for the wrong case.
DEPLOY_TEST_METRICS_PARAMETER=/oxy/sample-app/INTERNAL_METRICS_TOKEN
run_release hyphenated-metrics-parameter true false true
DEPLOY_TEST_METRICS_PARAMETER=/oxy/sampleapp/INTERNAL_METRICS_TOKEN
printf '%s\n' \
  metrics:arn \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=1:surge=200' \
  smoke \
  reconcile \
  >"$test_directory/hyphenated-metrics-parameter/expected.log"
diff -u \
  "$test_directory/hyphenated-metrics-parameter/expected.log" \
  "$test_directory/hyphenated-metrics-parameter/aws.log"

run_release explicit-task-secret true false false 0 true
printf '%s\n' \
  task-secret:arn \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=1:surge=200' \
  smoke \
  reconcile \
  >"$test_directory/explicit-task-secret/expected.log"
diff -u \
  "$test_directory/explicit-task-secret/expected.log" \
  "$test_directory/explicit-task-secret/aws.log"

run_release explicit-task-environment true false false 0 false 1 healthy 0 '' \
  '{"REPLACE_EXISTING":"new","NEW_PLAIN_SETTING":"do-not-log-sensitive-value"}'
printf '%s\n' \
  task-env:valid \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=1:surge=200' \
  smoke \
  reconcile \
  >"$test_directory/explicit-task-environment/expected.log"
diff -u \
  "$test_directory/explicit-task-environment/expected.log" \
  "$test_directory/explicit-task-environment/aws.log"
if grep -R -F 'do-not-log-sensitive-value' \
  "$test_directory/explicit-task-environment/output.log" \
  "$test_directory/explicit-task-environment/aws.log" >/dev/null; then
  echo "TASK_ENV_OVERRIDES_JSON value leaked to deploy logs." >&2
  exit 1
fi

run_release explicit-task-removal true false false 0 false 1 healthy 0 '' '' \
  '["REMOVE_ENV","REMOVE_SECRET"]'
printf '%s\n' \
  task-remove:valid \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=1:surge=200' \
  smoke \
  reconcile \
  >"$test_directory/explicit-task-removal/expected.log"
diff -u \
  "$test_directory/explicit-task-removal/expected.log" \
  "$test_directory/explicit-task-removal/aws.log"

case_directory="$test_directory/invalid-task-removal"
mkdir -p "$case_directory"
if env \
  AWS_REGION=test \
  CLUSTER=deploy-test \
  APP=deploy-test \
  IMAGE_URI="example.invalid/deploy-test@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" \
  TASK_REMOVE_NAMES_JSON='["DUPLICATE","DUPLICATE"]' \
  bash "$repository_root/.github/scripts/deploy-ecs-image.sh" \
  >"$case_directory/output.log" 2>&1; then
  echo "Expected invalid TASK_REMOVE_NAMES_JSON to fail." >&2
  exit 1
fi
grep -F 'TASK_REMOVE_NAMES_JSON must be an array' "$case_directory/output.log" >/dev/null
if [[ -s "$case_directory/aws.log" ]]; then
  echo "Invalid TASK_REMOVE_NAMES_JSON reached AWS." >&2
  exit 1
fi

case_directory="$test_directory/remove-override-overlap"
mkdir -p "$case_directory"
if env \
  AWS_REGION=test \
  CLUSTER=deploy-test \
  APP=deploy-test \
  IMAGE_URI="example.invalid/deploy-test@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" \
  TASK_ENV_OVERRIDES_JSON='{"SAME_NAME":"new"}' \
  TASK_REMOVE_NAMES_JSON='["SAME_NAME"]' \
  bash "$repository_root/.github/scripts/deploy-ecs-image.sh" \
  >"$case_directory/output.log" 2>&1; then
  echo "Expected remove/override overlap to fail." >&2
  exit 1
fi
grep -F 'must not name a TASK_ENV_OVERRIDES_JSON' "$case_directory/output.log" >/dev/null

case_directory="$test_directory/invalid-task-environment"
mkdir -p "$case_directory"
if env \
  AWS_REGION=test \
  CLUSTER=deploy-test \
  APP=deploy-test \
  IMAGE_URI="example.invalid/deploy-test@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" \
  TASK_ENV_OVERRIDES_JSON='{"INVALID":42}' \
  bash "$repository_root/.github/scripts/deploy-ecs-image.sh" \
  >"$case_directory/output.log" 2>&1; then
  echo "Expected invalid TASK_ENV_OVERRIDES_JSON to fail." >&2
  exit 1
fi
grep -F 'TASK_ENV_OVERRIDES_JSON must map environment variable names to string values' \
  "$case_directory/output.log" >/dev/null
if [[ -s "$case_directory/aws.log" ]]; then
  echo "Invalid TASK_ENV_OVERRIDES_JSON reached AWS." >&2
  exit 1
fi

case_directory="$test_directory/plain-secret-override-overlap"
mkdir -p "$case_directory"
if env \
  AWS_REGION=test \
  CLUSTER=deploy-test \
  APP=deploy-test \
  IMAGE_URI="example.invalid/deploy-test@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" \
  TASK_ENV_OVERRIDES_JSON='{"SHARED_NAME":"do-not-print-overlap"}' \
  TASK_SECRET_OVERRIDES_JSON='{"SHARED_NAME":"arn:aws:ssm:test:123456789012:parameter/oxy/deploy-test/SHARED_NAME"}' \
  bash "$repository_root/.github/scripts/deploy-ecs-image.sh" \
  >"$case_directory/output.log" 2>&1; then
  echo "Expected plaintext/secret override overlap to fail." >&2
  exit 1
fi
grep -F 'must not overlap TASK_SECRET_OVERRIDES_JSON' \
  "$case_directory/output.log" >/dev/null
if grep -F 'do-not-print-overlap' "$case_directory/output.log" >/dev/null; then
  echo "Overlapping plaintext value leaked to deploy logs." >&2
  exit 1
fi

case_directory="$test_directory/plain-existing-secret-overlap"
mkdir -p "$case_directory"
DEPLOY_TEST_LOG="$case_directory/aws.log"
export DEPLOY_TEST_LOG
if env \
  AWS_REGION=test \
  CLUSTER=deploy-test \
  APP=deploy-test \
  CONTAINER_NAME=deploy-test \
  IMAGE_URI="example.invalid/deploy-test@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" \
  TASK_ENV_OVERRIDES_JSON='{"EXISTING_SECRET":"do-not-print"}' \
  bash "$repository_root/.github/scripts/deploy-ecs-image.sh" \
  >"$case_directory/output.log" 2>&1; then
  echo "Expected plaintext/existing ECS secret overlap to fail." >&2
  exit 1
fi
grep -F 'must not replace an existing ECS secret' \
  "$case_directory/output.log" >/dev/null
if grep -F 'do-not-print' "$case_directory/output.log" >/dev/null; then
  echo "Existing-secret overlap value leaked to deploy logs." >&2
  exit 1
fi

case_directory="$test_directory/plain-internal-metrics-secret-overlap"
mkdir -p "$case_directory"
if env \
  AWS_REGION=test \
  CLUSTER=deploy-test \
  APP=deploy-test \
  IMAGE_URI="example.invalid/deploy-test@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" \
  INTERNAL_METRICS_PARAMETER=/oxy/deploy-test/INTERNAL_METRICS_TOKEN \
  TASK_ENV_OVERRIDES_JSON='{"INTERNAL_METRICS_TOKEN":"do-not-print"}' \
  bash "$repository_root/.github/scripts/deploy-ecs-image.sh" \
  >"$case_directory/output.log" 2>&1; then
  echo "Expected plaintext/internal metrics secret overlap to fail." >&2
  exit 1
fi
grep -F 'must not override INTERNAL_METRICS_TOKEN' \
  "$case_directory/output.log" >/dev/null
if grep -F 'do-not-print' "$case_directory/output.log" >/dev/null; then
  echo "Internal metrics overlap value leaked to deploy logs." >&2
  exit 1
fi

# Phase A must publish the non-secret score validity horizon before operators
# can approve serving routes, but it must not activate the readiness gate in
# the same release. That separation leaves a safe authoring window between the
# additive schema/API rollout and serving enforcement.
workflow_file="$repository_root/.github/workflows/deploy-aws.yml"
grep -F 'TASK_ENV_OVERRIDES_JSON: >-' "$workflow_file" >/dev/null
grep -F '{"INBOX_EVENT_OUTBOX_WORKER_ENABLED":"true","OXY_ONE_PEABLE_RUNTIME_ENABLED":"true","BILLING_MENTION_PLUS_CHECKOUT_ENABLED":"${{ vars.MENTION_PLUS_CHECKOUT_ENABLED == '\''true'\'' && '\''true'\'' || '\''false'\'' }}","BILLING_MENTION_PLUS_WITHDRAWAL_ENABLED":"true","BILLING_MENTION_PLUS_TERMS_VERSION":"2026-12-02","INFERENCE_ROUTING_SCORE_MIN_VALIDITY_SECONDS":"3600","KAANA_BASE_URL":"https://kaana.ai","KAANA_EDGE_SIGNING_KEY_ID":"oxy-edge-2026-08-17","KAANA_CREDENTIAL_CONTROL_SIGNING_KEY_ID":"oxy-credential-control-2026-09","R2_BUCKET":"oxy-files","R2_ENDPOINT":"https://fa4392797e57d4e63ceaaf7b1dc687ed.r2.cloudflarestorage.com","CLOUDFLARE_ZONE_ID":"7f70358609578c4a1f24dbf6cb9c4498","PEOPLE_SEARCH_BACKFILL":"${{ vars.PEOPLE_SEARCH_BACKFILL }}","PEOPLE_SEARCH_BACKFILL_BLOCKED_UTC":"${{ vars.PEOPLE_SEARCH_BACKFILL_BLOCKED_UTC }}","PEOPLE_SEARCH_FOLDED":"${{ vars.PEOPLE_SEARCH_FOLDED }}","OTEL_SERVICE_NAME":"oxy-api","OTEL_EXPORTER_OTLP_ENDPOINT":"http://127.0.0.1:4318","OTEL_TRACES_SAMPLER":"parentbased_traceidratio","OTEL_TRACES_SAMPLER_ARG":"0.01","OTEL_EXPORTER_OTLP_PROTOCOL":"http/protobuf","OTEL_RESOURCE_ATTRIBUTES":"deployment.environment.name=production,service.namespace=oxy"}' \
  "$workflow_file" >/dev/null
grep -F 'TASK_EXTRA_CONTAINERS_JSON: >-' "$workflow_file" >/dev/null
grep -F '"name":"aws-otel-collector","image":"public.ecr.aws/aws-observability/aws-otel-collector:v0.49.0","essential":false' \
  "$workflow_file" >/dev/null
# Traces only: the default ECS config would also ship EMF metrics to CloudWatch.
grep -F '"name":"AOT_CONFIG_CONTENT"' "$workflow_file" >/dev/null
if grep -F 'ecs-default-config' "$workflow_file" >/dev/null; then
  echo "deploy-aws.yml must not run the ADOT sidecar on its default config" >&2
  exit 1
fi
grep -F 'TASK_REMOVE_NAMES_JSON: >-' "$workflow_file" >/dev/null
grep -F '["RELAY_BASE_URL","RELAY_EDGE_SIGNING_KEY_ID","RELAY_EDGE_SIGNING_PRIVATE_KEY","ALIA_API_KEY","AI_LABELING_MODEL","INSTAGRAM_GRAPH_FALLBACK_ENABLED","META_GRAPH_API_VERSION","INBOX_APPLICATION_KEY","INBOX_APPLICATION_SECRET","AWS_S3_BUCKET","CDN_CLOUDFRONT_DISTRIBUTION_ID"]' \
  "$workflow_file" >/dev/null
# ADR 0026: oxy-api acts as Oxy Inbox through its task role's workload binding.
# The retired key pair is removed above and must be neither re-asserted nor
# required to exist in SSM by the deploy.
if grep -F '"INBOX_APPLICATION_KEY":' "$workflow_file" >/dev/null ||
  grep -F '"INBOX_APPLICATION_SECRET":' "$workflow_file" >/dev/null ||
  grep -F '/oxy/inbox/' "$workflow_file" >/dev/null; then
  echo "deploy-aws.yml must not bind or require the retired Inbox key pair" >&2
  exit 1
fi
# Historical removal receipt only: the exact list above deletes the old
# inference bindings. Their presence there does not make them accepted aliases
# or active configuration.
grep -F 'TASK_SECRET_OVERRIDES_JSON: >-' "$workflow_file" >/dev/null
grep -F '"KAANA_CREDENTIAL_CONTROL_SIGNING_PRIVATE_KEY":"arn:aws:ssm:us-west-2:237343248947:parameter/oxy/oxy-api/KAANA_CREDENTIAL_CONTROL_SIGNING_PRIVATE_KEY"' \
  "$workflow_file" >/dev/null
grep -F '"SERVICE_TOKEN_PRIVATE_KEY":"arn:aws:ssm:us-west-2:237343248947:parameter/oxy/oxy-api/SERVICE_TOKEN_PRIVATE_KEY"' \
  "$workflow_file" >/dev/null
grep -F '"SERVICE_TOKEN_SIGNING_KEY_ID":"arn:aws:ssm:us-west-2:237343248947:parameter/oxy/oxy-api/SERVICE_TOKEN_SIGNING_KEY_ID"' \
  "$workflow_file" >/dev/null
# The personal-plan runtime's Peable webhook secret (Mention Plus purchases).
grep -F '"OXY_ONE_PEABLE_WEBHOOK_SECRET":"arn:aws:ssm:us-west-2:237343248947:parameter/oxy/oxy-api/OXY_ONE_PEABLE_WEBHOOK_SECRET"' \
  "$workflow_file" >/dev/null
if grep -F 'PRE_DEPLOY_TASK_COMMAND_JSON:' "$workflow_file" >/dev/null; then
  echo "Phase A must not activate the inference routing readiness gate." >&2
  exit 1
fi

run_release reconciliation-failure false false false 1
printf '%s\n' \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=1:surge=200' \
  smoke \
  reconcile \
  tasklogs \
  'service:arn:aws:ecs:test:task-definition/deploy-test:1:desired=1:surge=200' \
  >"$test_directory/reconciliation-failure/expected.log"
diff -u \
  "$test_directory/reconciliation-failure/expected.log" \
  "$test_directory/reconciliation-failure/aws.log"

# ── A one-shot is done when its container has exited, not when Fargate has
# finished deprovisioning the task. The task below never reaches STOPPED.
# The pre-deploy migration's exit code still gates the rollout, and a failed
# post-deploy task still rolls back.
export DEPLOY_TEST_TASK_LAST_STATUS=DEPROVISIONING
run_release deprovisioning-success true true
printf '%s\n' \
  'migration:bun packages/api/dist/db/migrate.js --phase=pre' \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=1:surge=200' \
  smoke \
  reconcile \
  >"$test_directory/deprovisioning-success/expected.log"
diff -u \
  "$test_directory/deprovisioning-success/expected.log" \
  "$test_directory/deprovisioning-success/aws.log"
grep -F 'Migration container exited; not waiting for Fargate to deprovision' \
  "$test_directory/deprovisioning-success/output.log" >/dev/null

run_release deprovisioning-migration-failure false true false 1
printf '%s\n' \
  'migration:bun packages/api/dist/db/migrate.js --phase=pre' \
  tasklogs \
  >"$test_directory/deprovisioning-migration-failure/expected.log"
diff -u \
  "$test_directory/deprovisioning-migration-failure/expected.log" \
  "$test_directory/deprovisioning-migration-failure/aws.log"

run_release deprovisioning-reconciliation-failure false false false 1
printf '%s\n' \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=1:surge=200' \
  smoke \
  reconcile \
  tasklogs \
  'service:arn:aws:ecs:test:task-definition/deploy-test:1:desired=1:surge=200' \
  >"$test_directory/deprovisioning-reconciliation-failure/expected.log"
diff -u \
  "$test_directory/deprovisioning-reconciliation-failure/expected.log" \
  "$test_directory/deprovisioning-reconciliation-failure/aws.log"

# A container that stopped WITHOUT an exit code never ran its command. That is
# not a finished migration: the script keeps waiting for the task, and here
# (the task never stops) fails on the wait budget without touching the service.
export DEPLOY_TEST_CONTAINER_EXIT_CODE_MISSING=true
run_release deprovisioning-no-exit-code false true
printf '%s\n' \
  'migration:bun packages/api/dist/db/migrate.js --phase=pre' \
  >"$test_directory/deprovisioning-no-exit-code/expected.log"
diff -u \
  "$test_directory/deprovisioning-no-exit-code/expected.log" \
  "$test_directory/deprovisioning-no-exit-code/aws.log"
grep -F 'Migration task did not stop within' \
  "$test_directory/deprovisioning-no-exit-code/output.log" >/dev/null
unset DEPLOY_TEST_TASK_LAST_STATUS DEPLOY_TEST_CONTAINER_EXIT_CODE_MISSING

run_release migration-failure false true false 1
printf '%s\n' \
  'migration:bun packages/api/dist/db/migrate.js --phase=pre' \
  tasklogs \
  >"$test_directory/migration-failure/expected.log"
diff -u \
  "$test_directory/migration-failure/expected.log" \
  "$test_directory/migration-failure/aws.log"
grep -F \
  "[migration] fixture failure" \
  "$test_directory/migration-failure/output.log" \
  >/dev/null
if grep -q '^service:' "$test_directory/migration-failure/aws.log"; then
  echo "Failed migration reached update-service." >&2
  exit 1
fi

run_release readiness-success true false false 0 false 1 healthy 0 \
  '["bun","run","packages/api/scripts/verify-inference-routing-readiness.ts"]'
printf '%s\n' \
  readiness \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=1:surge=200' \
  smoke \
  reconcile \
  >"$test_directory/readiness-success/expected.log"
diff -u \
  "$test_directory/readiness-success/expected.log" \
  "$test_directory/readiness-success/aws.log"

run_release readiness-failure false false false 1 false 1 healthy 0 \
  '["bun","run","packages/api/scripts/verify-inference-routing-readiness.ts"]'
printf '%s\n' \
  readiness \
  tasklogs \
  >"$test_directory/readiness-failure/expected.log"
diff -u \
  "$test_directory/readiness-failure/expected.log" \
  "$test_directory/readiness-failure/aws.log"
if grep -q '^service:' "$test_directory/readiness-failure/aws.log"; then
  echo "Failed readiness check reached update-service." >&2
  exit 1
fi

run_release zero-desired-count false false false 0 false 0
grep -F \
  "must have a positive desiredCount before deployment (current: 0)" \
  "$test_directory/zero-desired-count/output.log" \
  >/dev/null
if [[ -s "$test_directory/zero-desired-count/aws.log" ]]; then
  echo "Zero-capacity service reached a mutating AWS call." >&2
  exit 1
fi

run_release transient-zero-deployment true false false 0 false 1 transient-zero-deployment
printf '%s\n' \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=1:surge=200' \
  smoke \
  reconcile \
  >"$test_directory/transient-zero-deployment/expected.log"
diff -u \
  "$test_directory/transient-zero-deployment/expected.log" \
  "$test_directory/transient-zero-deployment/aws.log"
grep -F \
  "has not assigned desired tasks" \
  "$test_directory/transient-zero-deployment/output.log" \
  >/dev/null

run_release zero-service-during-deploy false false false 0 false 1 zero-service-during-deploy
printf '%s\n' \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=1:surge=200' \
  'service:arn:aws:ecs:test:task-definition/deploy-test:1:desired=1:surge=200' \
  >"$test_directory/zero-service-during-deploy/expected.log"
diff -u \
  "$test_directory/zero-service-during-deploy/expected.log" \
  "$test_directory/zero-service-during-deploy/aws.log"
grep -F \
  "service deploy-test reached desiredCount=0 during the deployment rollout" \
  "$test_directory/zero-service-during-deploy/output.log" \
  >/dev/null

run_release completed-zero-deployment false false false 0 false 1 completed-zero-deployment
printf '%s\n' \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=1:surge=200' \
  'service:arn:aws:ecs:test:task-definition/deploy-test:1:desired=1:surge=200' \
  >"$test_directory/completed-zero-deployment/expected.log"
diff -u \
  "$test_directory/completed-zero-deployment/expected.log" \
  "$test_directory/completed-zero-deployment/aws.log"
grep -F \
  "completed at desiredCount=0; refusing to accept a zero-task steady state" \
  "$test_directory/completed-zero-deployment/output.log" \
  >/dev/null

run_release circuit-breaker-rollback false false false 0 false 1 circuit-breaker-rollback
printf '%s\n' \
  'service:arn:aws:ecs:test:task-definition/deploy-test:2:desired=1:surge=200' \
  'service:arn:aws:ecs:test:task-definition/deploy-test:1:desired=1:surge=200' \
  >"$test_directory/circuit-breaker-rollback/expected.log"
diff -u \
  "$test_directory/circuit-breaker-rollback/expected.log" \
  "$test_directory/circuit-breaker-rollback/aws.log"
grep -F \
  "deployment ecs-deploy-test-2 is no longer on the service (rolled back or superseded)" \
  "$test_directory/circuit-breaker-rollback/output.log" \
  >/dev/null

# `extract_primary_deployment_id` RETURNS on stdout; its failure `::error::` must
# land on stderr so a caller's `$(...)` capture cannot swallow the reason.
case_directory="$test_directory/missing-primary-deployment-stderr"
mkdir -p "$case_directory"
DEPLOY_TEST_LOG="$case_directory/aws.log"
DEPLOY_TEST_MISSING_PRIMARY_DEPLOYMENT=true
export DEPLOY_TEST_LOG DEPLOY_TEST_MISSING_PRIMARY_DEPLOYMENT
smoke_script="$case_directory/smoke.sh"
printf '%s\n' \
  '#!/usr/bin/env bash' \
  'printf "smoke\n" >>"$DEPLOY_TEST_LOG"' \
  'exit 0' \
  >"$smoke_script"
if env \
  AWS_REGION=test \
  AWS_ACCOUNT_ID=123456789012 \
  CLUSTER=deploy-test \
  APP=deploy-test \
  CONTAINER_NAME=deploy-test \
  IMAGE_URI="example.invalid/deploy-test@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" \
  MAX_WAIT_SECS=5 \
  POLL_INTERVAL=1 \
  RUN_MIGRATIONS=false \
  POST_DEPLOY_SMOKE_SCRIPT="$smoke_script" \
  POST_DEPLOY_TASK_COMMAND_JSON='["reconcile"]' \
  bash "$repository_root/.github/scripts/deploy-ecs-image.sh" \
  >"$case_directory/stdout.log" \
  2>"$case_directory/stderr.log"; then
  echo "Expected missing-primary-deployment case to fail." >&2
  exit 1
fi
grep -F \
  '::error::ECS update-service returned no PRIMARY deployment id for deployment.' \
  "$case_directory/stderr.log" \
  >/dev/null
if grep -F \
  '::error::ECS update-service returned no PRIMARY deployment id for deployment.' \
  "$case_directory/stdout.log" \
  >/dev/null; then
  echo "Missing-primary deployment error leaked to stdout (would be swallowed by \$(...))." >&2
  exit 1
fi
DEPLOY_TEST_MISSING_PRIMARY_DEPLOYMENT=false
export DEPLOY_TEST_MISSING_PRIMARY_DEPLOYMENT

echo "Deployment script transaction tests passed."
