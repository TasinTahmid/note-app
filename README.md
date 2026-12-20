# Notes App

A small notes app for practising **zero-downtime deployments on AWS ECS Fargate**. You can add, list and delete
notes, and export them as a CSV file. The export takes minutes on purpose: it must survive a deploy of any service.

- [1. Architecture](#1-architecture)
- [2. Run it locally](#2-run-it-locally)
- [3. Make an export slower](#3-make-an-export-slower)
- [4. Simulate a worker deploy](#4-simulate-a-worker-deploy)
- [5. AWS resources checklist](#5-aws-resources-checklist)
- [6. IAM permissions](#6-iam-permissions)
- [7. S3 lifecycle rules](#7-s3-lifecycle-rules)
- [8. Service settings for zero downtime](#8-service-settings-for-zero-downtime)
- [9. Zero-downtime test plan](#9-zero-downtime-test-plan)
- [10. Edge cases](#10-edge-cases)

## 1. Architecture

```
                     Browser ───────────────── CSV download ──────────────┐
                        │                                                 │
                 ALB (locally: nginx)                                     │
             /api/* │        │ everything else                            │
                    │        ▼                                            │
                    │    web (Next.js, 3000)                              │
                    ▼        │ Service Connect: http://api:4000           │
              api (Express, 4000) ◄──┘                                    │
                │           │                                             │
                │           └── SendMessage ──► SQS ──► worker ──► S3 ◄───┘
                ▼                                │        │
        RDS PostgreSQL ◄─────────────────────────┼────────┘
                                                 └──► dead-letter queue
```

| Service | What it does | Load balancer |
|---|---|---|
| `web` | Renders the pages | Yes |
| `api` | Reads and writes notes, creates export jobs | Yes, for `/api/*` |
| `worker` | Builds the CSV files. Same image as `api`, other command | No, and no port |

### How an export works

1. **Create.** `POST /api/exports` inserts a job (`pending`), sends `{ jobId }` to SQS and answers immediately.
2. **Build.** A worker takes the message, marks the job `processing` and streams the notes into `exports/{jobId}.csv`.
   Every 60 seconds a heartbeat keeps the message hidden from other workers. At the end the job becomes `done`.
3. **Download.** The browser asks for the status every 5 seconds. When the job is done, the api returns a link that is
   valid for 10 minutes, and the browser downloads the file directly from S3.

No HTTP request ever waits for a CSV file. That is why every service can be replaced at any time.

### API rule: stay backward compatible

During a rolling deploy, the old frontend talks to the new api and the new frontend to the old api.
**Only add fields to API responses. Never rename or remove them.** The same goes for the database: migrations run
while the old code is still serving, so add columns first and remove old ones in a later deploy.

## 2. Run it locally

You only need Docker. No AWS account: LocalStack plays the role of SQS and S3.

```bash
docker compose up --build -d
docker compose exec api node scripts/seed.js 1200
```

Open **http://localhost:8080**.

| What | Command or address |
|---|---|
| Health of web | http://localhost:8080/healthz |
| Health of the api | http://localhost:8080/api/health |
| Worker logs | `docker compose logs -f worker` |
| Stop, keep the notes | `docker compose down` |
| Stop and delete the notes | `docker compose down -v` |

LocalStack keeps files only while its container exists. After `docker compose down`, older exports cannot be downloaded any more.

## 3. Make an export slower

The worker sleeps `EXPORT_ROW_DELAY_MS` for every note. The duration is the number of notes × the delay.

| Notes | `EXPORT_ROW_DELAY_MS` | Duration |
|---|---|---|
| 1200 | 100 (default in compose and in `ecs/worker-taskdef.json`) | about 2 minutes |
| 1200 | 1500 | about 30 minutes |
| any | 0 | seconds |

To change it locally:

```bash
# Git Bash
EXPORT_ROW_DELAY_MS=1500 docker compose up -d worker
```

```powershell
# PowerShell
$env:EXPORT_ROW_DELAY_MS = '1500'; docker compose up -d worker; Remove-Item Env:EXPORT_ROW_DELAY_MS
```

## 4. Simulate a worker deploy

Start an export in the browser. While the page shows "Preparing…", run:

```bash
docker compose restart worker
docker compose logs -f worker
```

The logs show this sequence:

```
SIGTERM received, shutting down
upload aborted
job released
exiting
worker started
job started          <- same jobId, still attempt 1
job done
```

The new worker starts the export again from the beginning and writes to the same S3 key, so there is only one file.

**What if the worker is killed without a warning?** Then nothing releases the job. The heartbeat stops, and SQS
makes the message visible again after at most 300 seconds. Another worker then takes over. Try it with
`docker compose kill worker`, then `docker compose up -d worker`.

## 5. AWS resources checklist

Create everything in one region. NAT gateway, ALB, RDS and Fargate cost money for every hour they exist, so delete them when you are done.

The names below are the ones that the task definitions expect.

### Network

- [ ] VPC, for example `10.0.0.0/16`, with DNS hostnames turned on
- [ ] 6 subnets in 2 availability zones: 2 public, 2 private for the app, 2 private for the database
- [ ] Internet gateway
- [ ] NAT gateway in a public subnet. Private tasks need it to reach Docker Hub, SQS and Secrets Manager
- [ ] Route tables: public → internet gateway, private app → NAT gateway, private database → no internet route
- [ ] Optional: a free S3 gateway endpoint, so uploads do not go through the NAT gateway

### Security groups

| Group | Inbound | Outbound |
|---|---|---|
| `alb` | 80 and 443 from `0.0.0.0/0` | all |
| `web` | 3000 from `alb` | all |
| `api` | 4000 from `alb` and from `web` | all |
| `worker` | nothing | all |
| `rds` | 5432 from `api` and from `worker` | none needed |

### Data and messages

- [ ] RDS PostgreSQL 16 in the database subnets, not publicly accessible, with a database named `notes`
- [ ] SQS standard queue `notes-exports-dlq`
- [ ] SQS standard queue `notes-exports`: visibility timeout 300 seconds, dead-letter queue `notes-exports-dlq`, maximum receives **20**.
      Every release during a deploy counts as a receive, so a low number would move healthy jobs to the dead-letter queue
- [ ] S3 bucket with Block Public Access **on**, and the [lifecycle rules](#7-s3-lifecycle-rules)

### Secrets Manager

- [ ] Docker Hub login: `{"username":"...","password":"<access token>"}`
- [ ] Database URL as plain text: `postgresql://USER:PASSWORD@RDS_ENDPOINT:5432/notes?sslmode=require`.
      Special characters in the password must be URL-encoded

### IAM and logs

- [ ] Roles `notes-execution-role`, `notes-web-task-role`, `notes-api-task-role`, `notes-worker-task-role` ([permissions](#6-iam-permissions))
- [ ] The GitHub OIDC provider and a deploy role
- [ ] Log groups `/ecs/notes-web`, `/ecs/notes-api` and `/ecs/notes-worker`

### Load balancer

- [ ] Target group for web: target type `ip`, HTTP 3000, health check path `/healthz`
- [ ] Target group for api: target type `ip`, HTTP 4000, health check path `/api/health`
- [ ] For both: health check interval 10 seconds, healthy threshold 2, deregistration delay 30 seconds
- [ ] Internet-facing ALB in the public subnets
- [ ] Listener: rule `/api/*` → api target group, default action → web target group.
      HTTP on port 80 is enough for practice. HTTPS needs a domain and a certificate

### First images and task definitions

The services need an image and a task definition before they can start. Do this once in Git Bash:

```bash
export ACCOUNT_ID=... REGION=... S3_BUCKET=... DOCKERHUB_USER=... IMAGE_TAG=first
export DOCKERHUB_SECRET_ARN=... DATABASE_URL_SECRET_ARN=...

docker login
for app in web api; do
  docker build --platform linux/amd64 --build-arg APP_VERSION=first -t "$DOCKERHUB_USER/notes-$app:first" "./$app"
  docker push "$DOCKERHUB_USER/notes-$app:first"
done

for app in web api worker; do ./ecs/render.sh "ecs/$app-taskdef.json" > "$app.rendered.json"; done
```

Create the three task definitions by pasting the rendered files into the ECS console ("Create new task definition with JSON").
The files contain account details, so git ignores them.

### ECS

- [ ] Cluster with a Service Connect namespace, for example `notes`
- [ ] Create the tables: run the task definition `notes-api` once as a task in the app subnets with the `api` security group
      and the command override `npx,prisma,migrate,deploy`. It must stop with exit code 0
- [ ] Service for `api`: 2 tasks, app subnets, api target group, Service Connect **client and server**: port `api`, DNS name `api`, port 4000
- [ ] Service for `web`: 2 tasks, app subnets, web target group, Service Connect **client side only**.
      Create it after `api`, because tasks only know the Service Connect names that existed when they started
- [ ] Service for `worker`: 1 task, app subnets, no load balancer, no Service Connect
- [ ] The [settings for zero downtime](#8-service-settings-for-zero-downtime) on all three

Service Connect adds a proxy container to every `web` and `api` task. If api tasks run out of CPU or memory, give them 512 / 1024.

### GitHub

| Repository **secret** | Value |
|---|---|
| `DOCKERHUB_USERNAME` | Docker Hub user name |
| `DOCKERHUB_TOKEN` | Docker Hub access token with write permission |
| `AWS_DEPLOY_ROLE_ARN` | ARN of the deploy role |

| Repository **variable** | Example |
|---|---|
| `AWS_ACCOUNT_ID` | `123456789012` |
| `AWS_REGION` | `us-east-1` |
| `S3_BUCKET` | `my-notes-exports` |
| `DOCKERHUB_SECRET_ARN` | ARN of the Docker Hub login in Secrets Manager |
| `DATABASE_URL_SECRET_ARN` | ARN of the database URL in Secrets Manager |
| `ECS_WEB_SERVICE`, `ECS_API_SERVICE`, `ECS_WORKER_SERVICE` | Service names |
| `ECS_SUBNETS` | `subnet-aaa,subnet-bbb` (private app subnets, no spaces) |
| `ECS_API_SECURITY_GROUPS` | `sg-aaa` (the `api` group) |
| `ECS_CLUSTER` | Cluster name. **Set this one last:** the workflows are skipped until it exists |

After that, every push to `main` that changes `web/` or `api/` deploys that part.

## 6. IAM permissions

Replace `REGION`, `ACCOUNT_ID`, `BUCKET` and the secret ARNs. The four `notes-…` roles are assumed by `ecs-tasks.amazonaws.com`.

**`notes-execution-role`**: used by ECS itself to start a task. It does not need ECR, because the images come from Docker Hub.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": ["DOCKERHUB_SECRET_ARN", "DATABASE_URL_SECRET_ARN"]
    },
    {
      "Effect": "Allow",
      "Action": ["logs:CreateLogStream", "logs:PutLogEvents"],
      "Resource": "arn:aws:logs:REGION:ACCOUNT_ID:log-group:/ecs/notes-*:*"
    }
  ]
}
```

If the secrets use your own KMS key, also allow `kms:Decrypt` on that key.

**`notes-web-task-role`**: no permissions. The web app never calls AWS.

**`notes-api-task-role`**: `s3:GetObject` is needed because a download link has the permissions of the role that signed it.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": "sqs:SendMessage", "Resource": "arn:aws:sqs:REGION:ACCOUNT_ID:notes-exports" },
    { "Effect": "Allow", "Action": "s3:GetObject", "Resource": "arn:aws:s3:::BUCKET/exports/*" }
  ]
}
```

**`notes-worker-task-role`**: `sqs:SendMessage` is for the sweeper, `s3:AbortMultipartUpload` for cleaning up on SIGTERM.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:ChangeMessageVisibility", "sqs:SendMessage"],
      "Resource": "arn:aws:sqs:REGION:ACCOUNT_ID:notes-exports"
    },
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:AbortMultipartUpload"],
      "Resource": "arn:aws:s3:::BUCKET/exports/*"
    }
  ]
}
```

**GitHub deploy role**: first add the identity provider `https://token.actions.githubusercontent.com` with the audience `sts.amazonaws.com`. Trust policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "Federated": "arn:aws:iam::ACCOUNT_ID:oidc-provider/token.actions.githubusercontent.com" },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": "repo:GITHUB_OWNER/REPOSITORY:ref:refs/heads/main"
        }
      }
    }
  ]
}
```

Permissions:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["ecs:RegisterTaskDefinition", "ecs:DescribeTaskDefinition"],
      "Resource": "*"
    },
    {
      "Effect": "Allow",
      "Action": ["ecs:DescribeServices", "ecs:UpdateService"],
      "Resource": "arn:aws:ecs:REGION:ACCOUNT_ID:service/CLUSTER/*"
    },
    {
      "Effect": "Allow",
      "Action": "ecs:RunTask",
      "Resource": "arn:aws:ecs:REGION:ACCOUNT_ID:task-definition/notes-api:*"
    },
    {
      "Effect": "Allow",
      "Action": "ecs:DescribeTasks",
      "Resource": "arn:aws:ecs:REGION:ACCOUNT_ID:task/CLUSTER/*"
    },
    {
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": [
        "arn:aws:iam::ACCOUNT_ID:role/notes-execution-role",
        "arn:aws:iam::ACCOUNT_ID:role/notes-*-task-role"
      ],
      "Condition": { "StringEquals": { "iam:PassedToService": "ecs-tasks.amazonaws.com" } }
    }
  ]
}
```

## 7. S3 lifecycle rules

| Rule | Scope | Why |
|---|---|---|
| Delete incomplete multipart uploads after 1 day | Whole bucket | A worker that is killed cannot clean up. The leftover parts are invisible but cost money |
| Expire objects after 7 days | Prefix `exports/` | An export is a snapshot. Create a new one instead of keeping old files |

After 7 days a job still says "Done", but its download link returns an S3 error.

## 8. Service settings for zero downtime

| Setting | Value | Why |
|---|---|---|
| Deployment type | Rolling update | Replaces tasks step by step |
| Minimum healthy percent | 100 | ECS never stops an old task before a new one is healthy |
| Maximum percent | 200 | Leaves room to start the new tasks next to the old ones |
| Circuit breaker with rollback | On | If new tasks keep failing, ECS goes back to the last working version |
| Health check grace period | 60 s (web, api) | A starting task is not killed for failing its first health checks |
| Deregistration delay | 30-60 s | Time for running requests to finish. Short is fine: exports are asynchronous, so no request takes long |
| ALB idle timeout | 60 s (default) | Must be shorter than the keep-alive of the apps |
| Keep-alive of web and api | 65 s, already set | If the app closed an idle connection first, the ALB could use it at that moment and return a 502 |
| `stopTimeout` web, api | 30 s, already set | The apps finish running requests after SIGTERM. After 30 s ECS kills them |
| `stopTimeout` worker | 120 s, already set | Time to release the job. Usually it takes less than a second, or up to 20 s when the worker is idle |

What happens when ECS replaces one task:

1. The new task starts and passes the ALB health check.
2. The ALB stops sending new requests to the old task, and waits for the deregistration delay.
3. The old task gets SIGTERM, finishes its work and exits.

## 9. Zero-downtime test plan

Start this in Git Bash before each test and stop it with Ctrl+C afterwards. The summary should say `not 200: 0`.

```bash
./scripts/health-loop.sh http://ALB_DNS_NAME/healthz       # web
./scripts/health-loop.sh http://ALB_DNS_NAME/api/health    # api
```

To redeploy one service without a code change, use "Update service" → "Force new deployment" in the ECS console.
To see the version in the footer change, push a commit instead.

| # | Do this | Expected |
|---|---|---|
| 1 | Redeploy web while you click around | No 5xx in the health loop. The footer shows the new web version |
| 2 | Start an export, then redeploy the api | The page keeps showing "Preparing…" and then "Done", without a warning |
| 3 | Start an export, then redeploy the worker | `/ecs/notes-worker` shows "SIGTERM received", "job released", then "job started" in a new log stream. The job ends with "Done", and S3 has one CSV file for it |
| 4 | Limit the network speed in the browser's developer tools, start a download, then redeploy web and api | The download finishes, because it comes directly from S3 |
| 5 | Push one commit that changes both `web/` and `api/` | Both workflows run and succeed. No 5xx |
| 6 | Push a version of web whose `/healthz` returns status 500 | The new tasks never become healthy. The circuit breaker rolls back and the workflow fails. Users notice nothing. It can take several minutes |
| 7 | Negative test, see below | You see errors |

**Test 4:** 1200 short notes make a file of about 100 KB, which is too fast to interrupt. Seed more notes first, or use a very low speed.

**Test 7** shows what the settings protect you from. Try one at a time, then undo it:

- Set the deregistration delay to 5 seconds and redeploy under load. Requests that take longer than that are at risk.
- Remove the `onShutdown(...)` call from `api/src/worker.js`, set `EXPORT_ROW_DELAY_MS` to 1500 and redeploy the worker during an export.
  Without a handler, Node ignores SIGTERM in a container, so ECS kills the worker after 120 seconds. Nothing releases the job:
  it waits up to 5 more minutes before another worker picks it up, and it counts as a second attempt.

Tests 2 and 3 also work locally with `docker compose restart api` and `docker compose restart worker`. Tests 1, 5 and 6 need
ECS, because Docker Compose stops the old container before it starts the new one.

## 10. Edge cases

| Situation | What happens |
|---|---|
| SQS delivers a message twice | A worker must claim the job in the database first. The second one finds it running or done, and deletes the message |
| The api dies after saving the job, before sending the message | The sweeper in the worker finds jobs that were `pending` for 10 minutes and sends the message again |
| SQS is not reachable | The job becomes `failed`, and the user gets a 503 and can try again |
| The worker dies between "done" and deleting the message | The message comes back, the next worker sees `done` and deletes it |
| The worker is killed during an export | The message comes back within 300 seconds, and another worker starts the job again |
| An export keeps failing or crashing | After 3 attempts the job is `failed`. A deploy does not count as an attempt |
| The same export request arrives twice | Same `Idempotency-Key`, same job. The button is also disabled while an export runs |
| Old frontend and new api, or the other way round | Works, as long as API changes only [add fields](#api-rule-stay-backward-compatible) |
| A page was opened before a web deploy | Its JavaScript files may be gone. The app detects the failed load and reloads the page once |
| A status request fails during a deploy | The page retries quietly and shows a warning only after 5 failures in a row |
