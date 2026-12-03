#!/usr/bin/env bash
#
# reputation-cutover-task.sh against a fake `aws`: what it registers, what it
# refuses, and what it lets into the public log.

set -euo pipefail

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
script="$repository_root/.github/scripts/reputation-cutover-task.sh"
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT

export FAKE_LOG="$scratch/calls"
export FAKE_DEFINITION="$scratch/definition.json"
export FAKE_EXIT_CODE=0
export FAKE_IMAGE="registry/oxy/crowdsource@sha256:$(printf 'a%.0s' {1..64})"
export FAKE_MESSAGES="$scratch/messages.json"

aws() {
  echo "$1 $2" >>"$FAKE_LOG"
  case "$1 $2" in
    'ecs describe-services')
      echo '{"services":[{"taskDefinition":"arn:running","networkConfiguration":{"awsvpcConfiguration":{"subnets":["s"]}}}]}'
      ;;
    'ecs describe-task-definition')
      jq -n --arg image "$FAKE_IMAGE" '{containerDefinitions: [{name: "crowdsource", image: $image,
        logConfiguration: {options: {"awslogs-group": "/oxy/ecs"}}}]}'
      ;;
    'ecs register-task-definition')
      local argument
      for argument in "$@"; do
        [[ "$argument" == file://* ]] && cp "${argument#file://}" "$FAKE_DEFINITION"
      done
      echo 'arn:aws:ecs:test:task-definition/oxy-crowdsource-reputation-cutover:7'
      ;;
    'ecs run-task') echo '{"failures":[],"tasks":[{"taskArn":"arn:task/oxy-cluster/abc"}]}' ;;
    'ecs describe-tasks')
      jq -n --arg code "$FAKE_EXIT_CODE" '{tasks: [{lastStatus: "STOPPED", stoppedReason: "no start",
        containers: [{name: "crowdsource"}
          + (if $code == "none" then {} else {exitCode: ($code | tonumber)} end)]}]}'
      ;;
    'ecs deregister-task-definition') echo '{}' ;;
    'logs get-log-events')
      jq '{events: [.[] | {message: .}], nextForwardToken: "end"}' "$FAKE_MESSAGES"
      ;;
    *)
      echo "unexpected aws call: $*" >&2
      return 1
      ;;
  esac
}
export -f aws

complete_log() {
  jq -n '[
    "CUTOVER-REPORT {\"stage\":\"export\",\"counts\":{\"transactions\":6}}",
    "{\"stage\":\"dry-run\",\"divergent\":[\"row_secret_id\"]}",
    "postgres: row_secret_id failed",
    "CUTOVER-REPORT {\"stage\":\"done\",\"outcome\":\"ok\"}"
  ]' >"$FAKE_MESSAGES"
}

run() {
  : >"$FAKE_LOG"
  rm -f "$FAKE_DEFINITION"
  env AWS_REGION=us-west-2 AWS_ACCOUNT_ID=237343248947 CLUSTER=oxy-cluster APP=crowdsource \
    BATCH=test-batch POLL_INTERVAL=0 LOG_ATTEMPTS=2 GITHUB_STEP_SUMMARY="$scratch/summary" \
    MODE="$1" CONFIRM="${2:-}" ALLOW_UNMAPPED="${3:-false}" \
    bash "$script" >"$scratch/output" 2>&1
}

passed=0
check() {
  local what="$1"
  shift
  if ! "$@"; then
    echo "FAILED: $what" >&2
    cat "$scratch/output" >&2
    exit 1
  fi
  passed=$((passed + 1))
}
refuses() { ! run "$@"; }
never_called() { ! grep -q "$1" "$FAKE_LOG"; }
defines() { jq -e "$1" "$FAKE_DEFINITION" >/dev/null; }

complete_log
: >"$scratch/summary"
check 'a rehearsal succeeds' run rehearse
check 'it runs on Fargate ARM64 with no task role' defines \
  '.requiresCompatibilities == ["FARGATE"] and .runtimePlatform.cpuArchitecture == "ARM64" and (has("taskRoleArn") | not)'
check 'it runs the image the service runs' defines ".containerDefinitions[0].image == \"$FAKE_IMAGE\""
check 'it is its own family' defines '.family == "oxy-crowdsource-reputation-cutover"'
check 'both URLs are SSM ARNs under this app' defines \
  '[.containerDefinitions[0].secrets[] | [.name, (.valueFrom | sub(".*:parameter"; ""))]] == [
    ["DATABASE_URL", "/oxy/crowdsource/DATABASE_URL"],
    ["OXY_SOURCE_DATABASE_URL", "/oxy/crowdsource/OXY_SOURCE_DATABASE_URL"]]'
check 'no environment value is set' defines '.containerDefinitions[0] | has("environment") | not'
check 'it names both databases' defines \
  '.containerDefinitions[0].command | index("--source-database=oxy_api") and index("--target-database=crowdsource")'
check 'unmapped applications are not allowed unasked' defines \
  '.containerDefinitions[0].command | index("--allow-unmapped-applications") | not'
check 'the revision is deregistered' grep -q 'deregister-task-definition' "$FAKE_LOG"
check 'the report reaches the summary' grep -q '"transactions": 6' "$scratch/summary"
check 'nothing unmarked reaches the summary' bash -c "! grep -q row_secret_id '$scratch/summary'"
check 'nothing unmarked reaches the job log' bash -c "! grep -q row_secret_id '$scratch/output'"

check 'an import without confirm is refused' refuses import
check 'and starts nothing' never_called 'ecs'
check 'a rollback without confirm is refused' refuses rollback yes
check 'an unknown mode is refused' refuses export
check 'a confirmed import runs' run import crowdsource true
check 'it passes the unmapped flag when asked' defines \
  '.containerDefinitions[0].command | index("--allow-unmapped-applications")'

check 'a rollback preview runs' run rollback-preview
check 'and carries no source login' defines \
  '[.containerDefinitions[0].secrets[].name] == ["DATABASE_URL"]'

FAKE_EXIT_CODE=2
check 'a refusal fails the job' refuses rehearse
check 'and still deregisters' grep -q 'deregister-task-definition' "$FAKE_LOG"
FAKE_EXIT_CODE=none
check 'a task that never started fails the job' refuses rehearse
check 'and says why' grep -q 'never started: no start' "$scratch/output"
FAKE_EXIT_CODE=0
jq -n '["CUTOVER-REPORT {\"stage\":\"export\"}"]' >"$FAKE_MESSAGES"
check 'a report with no closing line fails the job' refuses rehearse
complete_log
FAKE_IMAGE='registry/oxy/crowdsource:latest'
check 'a mutable image tag is refused' refuses rehearse
check 'before anything is registered' never_called 'register-task-definition'

echo "reputation-cutover-task.sh: $passed checks passed"
