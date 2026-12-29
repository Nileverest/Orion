# Architecture

Orion is one Node.js 24 service serving a built React application and an Express API on one port. There is no container dependency or separately exposed provider socket. The host CLI installations and their existing login state provide inference access. Orion owns its projects, session metadata, transcripts, attachments, job definitions, run history, preferences and browser-cookie revocations.

```mermaid
flowchart LR
  Browser[Browser or mobile UI] -->|Cookie + REST / SSE| Server[Orion service]
  Client[External API client] -->|API key + REST / SSE| Server
  Server --> DB[(SQLite WAL)]
  Server --> Files[Local project folders / uploads]
  Server --> Sessions[Session manager]
  Sessions --> Claude[Claude Agent SDK → host Claude CLI]
  Sessions --> Codex[Codex app-server over private stdio]
  Server --> Scheduler[Recurring job scheduler]
  Scheduler --> Sessions
  Scheduler --> Programs[Program process groups]
```

## Persistence and ownership

`server/store.js` stores JSON records keyed by kind and UUID plus an indexed, append-only transcript event table. SQLite WAL supports concurrent readers and durable writes without a separate database server. `PRAGMA user_version` identifies the schema version. Future migrations must preserve existing session resume IDs and event IDs; see the contribution guide. Directory mode is 0700 and database mode is 0600 on a filesystem that supports Unix permissions.

The process acquires exclusive ownership of its data directory before startup recovery or schedule processing. A second runtime cannot open the same workspace for execution. Online SQLite backups use another connection and do not start a runtime. Test mode has a separate port and a separate canonical data path; symlink aliases to the production path are rejected.

Only Orion-created provider IDs are resumed. The application never scans provider transcript directories to discover sessions. Provider-specific usage counters are retained under the private data directory; provider credentials stay in the provider's normal location.

## Session lifecycle

```mermaid
stateDiagram-v2
  [*] --> idle: Create
  idle --> running: Send message
  running --> needs_input: Question or approval
  needs_input --> running: Submit matching request ID
  running --> finished: Provider completes
  running --> failed: Provider error
  running --> cancelled: Stop
  needs_input --> cancelled: Stop
  running --> interrupted: Server restart/shutdown
  needs_input --> interrupted: Server restart/shutdown
  finished --> running: Next message / resume
  failed --> running: Retry with new message
  cancelled --> running: Next message / resume
  interrupted --> running: Next message / resume
```

`SessionManager.start` reserves the session synchronously before launching asynchronous provider work. Another turn on the same session returns 409. Each adapter receives an AbortSignal and callbacks for persisted events, input requests, and its provider resume ID. Input requests stay in durable session state and are routed to their live promise by request ID. Provider adapters serialize simultaneous prompts. Deletion holds a mutation guard through asynchronous attachment cleanup, preventing a new turn or upload from losing its owning session.

The queue endpoint accepts follow-ups while a turn is active, including when it needs input. SQLite stores the ordered queue separately from the transcript and session lists. Edits check the message revision. After a successful provider return, the manager reads the latest queue and starts the next turn with the saved provider session ID. Removing the message from the queue, setting the session to running and recording the prompt and status events commit together before browser notification. A job reports only its own turn.

Automatic delivery belongs to the active turn. Cancellation, failure or restart leaves the remaining messages paused. A separate manual turn does not reactivate a paused queue. Resuming requires the current first message ID.

The browser only observes execution. HTTP/SSE disconnects do not abort providers. On reconnect it refetches the session and replays event pages after its last durable ID. SSE carries invalidations, not the only copy of data. Two browsers see the same pending question; once one answers it, duplicate answers are rejected.

Shutdown cancels owned work, marks it interrupted, and closes provider processes. On restart, stale running/waiting records are marked interrupted and their old pending questions cleared. Conversations remain resumable; in-progress side effects are not automatically retried.

## Provider extension

Adapters live in `server/providers`. `createProviders(config)` returns a Map. Implement `inspect`, `run`, `update`, and `close` using the contract in [CONTRACT.md](CONTRACT.md); register the adapter in the factory. Implementations must emit usage **deltas**, avoid duplicate final text, preserve returned resume IDs, close all owned processes on abort/error, and forward authoritative approval/choice requests.

The UI discovers model and effort options from provider descriptors. A provider's catalog and quota can be unavailable independently of its installed binary. Sources and availability must be described honestly; cached catalog data is not an entitlement guarantee. Provider updates are explicit, env-gated, and blocked during active work. See [PROVIDERS.md](PROVIDERS.md) for the tested protocol paths and account/version limitations.

## Jobs

The scheduler evaluates five-field cron in each job's IANA timezone. It persists the next occurrence before dispatch and permits one active run per job. Overlapping/missed occurrences are skipped rather than queued. This is best-effort local scheduling, not a distributed exactly-once queue. A crash between claiming an occurrence and starting its command can skip that occurrence; Orion does not risk replaying side effects after a crash.

Each agent job creates a new Orion session and links its run to that transcript. Program jobs spawn argv directly in the project directory, capture stdout/stderr, and own a process group. Stop/timeout terminates that group, including descendants ignoring the first termination signal. Output is limited to the latest 2 MiB with an explicit truncation marker. The job timeout includes time waiting for user input.

## Authentication and trust boundary

Orion is a single trusted host-user workspace. API keys grant the same account authority as browser login, including program execution. Credentials are configured in `.env`; setup generates them locally and never prints them. API keys are accepted only in headers. Browser cookies are signed, HttpOnly, SameSite Strict, time limited, password-versioned, and individually revoked on logout. CORS is configurable and never enables credentialed cross-origin cookies. Cookie-authenticated cross-origin mutations are rejected.

The file browser confines resolved paths to the registered project and rejects special files for previews. A registered project and the running agent are not a hostile-code sandbox: bypass mode explicitly grants the provider normal host-user tool access. A program job executes the selected executable directly. Use the existing git CLI through the agent or your host terminal; Orion has no git credential manager or cloud account integration.

## Testing boundaries

Core tests use real HTTP, SQLite, filesystem, cron, and child processes with injected deterministic provider adapters. Provider tests exercise mapping and process/RPC behavior. Browser tests use the real UI/backend and fixture adapters in a separate temporary workspace. Live acceptance uses the installed authenticated providers through the same Orion API. Mock/provider-fixture passes alone do not prove host authentication or live inference. [TESTING.md](TESTING.md) records which paths were actually run.
