# Progress

The full specification is in [docs/PROJECT_SPEC.md](docs/PROJECT_SPEC.md).

## Phases

- [x] **Phase 1:** Scaffold + Express api (notes CRUD, health, graceful shutdown, keepAlive settings) + Prisma + Postgres + migrate service in compose
- [x] **Phase 2:** Next.js frontend (SSR list, add, delete, /healthz, footer versions, ChunkLoadError reload) + nginx proxy in compose
- [x] **Phase 3:** Async export: LocalStack, `POST /api/exports` with Idempotency-Key, worker with heartbeat, streaming CSV to S3, graceful release, simulation knob, export UI
- [x] **Phase 4:** Sweeper + retry/failed handling + seed script + health-loop script
- [x] **Phase 5:** Dockerfiles review + ECS task definition templates + GitHub Actions workflows
- [x] **Phase 6:** README with architecture, AWS checklist, IAM, lifecycle rules, settings explanation and the full test plan

## Phase 1 notes

### What was built

- Express 5 api in `api/` (plain JavaScript, ESM): list, create and delete notes, plus `/api/health`.
- Prisma 6 schema with the `Note` model and its first migration.
- JSON logs to stdout with `APP_VERSION`, and config validated at startup.
- Graceful shutdown on SIGTERM/SIGINT, with a forced exit after 25 s. `keepAliveTimeout` is 65 s and `headersTimeout` is 66 s.
- Multi-stage Dockerfile that runs as the non-root `node` user.
- `docker-compose.yml` with `postgres`, a one-shot `migrate` service and `api`.

### Test commands (PowerShell)

```powershell
docker compose up --build -d
docker compose ps -a    # migrate should show "Exited (0)"

Invoke-RestMethod http://localhost:8080/api/health
$note = Invoke-RestMethod http://localhost:8080/api/notes -Method Post -ContentType 'application/json' -Body '{"title":"Test","content":"Hello"}'
Invoke-RestMethod http://localhost:8080/api/notes
Invoke-RestMethod "http://localhost:8080/api/notes/$($note.id)" -Method Delete

# Graceful shutdown: the logs should go from "SIGTERM received" to "exiting"
docker compose stop api
docker compose logs api --tail 5
docker compose start api
```

Tested on 2026-12-19 in separate throwaway containers: image build, migration, CRUD, validation errors,
startup failure without `DATABASE_URL`, and SIGTERM during an in-flight request (it finished with 201, then exit 0).

### Decisions

- The health check does not ping the database, so a short database outage cannot make ECS replace every api task at once.
- The api connects to the database before it starts listening, so a task with a wrong `DATABASE_URL` never becomes healthy.
- Port 4000 was published only during Phase 1. Since Phase 2 the api is reached through nginx on port 8080.
- The root folder is named `note-app`, not `notes-app` as in the spec. The compose project name is `notes-app`; keep it, because changing it would start a new, empty database volume.

## Phase 2 notes

### What was built

- Finished the Phase 1 leftovers: `api/scripts/.gitkeep`, the service name in every log line, and `src/lib/shutdown.js`.
- Next.js 16 app in `web/`: server-rendered note list, add form, delete buttons, `/healthz`, and a footer with both versions.
- A full page reload after a ChunkLoadError.
- nginx proxy on port 8080 that plays the role of the ALB: `/api/*` goes to the api, everything else to web.

### Test commands (PowerShell)

```powershell
docker compose up --build -d
docker compose ps -a

Invoke-RestMethod http://localhost:8080/healthz
Invoke-RestMethod http://localhost:8080/api/health

# See a new version in the footer
$env:APP_VERSION = 'v2'; docker compose up --build -d; Remove-Item Env:APP_VERSION
```

Then open http://localhost:8080 to add and delete notes.

Tested on 2026-12-20 in a separate compose project, with a headless browser: add, validation message, delete, and the chunk error reload.
Also tested: the page while the api is down, replacing the web container behind nginx, and SIGTERM during an in-flight request for both api and web.

### Decisions

- The page still renders when the api is down. It shows a message and "api unavailable" instead of a 500.
- `/healthz` does not call the api, so an api outage cannot make ECS replace healthy web tasks.
- The chunk error reload runs at most once every 30 s, so a file that is really missing cannot cause a reload loop.
- nginx looks up container addresses again every second, so it keeps working when a container is replaced.
- TypeScript stays on 5.x. Version 7 is new and was not tried with Next.js.
- Next.js exits with code 143 after a graceful SIGTERM. That is normal: 128 + 15 (SIGTERM).

## Phase 3 notes

### What was built

- LocalStack 4.12 in compose. `scripts/localstack-init.sh` creates the queue, the dead-letter queue and the bucket.
- `ExportJob` model and migration, and the three `/api/exports` endpoints with `Idempotency-Key`.
- `api/src/worker.js`: long polling, job claim, heartbeat every 60 s, retries, and release on SIGTERM.
- `api/src/jobs/exportCsv.js`: streams notes in batches of 500 through `csv-stringify` into a multipart S3 upload.
- Export panel in the web app: status polling, download, "Try again", and tracking that survives a page refresh.

### Test commands (PowerShell)

```powershell
docker compose up --build -d
docker compose exec api node scripts/seed.js 1200
docker compose logs -f worker
```

Open http://localhost:8080 and click Export. It takes about 2 minutes. While the page shows "Preparing…", run in a second terminal:

```powershell
docker compose restart worker
```

The logs should show "SIGTERM received", "upload aborted", "job released", "exiting", and then "job started" again with attempt 1.

Tested on 2026-12-20 in a separate compose project:

- Validation, five parallel requests with the same key, CSV content (Bangla, quotes, line breaks, end of the `to` day).
- SIGTERM during a 30 MB upload: the second worker finished the job, one file, no leftover upload parts.
- Heartbeat, duplicate message during a run, hard kill, crash loop, S3 errors, queue unavailable (503).
- The whole export flow in a headless browser, including a page refresh and an api restart while polling.

The hard kill test moved `heartbeatAt` back by hand and sent a new message, instead of waiting 5 minutes. A full 20-30 minute export was not run.

### Decisions

- On SIGTERM the worker updates the database before it makes the message visible again. The other way round, it could overwrite the status set by the next worker.
- A worker claims a job with one atomic update. It can take a `processing` job only when the heartbeat is older than 3 minutes. `attempts` shows which claim is current, so no extra column was needed.
- An idle worker finishes its last long poll on SIGTERM (up to 20 s). Cutting the poll off made LocalStack hand a message to the closed connection, and the message then stayed hidden for 5 minutes.
- A job whose worker died three times is marked `failed` when it is picked up again.
- Dates are UTC, and the whole `to` day is included.
- The CSV starts with a byte order mark, so Excel shows Bangla text correctly.

### Known limits

- The home page loads every note. With 3000 notes of 10 KB each it was 63 MB and very slow. 1200 short notes were fine (0.8 MB).

## Phase 4 notes

### What was built

- `api/src/jobs/sweeper.js`, started by the worker: every 2 minutes it queues stuck jobs again and fails jobs without attempts left.
- `api/scripts/seed.js`: adds N notes spread over the last 30 days.
- `scripts/health-loop.sh`: requests a URL every 0.2 s and counts everything that is not 200.

### Test commands

```powershell
docker compose exec api node scripts/seed.js 1200
```

The health loop is a bash script. On Windows, run it in Git Bash:

```bash
./scripts/health-loop.sh http://localhost:8080/api/health
```

To see the sweeper work, create a job without a message. It is queued again within about 2 minutes:

```powershell
docker compose exec postgres psql -U notes -d notes -c "insert into \"ExportJob\"(id, \"fromDate\", \"toDate\", \"idempotencyKey\", \"updatedAt\") values ('demo', current_date, current_date, 'demo', now() - interval '1 day')"
docker compose logs -f worker
```

Tested on 2026-12-20: a lost message, a dead worker, a job without attempts left, a job too young to sweep, and a lock held by another session.

### Decisions

- The sweeper marks jobs in a short transaction and sends the messages after it, so a slow queue never holds the lock.

### Known limits

- `npm audit` reports 4 high findings in `api`, all inside the Prisma command line tool. That tool does not handle user requests. The fix is Prisma 7, a breaking change, so it was not applied.

## Phase 5 notes

### What was built

- Task definition templates for web, api and worker in `ecs/`.
- `.github/workflows/web.yml` and `api.yml`. The second one migrates the database, then deploys the api and the worker.
- Dockerfile review: both pass `docker build --check`, so nothing changed apart from Node 24 and the web keep-alive.

### Test commands (Git Bash, from the project root)

```bash
docker run --rm -v "/$(pwd -W):/repo:ro" -w //repo rhysd/actionlint:latest
```

Tested on 2026-12-20: workflow lint, shell script lint, AWS CLI parameter validation of all three task definitions,
and the success and failure paths of `migrate.sh` against a fake `aws` command.
**Not tested:** the workflows and task definitions on real GitHub and AWS, because those resources do not exist yet.

### Decisions

- Two small scripts were added to the folder structure: `ecs/render.sh` fills in the placeholders, and `ecs/migrate.sh` runs the migration task.
- `<DOCKERHUB_SECRET_ARN>`, `<DATABASE_URL_SECRET_ARN>` and `<S3_BUCKET>` are extra placeholders. All values come from GitHub variables, so nothing is hard-coded.
- The workflows also run when their own task definition or workflow file changes, and can be started by hand.
- The deploy job is skipped until the variable `ECS_CLUSTER` is set, so pushing to `main` does not fail before the AWS setup.

## Phase 6 notes

### What was built

- `README.md`: architecture, local setup, AWS checklist, IAM policies, lifecycle rules, service settings with reasons, test plan and edge cases.

### What was checked

- Every JSON block parses, every internal link works, and the commands that render the task definitions run.
- A worker killed without SIGTERM: another worker took the job over in real time, within the documented 300 seconds.
- A Node process without a SIGTERM handler keeps running in a container, as the negative test says.
- **Not checked:** the AWS steps, IAM policies and test plan on a real AWS account.

### Next

The code is complete. What is left is manual: create the AWS resources from the checklist in the README, then run the test plan.

## Approved changes to the spec

Found while reviewing the spec and approved on 2026-12-20. They replace what the spec says.

| Phase | Problem | Change |
|---|---|---|
| All | Node 20 reached end of life in April 2026, and AWS SDK versions published after the first week of January 2027 need Node 22 or newer | Use Node 24 |
| Web | Next.js closes idle connections after 5 s, but the ALB keeps them for 60 s, which can cause random 502s | Set `KEEP_ALIVE_TIMEOUT=65000` for web |
| 3 | Every release during a deploy counts as a receive, so `maxReceiveCount: 5` can send good messages to the DLQ | Raise it to 20 |
| 3 | `crypto.randomUUID()` does not exist on plain http sites other than localhost, so Export would break on an ALB without a certificate | Build the UUID with `crypto.getRandomValues` there |
| 3 | A 20-30 minute export is not needed for now | Local default `EXPORT_ROW_DELAY_MS=100`: 1200 notes take about 2 minutes |
| 4 | The sweeper could re-send a job that keeps crashing its worker | Mark it `failed` in the sweeper too when `attempts >= 3` |
| 4 | The sweeper re-sends waiting jobs every 2 minutes | Update `updatedAt` on each re-send |
| 4 | With Prisma's connection pool, lock and unlock can use different connections | Use `pg_try_advisory_xact_lock` inside a transaction |
| 5 | The migration runs before the new task definition exists, so it would use the old image | Render, register, migrate, then deploy |
| 6 | The GitHub OIDC role's permissions are missing, and the execution role does not need ECR | Document the OIDC role (`ecs:RunTask`, `iam:PassRole` and others) and drop ECR |
