# Notes App

A learning project for zero-downtime deployments on AWS ECS Fargate. The app stays simple on purpose.

- Full specification: `docs/PROJECT_SPEC.md`. Do not edit it.
- Current status, decisions and open items: `PROGRESS.md`.

## When the user says "next"

1. Read `PROGRESS.md` and `docs/PROJECT_SPEC.md`.
2. Finish any open items left from earlier phases.
3. Build the first unchecked phase, and only that phase.
4. Run it and test it.
5. Update `PROGRESS.md`: tick the phase, then add a short summary, the test commands and any decisions or deviations.
6. Stop. Summarize what was built, list the commands to run and test it, and explain the key concepts in simple Bangla. Wait for the next "next".

## Rules

- Never create or change real AWS resources. Only write code, config, templates and docs.
- Do not commit or push unless the user asks.
- Ask before adding a library that the spec does not list.
- Items under "Proposed changes to the spec" in `PROGRESS.md` need the user's approval before they are applied.
- Backend: plain JavaScript with ES modules. Frontend: TypeScript.
- API responses stay backward compatible: add fields, never rename or remove them.
- Never run `docker compose down -v` without asking. It deletes the local database.
- Write to the user in simple Bangla, in Bangla script. Code, comments and docs are in English.
