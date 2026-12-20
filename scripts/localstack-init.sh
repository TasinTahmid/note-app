#!/bin/bash
# Runs inside the LocalStack container when it is ready. Creates what you create
# by hand on AWS: the dead-letter queue, the main queue and the S3 bucket.
set -euo pipefail

# Messages that were received too often without being deleted end up here.
# Releasing a job during a deploy also counts as a receive, so the limit is high.
# Real errors are limited by "attempts" in the database.
awslocal sqs create-queue --queue-name notes-exports-dlq
DLQ_ARN=$(awslocal sqs get-queue-attributes \
  --queue-url http://localhost:4566/000000000000/notes-exports-dlq \
  --attribute-names QueueArn --query Attributes.QueueArn --output text)

awslocal sqs create-queue --queue-name notes-exports --attributes "{
  \"VisibilityTimeout\": \"300\",
  \"RedrivePolicy\": \"{\\\"deadLetterTargetArn\\\":\\\"$DLQ_ARN\\\",\\\"maxReceiveCount\\\":\\\"20\\\"}\"
}"

awslocal s3 mb s3://notes-exports
