# Orion API

All endpoints are under `/api`. The same backend serves the web UI. Interactive users sign in with the username and password in `.env`; external clients send `X-API-Key: <ORION_API_KEY>` or `Authorization: Bearer <ORION_API_KEY>`. Keys are never put in URLs. Both forms give the single host account full access. Do not expose credentials to third-party browser code.

The authenticated machine-readable specification is `GET /api/openapi.json`; exact returned object shapes are in [CONTRACT.md](CONTRACT.md). Errors return an appropriate HTTP status and `{ "error": "message" }`. Unknown IDs return 404, conflicting active operations return 409, malformed requests return 400, invalid credentials return 401. Login is rate limited. Maximum JSON body is 1 MiB.

## Example: create a project and run an agent

Set `ORION_API_KEY` in your client environment privately. Use port 3101 for the test instance and 3001 for production. Replace the sample project path with an existing host directory.

```bash
curl http://127.0.0.1:3101/api/projects \
  -H "X-API-Key: $ORION_API_KEY" -H 'Content-Type: application/json' \
  -d '{"name":"My project","path":"/home/steven/projects/example"}'

curl http://127.0.0.1:3101/api/providers \
  -H "X-API-Key: $ORION_API_KEY"

curl http://127.0.0.1:3101/api/sessions \
  -H "X-API-Key: $ORION_API_KEY" -H 'Content-Type: application/json' \
  -d '{"projectId":"PROJECT_UUID","provider":"codex","permissionMode":"bypass","prompt":"Summarize this project."}'
```

Choose `model` and `effort` from the provider response. Omitted fields use provider defaults. New sessions use `permissionMode: "bypass"` when omitted, authorizing host tools without interactive approvals. Pass `"default"` to ask for approval. Scheduled agent jobs still ask for approval when the mode is omitted. Each session retains its own provider resume ID and transcript. Orion never enumerates sessions created elsewhere.

`POST /sessions/:id/messages` accepts `{text,attachmentIds?}` and returns 202 immediately. The process continues after the request/browser disconnects. Poll `GET /sessions/:id` for `running`, `needs_input`, `finished`, `failed`, `cancelled`, or `interrupted`. `POST /sessions/:id/stop` cancels the active turn. A new message resumes the provider conversation; a model/effort/permission change while idle applies to the next turn.

## Queue follow-ups

While the session is `running` or `needs_input`, send `{text,attachmentIds?}` to `POST /sessions/:id/queue`. The response contains the queued message and HTTP 201. Plain `POST /sessions/:id/messages` still returns 409 during a turn. Queuing a message leaves any pending question or approval open.

`GET /sessions/:id` returns `queuedMessages` in delivery order and `queuePaused`. To edit a pending message, send its current `revision`, replacement `text`, and all desired `attachmentIds` to `PATCH /sessions/:id/queue/:messageId`. Omitted attachment IDs clear the attachments. Remove a message with `DELETE /sessions/:id/queue/:messageId`. If the message has already left the queue or the edit revision is stale, refetch after HTTP 409.

Orion starts one follow-up after each successful turn, even if the browser closes. Each prompt enters the transcript when it starts. Stopping a turn, provider failure, or interruption pauses the remaining queue. Review its contents and call `POST /sessions/:id/queue/:messageId/resume` with the first queued ID to continue. If another turn is in progress, delivery waits for it to finish successfully.

## Streaming and replay

`GET /events` is an authenticated SSE stream of named `change` events:

```text
event: change
data: {"entity":"event","id":42,"sessionId":"SESSION_UUID"}
```

These are invalidation notices. Load the actual transcript from `GET /sessions/:id/events?after=0&limit=500`, then continue with `after=<last event id>` until the batch is shorter than the limit. Event IDs increase globally; gaps are normal. The maximum page size is 1000. On every SSE reconnect, refetch session state and events after the last durable ID. A `sync` event signals initial/reconnected state. SSE connections periodically reconnect to recheck auth; API clients can use `fetch` streaming or an SSE library supporting headers. Browser `EventSource` uses the HttpOnly cookie, not a query-string token.

Messages, tool calls/results, subagent/background activity, usage, questions, responses and errors are stored as separate events. Provider detail events retain supported protocol fields for inspection. Events are not silently capped. A server restart marks active execution interrupted; it does not automatically replay commands. Send a new message to resume the retained conversation.

## Structured questions and approvals

When status is `needs_input`, `pendingInput` includes an `id`, `kind`, and either questions with stable IDs/options or a requested tool and its arguments. Return exactly that request ID:

```json
{"requestId":"REQUEST_ID","answers":{"QUESTION_ID":"Selected option"}}
```

Multi-select values may be string arrays; free text is supported. Permission responses use `{"requestId":"REQUEST_ID","decision":"allow"}` or `deny`. A second response to an already answered/stale request returns 409. Questions remain visible to another browser while the server owns the running process. `text` can provide additional context or an unstructured reply where supported by the provider.

## Files

Create a session before uploading. POST multipart data to `/sessions/:id/attachments` with repeated `files` parts (up to 10 files, 25 MiB each by default; configurable). Returned IDs can be included in the next message. Downloads require authentication. Uploaded files are separate from project files and provider adapters receive their host paths.

`DELETE /sessions/:id` permanently removes the session, transcript events, and attachment metadata in one database transaction. Attachment download links stop working. Completed job runs keep their output and have their `sessionId` cleared. Project files, generated artifacts, provider files, and stored uploads remain on disk. This operation does not reclaim upload storage. Active sessions, active job runs, and uploads in progress block deletion with HTTP 409.

Project trees use `GET /projects/:id/files?path=relative/subdir&cursor=0&limit=200`. `nextCursor:null` marks completion. Each directory is loaded independently and has no 10,000-entry cap. Text previews are available through `/projects/:id/file?path=relative/file` up to 256 KiB; `truncated` is explicit. Absolute paths, parent traversal and symlinks escaping the registered root are rejected. Binary previews are rejected; uploads may contain any file type.

## Recurring jobs

```json
{
  "name":"Daily report",
  "projectId":"PROJECT_UUID",
  "kind":"program",
  "cron":"0 9 * * 1-5",
  "timezone":"America/Los_Angeles",
  "enabled":true,
  "command":["python3","scripts/report.py"],
  "timeoutSeconds":3600
}
```

Send this to `POST /jobs`. Agent jobs use `kind:"agent"`, `provider`, `prompt`, and optional model/effort/permissions instead of `command`. A program command is an executable and arguments; shell syntax is not interpreted unless you explicitly choose `bash -lc` or another shell as the command. Programs inherit the host environment with Orion configuration variables removed.

Use `PATCH /jobs/:id` to edit or pause (`enabled:false`), `POST /jobs/:id/run` to launch now, and `GET /jobs/:id/runs` for the latest 200 runs. A run exposes status, timestamps, exit code, error, output and (for agents) `sessionId`. Follow that session for live tool progress and questions. `POST /runs/:id/stop` cancels it. Run output keeps the latest 2 MiB; full agent transcripts remain in session events.

Only one run per job can execute at a time. Due schedules that overlap are skipped, not queued. Missed schedules after downtime are skipped. Five-field cron is evaluated in the configured IANA timezone, including daylight-saving transitions. All persisted timestamps are UTC ISO strings. The scheduler is in the server process and requires the service to be running.

## Models, quota, updates, CORS

Provider information is cached for five minutes and refreshed automatically every 30 minutes; `POST /providers/refresh` forces an immediate check. Model discovery uses the installed provider protocol, and quota availability varies by account/version. Unsupported quota is reported explicitly, never as zero usage. Provider updates require `ORION_ALLOW_PROVIDER_UPDATES=true`, a direct `POST /providers/:id/update`, and no active sessions for that provider. Updates are never automatic.

`ORION_CORS_ORIGINS=*` allows cross-origin API-key clients by default. A comma-separated origin allowlist can restrict browsers. CORS does not replace authentication. Cross-origin browser cookie mutations are rejected and credentialed CORS is not enabled. The UI uses a SameSite Strict, HttpOnly cookie; set `ORION_SECURE_COOKIE=true` when serving through HTTPS. Sign-out persists cookie revocation across server restarts; rotating the configured password or cookie secret invalidates all previously issued cookies.

## Endpoint groups

| Group | Routes |
|---|---|
| Health/auth | `GET /health`, `POST /auth/login`, `GET /auth/me`, `POST /auth/logout` |
| Overview | `GET /dashboard`, `GET /events`, `GET /openapi.json` |
| Projects | `GET/POST /projects`, `DELETE /projects/:id`, `GET /projects/:id/files`, `GET /projects/:id/file` |
| Sessions | `GET/POST /sessions`, `GET/PATCH/DELETE /sessions/:id`, `GET /sessions/:id/events`, `POST /sessions/:id/messages`, `POST /sessions/:id/input`, `POST /sessions/:id/stop` |
| Message queue | `POST /sessions/:id/queue`, `PATCH/DELETE /sessions/:id/queue/:messageId`, `POST /sessions/:id/queue/:messageId/resume` |
| Attachments | `POST /sessions/:id/attachments`, `GET /attachments/:id` |
| Providers | `GET /providers`, `POST /providers/refresh`, `GET /providers/:id/models`, `POST /providers/:id/update` |
| Jobs | `GET/POST /jobs`, `PATCH/DELETE /jobs/:id`, `POST /jobs/:id/run`, `GET /jobs/:id/runs`, `GET /runs/:id`, `POST /runs/:id/stop` |
| Preferences | `GET/PATCH /preferences` |
