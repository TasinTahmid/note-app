# Project: Notes App — ECS zero-downtime deployment learning project

You are helping me build a learning project. The goal is NOT a feature-rich app. The goal is to practice deploying
a 3-tier app on AWS ECS Fargate with ZERO-DOWNTIME deployments, Docker Hub images and GitHub Actions CI/CD,
including a long-running (20–30 min) CSV export that must survive deployments of any service.
Keep the app code simple, clean and well commented.

## How to work with me
- Work in PHASES (listed at the end). After each phase: stop, summarize what you built, list the exact commands
  to run and test it, and explain the key concepts in simple Bangla. Then wait for me to say "next".
- Do NOT create or modify any real AWS resources. I create the AWS infrastructure myself in the console.
  You only write code, Dockerfiles, compose files, ECS task definition templates, GitHub Actions workflows and docs.
- Plain JavaScript (Node 20, CommonJS or ESM — pick one and stay consistent) for the backend. TypeScript for Next.js.
- Ask me before adding any library not listed here.

## Tech stack
- Frontend: Next.js (App Router, TypeScript), SSR, `output: 'standalone'`
- Backend API: Express (Node 20)
- Worker: SAME Express codebase and SAME Docker image, different entrypoint (`node src/worker.js`)
- DB: PostgreSQL 16 + Prisma ORM
- Queue: AWS SQS standard queue + dead-letter queue (LocalStack locally)
- File storage: AWS S3 (LocalStack locally)
- AWS SDK v3: `@aws-sdk/client-sqs`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `@aws-sdk/lib-storage`
- CSV: `csv-stringify` (streaming)
- Registry: Docker Hub. CI/CD: GitHub Actions

## Architecture (what runs where on AWS — for context; I build it)
- Public subnets (2 AZs): ALB, NAT gateway
- Private app subnets (2 AZs): 3 ECS Fargate services → `web` (Next.js), `api` (Express), `worker` (Express worker)
- Private DB subnets: RDS PostgreSQL
- Managed services: SQS (+ DLQ), S3, Secrets Manager, CloudWatch Logs
- ALB listener rules: `/api/*` → api target group, everything else → web target group. Worker has NO load balancer and NO port.
- Next.js server calls the api through ECS Service Connect (`API_INTERNAL_URL`). The browser calls `/api/*` on the same origin.
- Deployment strategy: ECS rolling update, minimumHealthyPercent 100, maximumPercent 200, circuit breaker with rollback.

## Folder structure (create exactly this)
```
notes-app/
├── web/                         # Next.js
│   ├── app/
│   ├── Dockerfile
│   ├── .dockerignore
│   └── package.json
├── api/                         # Express api + worker (one image, two commands)
│   ├── src/
│   │   ├── server.js            # api entrypoint
│   │   ├── worker.js            # worker entrypoint (SQS loop + sweeper)
│   │   ├── routes/              # notes.js, exports.js, health.js
│   │   ├── jobs/exportCsv.js    # CSV export job logic (idempotent)
│   │   ├── jobs/sweeper.js      # re-enqueue stuck jobs (outbox pattern)
│   │   └── lib/                 # config.js, db.js, sqs.js, s3.js, logger.js, shutdown.js
│   ├── prisma/schema.prisma
│   ├── scripts/seed.js          # seed N notes (CLI arg, default 1200) spread over the last 30 days
│   ├── Dockerfile
│   ├── .dockerignore
│   └── package.json
├── proxy/nginx.conf             # LOCAL ONLY: simulates the ALB path routing
├── docker-compose.yml           # LOCAL ONLY
├── ecs/                         # ECS task definition templates (JSON)
│   ├── web-taskdef.json
│   ├── api-taskdef.json
│   └── worker-taskdef.json
├── scripts/
│   ├── health-loop.sh           # curl a URL every 0.2s, print timestamp + status code, count non-200s
│   └── localstack-init.sh       # create SQS queue + DLQ (redrive policy) + S3 bucket in LocalStack
├── .github/workflows/
│   ├── web.yml
│   └── api.yml
└── README.md
```

## Features (keep it minimal)
1. List all notes (home page, server-side rendered)
2. Add a note (title + content)
3. Delete a note
4. Export notes as CSV for a date range — ASYNC (details below)
5. Footer shows `web vX · api vY` (APP_VERSION of each) so I can see which version serves during deploys

## Data model (Prisma)
- `Note`: id (uuid), title, content, createdAt
- `ExportJob`:
  - id (uuid), fromDate, toDate
  - status: `pending` | `processing` | `done` | `failed`
  - idempotencyKey (string, UNIQUE)
  - attempts (int, default 0)
  - heartbeatAt (datetime, nullable) — updated by the worker while processing
  - s3Key (nullable), rowCount (nullable), error (nullable)
  - createdAt, updatedAt

## API endpoints (Express, port 4000)
| Method | Path | Purpose |
|---|---|---|
| GET | /api/health | ALB health check. Returns `{ status: "ok", version }`. Must NOT depend on SQS or S3 (a DB ping is fine). |
| GET | /api/notes | List notes, newest first |
| POST | /api/notes | Create note (validate title/content) |
| DELETE | /api/notes/:id | Delete note |
| POST | /api/exports | Create export job (see below). Returns 202 `{ jobId }` |
| GET | /api/exports/:id | `{ id, status, rowCount, error, createdAt, updatedAt }` |
| GET | /api/exports/:id/download | If `done`: `{ url }` = S3 presigned GET URL (expires 10 min). Otherwise 409 |

API responses must stay BACKWARD COMPATIBLE (old frontend + new api run side by side during rolling deploys):
only add fields, never rename or remove. Document this rule in README.

## Phase 1 of an export: creating the job (`POST /api/exports`)
- Body `{ from, to }` (ISO dates), header `Idempotency-Key: <uuid>` (required, 400 if missing).
- Validate dates (`from <= to`, max range e.g. 1 year).
- If a job with this idempotencyKey already exists → return its `jobId` (202), create nothing new.
- Otherwise: insert ExportJob (`pending`), then `SendMessage` to SQS with body `{ jobId }`, then return 202 `{ jobId }` immediately.
- If SendMessage fails: mark the job `failed` with a clear error and return 503 so the user can retry.
- The HTTP request must NEVER wait for the CSV.

## Phase 2 of an export: the worker (`src/worker.js`)
Main loop:
1. Long-poll SQS: `ReceiveMessage` with `WaitTimeSeconds: 20`, `MaxNumberOfMessages: 1`, `VisibilityTimeout: 300`. One job at a time.
2. Parse `{ jobId }`. Load the job from DB.
   - Not found → delete the message, log a warning.
   - Already `done` → just `DeleteMessage` (duplicate delivery), continue.
   - `failed` → `DeleteMessage`, continue.
3. Set `status: processing`, `attempts + 1`, `heartbeatAt: now`.
4. Start a HEARTBEAT every 60s: `ChangeMessageVisibility` (VisibilityTimeout 300) AND update `heartbeatAt` in DB.
5. Stream notes for the date range from DB in batches of 500 (cursor-based, ordered by createdAt, id),
   pipe through `csv-stringify` (header: id,title,content,createdAt) into an S3 multipart upload
   (`@aws-sdk/lib-storage` `Upload`). Never hold the whole file in memory.
   - S3 key: `exports/{jobId}.csv` (IDEMPOTENT: a re-run overwrites the same key).
6. Finish in THIS ORDER: S3 upload complete → DB `done` + s3Key + rowCount → stop heartbeat → `DeleteMessage`.
   (If the worker dies between DB `done` and `DeleteMessage`, the redelivered message sees `done` and is just deleted.)
7. On error: stop heartbeat, abort the upload. If `attempts >= 3` → status `failed` + error message + `DeleteMessage`.
   Otherwise set status back to `pending` and `ChangeMessageVisibility(0)` so it is retried.
8. SIMULATION KNOB: env `EXPORT_ROW_DELAY_MS` (default 0). When > 0, sleep that many ms per row so I can make
   an export take 2 min or 30 min on purpose.

GRACEFUL SHUTDOWN (critical — this is what makes worker deploys safe):
- On SIGTERM/SIGINT: set `shuttingDown = true`, stop polling immediately.
- If a job is in progress: abort the S3 multipart upload, call `ChangeMessageVisibility` with 0 (message becomes
  visible again right away), set the job back to `pending` and DECREMENT attempts (a deploy is not a failure),
  stop the heartbeat, close Prisma, exit(0). Must finish well within 120 s (the stopTimeout).
- Log every step clearly as structured JSON: "SIGTERM received", "upload aborted", "job released", "exiting".
- The next worker that receives the message restarts the job from the beginning (idempotent).
- If the worker is killed hard (no SIGTERM handling), the heartbeat stops and SQS makes the message visible again
  after at most 300 s. Document this in README.

SWEEPER (outbox pattern, inside the worker process):
- Every 2 minutes (only one worker should act at a time — use a Postgres advisory lock, e.g. `pg_try_advisory_lock`):
  - `pending` jobs whose `updatedAt` is older than 10 minutes → re-send `{ jobId }` to SQS.
  - `processing` jobs whose `heartbeatAt` is older than 10 minutes → set `pending`, re-send to SQS.
- Duplicate messages are harmless because the job is idempotent. Stop the sweeper timer on SIGTERM.

## Phase 3 of an export: status + download
- Status polling: frontend calls `GET /api/exports/:id` every 5 s. Any api task can answer (state is only in RDS).
- Download: `GET /api/exports/:id/download` → presigned GET URL for `exports/{jobId}.csv`, `expiresIn: 600`,
  with `ResponseContentDisposition: attachment; filename="notes-{from}-to-{to}.csv"`.
  The browser downloads DIRECTLY from S3 (no ECS in the path), so deploys cannot affect a running download.

## Express api requirements
- Graceful shutdown on SIGTERM: `server.close()` (stop accepting new connections, let in-flight requests finish),
  then `prisma.$disconnect()`, then exit(0). Force-exit after 25 s as a safety net (stopTimeout is 30 s).
- `server.keepAliveTimeout = 65000` and `server.headersTimeout = 66000` (must be greater than the ALB idle
  timeout of 60 s, otherwise random 502s happen). Add a comment explaining why.
- Structured JSON logs to stdout with APP_VERSION, service name ("api" / "worker") and jobId where relevant.
- Config ONLY from environment variables, validated at startup (fail fast with a clear message):
  `PORT, DATABASE_URL, AWS_REGION, SQS_QUEUE_URL, S3_BUCKET, APP_VERSION, EXPORT_ROW_DELAY_MS,
  AWS_ENDPOINT_URL (local only), S3_PUBLIC_ENDPOINT (local only)`
- Locally (LocalStack): `forcePathStyle: true`, and presigned URLs must be generated against `S3_PUBLIC_ENDPOINT`
  (http://localhost:4566) so the browser on my machine can download them.
  On AWS, those two variables are unset: the SDK uses real endpoints and the ECS task IAM role (no access keys anywhere in code).

## Next.js requirements
- `output: 'standalone'`, run with `node server.js`, `HOSTNAME=0.0.0.0`, `PORT=3000`.
- Home page = Server Component that fetches notes from `API_INTERNAL_URL` (runtime env: `http://api:4000` locally,
  the Service Connect name on ECS) with `cache: 'no-store'`.
- Client components call the browser-relative path `/api/...` (same origin; the ALB / local nginx routes it).
  Do NOT use NEXT_PUBLIC_ env vars for the API URL.
- Health route `/healthz` (route handler, returns 200 + version). Not under `/api` because the ALB sends `/api/*` to the api service.
- Footer: `web vX · api vY` (api version from `/api/health`).
- Export UI:
  - Two date inputs + Export button. On click: generate `crypto.randomUUID()` as the Idempotency-Key, disable the button,
    POST /api/exports. Do not allow a new export while one is active.
  - Save `jobId` in localStorage so a page refresh keeps tracking it.
  - Poll every 5 s. If a poll fails (network error, 502/503), retry silently; show a warning only after 5 consecutive failures.
  - Show status: Queued / Preparing… / Done (Download button) / Failed (message + "Try again").
  - Download: fetch the presigned URL, then `window.location.href = url`. If the URL expired, the button simply gets a new one.
- Version skew handling: if a client-side navigation fails with a ChunkLoadError (old JS chunks missing after a web
  deploy), do a full page reload. Add a short comment explaining why.
- Simple clean styling (plain CSS or Tailwind — your choice, keep it minimal).

## Local environment (docker-compose)
Services:
- `proxy` (nginx, port 8080): `/api/*` → api:4000, everything else → web:3000. This simulates the AWS ALB.
- `web` (build ./web), `api` (build ./api, command `node src/server.js`),
  `worker` (build ./api, SAME image, command `node src/worker.js`)
- `postgres` (16) with a healthcheck
- `localstack` (SERVICES=sqs,s3) + init script creating: the DLQ, the main queue with
  redrive policy `maxReceiveCount: 5` and visibility timeout 300, and the S3 bucket
- `migrate`: one-shot service running `npx prisma migrate deploy`; api and worker depend on it completing successfully
- Set `stop_grace_period` so local `docker compose stop worker` behaves like ECS (SIGTERM, then wait)
I open the app at http://localhost:8080.

## Dockerfiles
- Both multi-stage, `node:20-alpine`, run as a non-root user, with `.dockerignore`.
- api image: install `openssl` (needed by Prisma on alpine), run `prisma generate` during build. The same image must run
  `node src/server.js`, `node src/worker.js` and `npx prisma migrate deploy`.
- web image: copy `.next/standalone`, `.next/static` and `public`.
- Build arg `APP_VERSION` → env `APP_VERSION`.
- Build for `linux/amd64`.
- Use exec-form `CMD ["node", "..."]` so the Node process receives SIGTERM directly (explain this in a comment).

## ECS task definition templates (ecs/*.json)
- Fargate, `awsvpc`, placeholders `<ACCOUNT_ID>`, `<REGION>`, `<DOCKERHUB_USER>`, `<IMAGE_TAG>`.
- Images from Docker Hub with `repositoryCredentials` → a Secrets Manager secret ARN placeholder.
- `DATABASE_URL` via `secrets` (Secrets Manager). Everything else via `environment`.
- `awslogs` driver, log groups `/ecs/notes-web`, `/ecs/notes-api`, `/ecs/notes-worker`.
- Named port mappings: `web` 3000, `api` 4000 (for Service Connect). Worker: no port mappings.
- `stopTimeout`: web 30, api 30, worker 120.
- Separate `executionRoleArn` and `taskRoleArn` placeholders.
- Sizes: web 512 CPU / 1024 MB, api 256 / 512, worker 512 / 1024.

## GitHub Actions
- `web.yml`: on push to main when `web/**` changes. `api.yml`: when `api/**` changes; deploys BOTH api and worker.
- Steps:
  1. checkout
  2. login to Docker Hub (`docker/login-action`, secrets `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN`)
  3. build + push (`docker/build-push-action`), tags: full git SHA and `latest`, build arg `APP_VERSION` = short SHA
  4. AWS credentials via OIDC (`aws-actions/configure-aws-credentials`, role ARN from a secret) — no access keys
  5. api.yml only: run the DB migration as a one-off ECS task (`aws ecs run-task`, command override
     `npx prisma migrate deploy`), wait until it stops, fail the workflow if the exit code is not 0
  6. render task definition with the new image (`aws-actions/amazon-ecs-render-task-definition`)
  7. deploy (`aws-actions/amazon-ecs-deploy-task-definition`) with `wait-for-service-stability: true`
- Cluster, service names, subnets and security groups come from GitHub repository VARIABLES, not hard-coded.

## README.md must include
1. Architecture overview (text diagram) and how the 3 export phases work
2. Run locally: `docker compose up --build`, seed command, URLs, how to watch worker logs
3. Make an export slow on purpose: `EXPORT_ROW_DELAY_MS` + seeding N notes (e.g. 1200 notes × 1500 ms ≈ 30 min)
4. Simulate a worker deploy locally: `docker compose restart worker` during an export → job is released and resumed
5. AWS resources checklist I must create manually: VPC, 6 subnets, IGW, NAT, route tables, security groups with exact rules
   (ALB 80/443 from internet; web 3000 from ALB; api 4000 from ALB and web; RDS 5432 from api and worker; worker no inbound),
   ALB + 2 target groups (target type `ip`, health check paths `/healthz` and `/api/health`) + listener rules,
   ECS cluster with a Service Connect namespace, 3 services, RDS, SQS + DLQ, S3 bucket (Block Public Access ON),
   Secrets Manager secrets, IAM roles, log groups
6. Exact IAM permissions per role:
   - execution role: ECR/Docker Hub secret read, CloudWatch logs, Secrets Manager read for DATABASE_URL
   - api task role: `sqs:SendMessage`, `s3:GetObject` on `exports/*` (for presigning)
   - worker task role: `sqs:ReceiveMessage`, `sqs:DeleteMessage`, `sqs:ChangeMessageVisibility`, `sqs:SendMessage` (sweeper),
     `s3:PutObject`, `s3:AbortMultipartUpload` on `exports/*`
7. S3 lifecycle rules: abort incomplete multipart uploads after 1 day; expire `exports/` objects after 7 days
8. Zero-downtime ECS service settings and WHY each one exists: rolling update 100/200, circuit breaker + rollback,
   health check grace period 60 s, deregistration delay 30–60 s (short is fine because no HTTP request is long-running),
   keepAliveTimeout > ALB idle timeout, stopTimeout values
9. The zero-downtime TEST PLAN:
   - Test 1: redeploy web while browsing + health-loop → no 5xx
   - Test 2: redeploy api while an export is being polled → no errors in polling
   - Test 3: redeploy worker in the middle of a long export → logs show "SIGTERM received" → "job released",
     the new worker resumes, the job ends `done`, only ONE CSV in S3
   - Test 4: redeploy during an S3 download (throttle the browser network) → download unaffected
   - Test 5: deploy all three at once via GitHub Actions
   - Test 6: deploy a broken version (health check fails) → circuit breaker rolls back
   - Test 7 (negative): set deregistration delay to 5 s / disable SIGTERM handling → observe what breaks
10. Edge cases handled and how: duplicate SQS delivery, crash between DB write and SQS send (sweeper),
    double click (Idempotency-Key), old frontend + new api (backward compatibility), Next.js version skew

## Phases
1. Scaffold + Express api (notes CRUD, health, graceful shutdown, keepAlive settings) + Prisma + Postgres + migrate service in compose
2. Next.js frontend (SSR list, add, delete, /healthz, footer versions, ChunkLoadError reload) + nginx proxy in compose
3. Async export: LocalStack (queue + DLQ + bucket), POST /api/exports with Idempotency-Key, worker loop with heartbeat,
   streaming CSV to S3, correct finish order, graceful release on SIGTERM, simulation knob, export UI with polling + download
4. Sweeper (outbox pattern with advisory lock) + retry/failed handling + seed script + health-loop script
5. Production-ready Dockerfiles review + ECS task definition templates + GitHub Actions workflows
6. README with architecture, AWS checklist, IAM, lifecycle rules, settings explanation and the full test plan

Start with Phase 1.
