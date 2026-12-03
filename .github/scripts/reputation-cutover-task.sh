#!/usr/bin/env bash
#
# Run one mode of the reputation cutover as a one-off ECS task, and copy its
# report into the job summary (docs/runbooks/reputation-cutover-production.md).
#
# The task is the image the service is RUNNING, in its network, on a family of
# its own (`oxy-crowdsource-reputation-cutover`) that nothing serves traffic
# from. Both database URLs reach it as SSM parameter ARNs: this script never
# holds a value. The revision is deregistered when the run ends, so no runnable
# definition naming the source parameter is left behind.
#
# Fargate, never the shared EC2 hosts: the export holds account ids, and a
# Fargate task's disk is destroyed with it.
#
# THIS REPOSITORY IS PUBLIC. Only the lines the process marks `CUTOVER-REPORT`
# are copied out of the task's log; the rest stays in CloudWatch.

set -euo pipefail

: "${AWS_REGION:?AWS_REGION is required}"
: "${AWS_ACCOUNT_ID:?AWS_ACCOUNT_ID is required}"
: "${CLUSTER:?CLUSTER is required}"
: "${APP:?APP is required}"
: "${MODE:?MODE is required}"
: "${BATCH:?BATCH is required}"

CONFIRM="${CONFIRM:-}"
ALLOW_UNMAPPED="${ALLOW_UNMAPPED:-false}"
MAX_WAIT_SECS="${MAX_WAIT_SECS:-1800}"
POLL_INTERVAL="${POLL_INTERVAL:-10}"
LOG_ATTEMPTS="${LOG_ATTEMPTS:-6}"

FAMILY="oxy-crowdsource-reputation-cutover"
LOG_PREFIX="crowdsource-reputation-cutover"
EXECUTION_ROLE="arn:aws:iam::${AWS_ACCOUNT_ID}:role/oxy-ecs-execution"
PARAMETERS="arn:aws:ssm:${AWS_REGION}:${AWS_ACCOUNT_ID}:parameter/oxy/crowdsource"
TARGET_DATABASE="crowdsource"
SOURCE_DATABASE="oxy_api"
MARKER="CUTOVER-REPORT "

fail() {
  echo "::error::$1"
  exit 1
}

case "$MODE" in
  rehearse | reconcile | rollback-preview) writes=false ;;
  import | rollback) writes=true ;;
  *) fail "MODE must be rehearse, import, reconcile, rollback-preview or rollback." ;;
esac
case "$MODE" in
  rehearse | import | reconcile) reads_source=true ;;
  *) reads_source=false ;;
esac
[[ "$BATCH" =~ ^[a-z0-9][a-z0-9._-]{2,63}$ ]] ||
  fail "BATCH must be 3 to 64 characters of a-z, 0-9, dot, underscore or hyphen."
if [[ "$writes" == "true" && "$CONFIRM" != "$TARGET_DATABASE" ]]; then
  fail "Mode $MODE writes to production: type the target database name ($TARGET_DATABASE) in 'confirm'."
fi
[[ "$ALLOW_UNMAPPED" == "true" || "$ALLOW_UNMAPPED" == "false" ]] ||
  fail "ALLOW_UNMAPPED must be true or false."

service_json="$(aws ecs describe-services --cluster "$CLUSTER" --services "$APP")"
running="$(jq -r '.services[0].taskDefinition // empty' <<<"$service_json")"
network="$(jq -c '.services[0].networkConfiguration // empty' <<<"$service_json")"
[[ -n "$running" && -n "$network" ]] || fail "Could not read the running revision of service $APP."

running_json="$(aws ecs describe-task-definition --task-definition "$running" --query taskDefinition)"
container="$(jq -c --arg name "$APP" '.containerDefinitions[] | select(.name == $name)' <<<"$running_json")"
image="$(jq -r '.image // empty' <<<"$container")"
[[ "$image" =~ ^.+@sha256:[0-9a-fA-F]{64}$ ]] ||
  fail "The running revision of $APP does not pin an image digest."
log_group="$(jq -r '.logConfiguration.options["awslogs-group"] // empty' <<<"$container")"
[[ -n "$log_group" ]] || fail "The running revision of $APP names no log group."

command_json="$(jq -cn \
  --arg mode "$MODE" --arg batch "$BATCH" \
  --arg target "$TARGET_DATABASE" --arg source "$SOURCE_DATABASE" \
  --argjson readsSource "$reads_source" --argjson allowUnmapped "$ALLOW_UNMAPPED" '
  ["bun", "packages/backend/dist/scripts/reputation-cutover.js", "run",
   "--mode=" + $mode, "--batch=" + $batch, "--target-database=" + $target]
  + (if $readsSource then ["--source-database=" + $source] else [] end)
  + (if $allowUnmapped then ["--allow-unmapped-applications"] else [] end)')"

# The source login is on the definition only when the mode reads Oxy Trust.
secrets_json="$(jq -cn --arg p "$PARAMETERS" --argjson readsSource "$reads_source" '
  [{name: "DATABASE_URL", valueFrom: ($p + "/DATABASE_URL")}]
  + (if $readsSource
     then [{name: "OXY_SOURCE_DATABASE_URL", valueFrom: ($p + "/OXY_SOURCE_DATABASE_URL")}]
     else [] end)')"

definition_file="$(mktemp)"
log_file="$(mktemp)"
report_file="$(mktemp)"
task_definition=""
cleanup() {
  if [[ -n "$task_definition" ]]; then
    aws ecs deregister-task-definition --task-definition "$task_definition" >/dev/null ||
      echo "::warning::Could not deregister $task_definition."
  fi
  rm -f "$definition_file" "$log_file" "$report_file"
}
trap cleanup EXIT

jq -n \
  --arg family "$FAMILY" --arg executionRole "$EXECUTION_ROLE" \
  --arg name "$APP" --arg image "$image" --arg region "$AWS_REGION" \
  --arg logGroup "$log_group" --arg logPrefix "$LOG_PREFIX" \
  --argjson command "$command_json" --argjson secrets "$secrets_json" '
  {
    family: $family,
    networkMode: "awsvpc",
    requiresCompatibilities: ["FARGATE"],
    cpu: "512",
    memory: "2048",
    runtimePlatform: {cpuArchitecture: "ARM64", operatingSystemFamily: "LINUX"},
    executionRoleArn: $executionRole,
    containerDefinitions: [{
      name: $name,
      image: $image,
      essential: true,
      command: $command,
      secrets: $secrets,
      logConfiguration: {logDriver: "awslogs", options: {
        "awslogs-group": $logGroup,
        "awslogs-region": $region,
        "awslogs-stream-prefix": $logPrefix
      }}
    }]
  }' >"$definition_file"

task_definition="$(aws ecs register-task-definition \
  --cli-input-json "file://$definition_file" \
  --query 'taskDefinition.taskDefinitionArn' --output text)"
echo "Registered $task_definition from the image $APP is running."

run_json="$(aws ecs run-task \
  --cluster "$CLUSTER" --task-definition "$task_definition" --count 1 \
  --launch-type FARGATE --network-configuration "$network" \
  --started-by reputation-cutover)"
[[ "$(jq '.failures | length' <<<"$run_json")" == "0" ]] ||
  fail "ECS refused to start the task: $(jq -c '[.failures[].reason]' <<<"$run_json")"
task_arn="$(jq -r '.tasks[0].taskArn // empty' <<<"$run_json")"
[[ -n "$task_arn" ]] || fail "ECS returned no task."
echo "Running $MODE (batch $BATCH) as $task_arn"

elapsed=0
while true; do
  task_json="$(aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$task_arn")"
  [[ "$(jq -r '.tasks[0].lastStatus // "MISSING"' <<<"$task_json")" == "STOPPED" ]] && break
  (( elapsed < MAX_WAIT_SECS )) ||
    fail "The task did not stop within ${MAX_WAIT_SECS}s. It may still be running ($task_arn); the deploy role cannot stop it."
  sleep "$POLL_INTERVAL"
  elapsed=$((elapsed + POLL_INTERVAL))
done
exit_code="$(jq -r --arg name "$APP" '.tasks[0].containers[] | select(.name == $name) | .exitCode // "none"' <<<"$task_json")"

# The log can trail the task by a few seconds, so read until the closing line is there.
stream="$LOG_PREFIX/$APP/${task_arn##*/}"
complete=false
for (( attempt = 1; attempt <= LOG_ATTEMPTS; attempt++ )); do
  : >"$log_file"
  token=""
  while true; do
    page="$(aws logs get-log-events --log-group-name "$log_group" --log-stream-name "$stream" \
      --start-from-head ${token:+--next-token "$token"} --output json 2>/dev/null)" || break
    jq -r '.events[].message' <<<"$page" >>"$log_file"
    next="$(jq -r '.nextForwardToken // empty' <<<"$page")"
    [[ -z "$next" || "$next" == "$token" ]] && break
    token="$next"
  done
  jq -Rc --arg marker "$MARKER" '
    select(startswith($marker)) | ltrimstr($marker) | fromjson? | select(type == "object")
  ' "$log_file" >"$report_file"
  if jq -e -s 'any(.[]; .stage == "done")' "$report_file" >/dev/null; then
    complete=true
    break
  fi
  # A container that never started wrote nothing, and waiting will not change that.
  [[ "$exit_code" == "none" ]] && break
  sleep "$POLL_INTERVAL"
done

{
  echo "## Reputation cutover: $MODE"
  echo
  echo "Batch \`$BATCH\`, image \`${image##*@}\`, task \`${task_arn##*/}\`, exit \`$exit_code\`."
  echo
  echo '```json'
  jq . "$report_file"
  echo '```'
} | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"

if [[ "$exit_code" == "none" ]]; then
  # ECS's own words: a missing SSM parameter or an image pull, never data.
  fail "The container never started: $(jq -r '.tasks[0].stoppedReason // "unknown"' <<<"$task_json")"
fi
if [[ "$exit_code" == "2" ]]; then
  fail "The cutover refused or did not reconcile. The full report is in CloudWatch $log_group, stream $stream."
fi
[[ "$exit_code" == "0" ]] ||
  fail "The task failed (exit $exit_code). Details are in CloudWatch $log_group, stream $stream."
[[ "$complete" == "true" ]] ||
  fail "The task exited 0 but its report is incomplete; read CloudWatch $log_group, stream $stream."
