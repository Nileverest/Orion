# Independent backend and operations review

Reviewed on 2026-12-27 against `AGENTS.md`, `README.md`, `docs/CONTRACT.md`, `docs/OPERATIONS.md`, the backend modules, and setup/service/update scripts. Provider-specific adapter review and frontend acceptance are separate workstreams. No host services were changed and no live provider work was launched.

The baseline `npm test` completed with **22 passed, 0 failed**. `node scripts/service.mjs print --test` emitted the isolated `orion-test.service` definition with loopback/test-mode overrides. Additional reproductions used temporary directories, fake providers, and an ephemeral loopback HTTP listener. Implementation fixes are being made concurrently by the implementation owner; line numbers below identify the inspected baseline unless a verification update says otherwise.

## Findings

### CORE-1 — P1: A partial job update silently enables a paused job and resets its timezone/timeout

**Location:** `server/app.js:20`, `server/app.js:172` (`jobInput` defaults and `jobInput.partial()` in PATCH).

Zod 4 applies defaults inside the optional fields produced by `.partial()`. Renaming a job therefore supplies `enabled:true`, `timezone:'UTC'`, and `timeoutSeconds:3600` even though those properties were omitted. This can launch a deliberately disabled program or agent and changes both its intended schedule and execution limit.

**Reproduction:** Create a program job with `enabled:false`, `timezone:'America/Los_Angeles'`, and `timeoutSeconds:5`. Send `PATCH /api/jobs/:id` with only `{"name":"renamed only"}`. The response contains `enabled:true`, `timezone:'UTC'`, `timeoutSeconds:3600`, and a non-null `nextRunAt`. Reproduced through the real HTTP route with fake providers.

**Required behavior:** PATCH must preserve every omitted property. Use validation without creation defaults for partial updates, and cover a rename-only update of a disabled job in regression tests.

### CORE-2 — P1: Program cancellation leaves a descendant running after reporting cancellation

**Location:** `server/jobs.js:106`, `server/jobs.js:120` (process-group stop and close handler).

The stop path sends SIGTERM to the group and schedules SIGKILL, but the direct child's `close` handler cancels the escalation timer. A descendant that ignores SIGTERM and has closed inherited stdio survives while the run is reported as cancelled. Timeout and service shutdown share this path; surviving work can continue writing files after the UI says it stopped.

**Reproduction:** Run a Node program that spawns a child with `stdio:'ignore'`; the child installs a SIGTERM handler and keeps an interval running. Save its PID in a temporary file. After the child signals readiness, stop the run. Observed HTTP 200 and run status `cancelled`, while `process.kill(childPid, 0)` still succeeded 3.3 seconds later. The reproduction explicitly killed the remaining child with SIGKILL during cleanup.

**Required behavior:** Complete termination of the owned process group even if its leader exits first. Verify the descendant no longer executes after cancellation and timeout.

### CORE-3 — P1: A second instance mutates the active instance's state before failing to bind

**Location:** `server/index.js:7`, `server/app.js:34`, `server/store.js:63` (create/recover occurs before listen), and scheduler startup in `server/app.js:215`.

There is no exclusive runtime owner for a data directory. `createApp` immediately runs recovery, marking live sessions/runs from another process interrupted, and starts its own scheduler before the listener detects EADDRINUSE. Two different listener ports against one data directory also allow two independent schedulers and managers.

**Reproduction:** Start a fake-provider session whose turn waits for cancellation. Construct a second runtime with the same data directory and attempt to listen on the first runtime's port. Observed `EADDRINUSE`, first runtime `sessions.active.has(id) === true`, and persisted session status `interrupted`. The first process is still doing the work, but its durable status and pending-input state have been overwritten.

**Required behavior:** Acquire exclusive data-directory runtime ownership before recovery, scheduling, or provider work. A rejected duplicate must leave durable records untouched, including when configured with a different port. Release ownership only after workers and database close.

### CORE-4 — P1: Test-mode data isolation accepts symlink aliases of production

**Location:** `server/config.js:29`, `scripts/setup.mjs:26` (baseline lexical path comparisons).

Both runtime configuration and operational selection compare normalized path strings without resolving symlinks. A test data path that is a symlink to production passes validation and opens the production SQLite database and uploads directory. This violates the explicit test-isolation requirement.

**Reproduction:** Create temporary `production/` and `test-alias -> production/`. Set production and test data environment variables to those respective paths, with test mode enabled. Both `loadConfig` and `selectedDataDirectory(env,true)` succeed, and `realpath(selectedDirectory)` equals the production directory. No real production data was touched.

**Required behavior:** Compare canonical paths, including existing symlinked ancestors when the final directory does not exist yet, in runtime and operational scripts.

### CORE-5 — P1: Session deletion can race a new turn and remove its durable owner

**Location:** `server/app.js:127` (baseline DELETE session handler), especially the await at `server/app.js:132`.

The handler checks `sessions.active`, then awaits attachment unlinking before deleting the session. During that await another request can start a turn. Deletion subsequently removes the session and transcript while the worker is still active. API lookups and stop now return 404; provider emissions can fail because the Session record no longer exists. Uploads can likewise overlap deletion because their session existence check occurs before streamed upload completion.

**Reproduction:** Create an idle session and attachment. Pause the attachment `fs.rm` Promise to expose the real asynchronous boundary, send DELETE, then concurrently send a `wait` message and release unlinking. Observed message HTTP 202, delete HTTP 200, `sessions.active.has(id) === true`, and `store.get('sessions',id) === null`. The fixture directly stopped its worker during cleanup.

**Required behavior:** Serialize deletion against new turns and uploads before the first await; new work must reject while deletion is pending. Check the upload/delete race separately because uploads persist after an asynchronous multipart transfer.

### CORE-6 — P2: Previewing a FIFO blocks before the regular-file check

**Location:** `server/files.js:36` (`fs.open(target,'r')` before `handle.stat().isFile()`).

A FIFO is listed as a file and the preview endpoint opens it in blocking read mode. With no writer, the open never completes and the intended 400 check is never reached. Several requests can occupy the default libuv worker pool, delaying unrelated file operations and uploads.

**Reproduction:** Create `mkfifo project/pipe` in a temporary registered project. Request `/api/projects/:id/file?path=pipe`. The request remained pending after 300 ms. Opening the FIFO's write end released it, after which the endpoint returned 400 `Path is not a regular file`. Cleanup opened and closed the write end so no blocked worker remained.

**Required behavior:** Reject non-regular files before blocking open, retain the descriptor type check, and use appropriate nonblocking/no-follow safeguards for replacement races.

## Verification limits

The baseline passing suite did not cover these six cases. No systemd service installation, production cutover, updater dependency replacement, or live provider invocation was performed in this review. Authentication, download gating, durable events, cron advancement, input handling, and ordinary cancellation were exercised by the existing unit/integration suite; this does not establish live provider or browser acceptance.
