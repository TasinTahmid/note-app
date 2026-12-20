# Progress

The full specification is in [docs/PROJECT_SPEC.md](docs/PROJECT_SPEC.md).

## Phases

- [x] **Phase 1:** Scaffold + Express api (notes CRUD, health, graceful shutdown, keepAlive settings) + Prisma + Postgres + migrate service in compose
- [x] **Phase 2:** Next.js frontend (SSR list, add, delete, /healthz, footer versions, ChunkLoadError reload) + nginx proxy in compose
- [ ] **Phase 3:** Async export: LocalStack, `POST /api/exports` with Idempotency-Key, worker with heartbeat, streaming CSV to S3, graceful release, simulation knob, export UI
- [ ] **Phase 4:** Sweeper + retry/failed handling + seed script + health-loop script
- [ ] **Phase 5:** Dockerfiles review + ECS task definition templates + GitHub Actions workflows
- [ ] **Phase 6:** README with architecture, AWS checklist, IAM, lifecycle rules, settings explanation and the full test plan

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

## Proposed changes to the spec (not approved yet)

Found while reviewing the spec. Until they are approved, the spec applies as written.

| Phase | Problem | Proposed change |
|---|---|---|
| All | Node 20 reached end of life in April 2026 | Use Node 24 |
| 2 | Next.js closes idle connections after 5 s, but the ALB keeps them for 60 s, which can cause random 502s | Set `KEEP_ALIVE_TIMEOUT=65000` for web |
| 3 | Newer LocalStack images need an auth token | Pin `4.12`, after checking that it runs without a token |
| 3 | On SIGTERM the message is released before the job is `pending`, so the old worker can overwrite the new worker's status | Stop upload and heartbeat, set `pending` and `attempts - 1`, then visibility 0, then exit |
| 3 | A duplicate message for a `processing` job can make two workers run it | Claim jobs with an atomic update and a new `workerId` column; delete the duplicate if the heartbeat is fresh |
| 3 | Every release during a deploy counts as a receive, so `maxReceiveCount: 5` can send good messages to the DLQ | Raise it to 20 |
| 3 | A running long poll can delay shutdown by up to 20 s | Abort the poll on SIGTERM |
| 3 | The export could miss notes created during the `to` day | Include the whole `to` day |
| 3, 4 | A worker that keeps crashing never reaches the error handler, so the job is retried forever | Mark the job `failed` at claim time and in the sweeper when `attempts >= 3` |
| 4 | The sweeper re-sends waiting jobs every 2 minutes | Update `updatedAt` on each re-send |
| 4 | With Prisma's connection pool, lock and unlock can use different connections | Use `pg_try_advisory_xact_lock` inside a transaction |
| 5 | The migration runs before the new task definition exists, so it would use the old image | Render, register, migrate, then deploy |
| 6 | The GitHub OIDC role's permissions are missing, and the execution role does not need ECR | Document the OIDC role (`ecs:RunTask`, `iam:PassRole` and others) and drop ECR |
