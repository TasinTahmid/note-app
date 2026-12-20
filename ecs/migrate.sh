#!/bin/bash
# Runs "prisma migrate deploy" as a one-off ECS task and fails if it fails.
# Needs: TASK_DEFINITION (file), CLUSTER, SUBNETS and SECURITY_GROUPS (comma separated).
set -euo pipefail

# run-task can override the command but not the image, so register the task
# definition with the new image first. Otherwise the old migrations would run.
task_def_arn=$(aws ecs register-task-definition \
  --cli-input-json "file://$TASK_DEFINITION" \
  --query taskDefinition.taskDefinitionArn --output text)
echo "Migrating with $task_def_arn"

task_arn=$(aws ecs run-task \
  --cluster "$CLUSTER" \
  --task-definition "$task_def_arn" \
  --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[$SUBNETS],securityGroups=[$SECURITY_GROUPS],assignPublicIp=DISABLED}" \
  --overrides '{"containerOverrides":[{"name":"api","command":["npx","prisma","migrate","deploy"]}]}' \
  --query 'tasks[0].taskArn' --output text)

# run-task exits with 0 even when it could not start anything.
if [ "$task_arn" = None ]; then
  echo "The migration task could not be started" >&2
  exit 1
fi
echo "Waiting for $task_arn"
aws ecs wait tasks-stopped --cluster "$CLUSTER" --tasks "$task_arn"

# There is no exit code (None) if the container never started, for example
# because the image could not be pulled.
read -r exit_code reason < <(aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$task_arn" \
  --query "tasks[0].[containers[?name=='api']|[0].exitCode, stoppedReason]" --output text)
echo "Exit code: $exit_code, reason: $reason"
if [ "$exit_code" != 0 ]; then
  echo "The migration failed. See the log group /ecs/notes-api." >&2
  exit 1
fi
