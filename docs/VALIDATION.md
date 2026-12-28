# Validation output

Final automated run on 2026-12-27. Live acceptance is documented in [TESTING.md](TESTING.md).

```text

> orion-workspace@0.1.0 test
> node --test tests/*.test.js

(node:2288428) ExperimentalWarning: SQLite is an experimental feature and might change at any time
(Use `node --trace-warnings ...` to show where the warning was created)
✔ API authentication, cookie login, logout, CORS, CSRF and login throttling (96.276066ms)
✔ project canonicalization, directory pagination beyond 10,000, traversal and symlink boundaries (572.837791ms)
✔ sessions persist turns, enforce single execution, handle structured input, usage, upload and resume (65.059994ms)
✔ stopping and recovery distinguish cancelled, failed and interrupted work (31.238102ms)
✔ program jobs execute with durable output, failure, cancellation, and overlap protection (100.992801ms)
✔ agent jobs expose needs-input and keep transcript/results, scheduler advances exactly once (54.163198ms)
✔ cron timezone and input validation, settings and update gating (16.917726ms)
✔ job partial edits preserve pause state, timezone and timeout (14.855442ms)
✔ isolated test data rejects symlink aliases and duplicate runtimes cannot recover live work (18.971179ms)
✔ file previews reject FIFOs without blocking (16.293589ms)
✔ session deletion blocks a concurrent turn during asynchronous attachment cleanup (37.94959ms)
✔ cancelling a program terminates TERM-ignoring descendants with closed stdio (66.427021ms)
(node:2288434) ExperimentalWarning: SQLite is an experimental feature and might change at any time
(Use `node --trace-warnings ...` to show where the warning was created)
✔ aborted upload retains ownership until cleanup, preventing orphan attachments (120.78732ms)
✔ file preview checks the opened descriptor after an intermediate directory is replaced (17.944508ms)
✔ Codex RPC closing kills remaining group descendants and shares its completion promise (79.293299ms)
(node:2288435) ExperimentalWarning: SQLite is an experimental feature and might change at any time
(Use `node --trace-warnings ...` to show where the warning was created)
✔ setup creates private credentials and preserves them on repeated setup (3.960526ms)
✔ setup fills missing values without replacing existing settings or following an env symlink (1.906712ms)
✔ setup migrates configuration to private home storage when repository permissions are ineffective (2.942014ms)
✔ setup creates new secrets only in private storage when the repository cannot protect files (1.485317ms)
✔ data selection rejects identical paths and symlink aliases, including future directories (1.164163ms)
✔ service arguments require an explicit production cutover and a separate CloudCLI unit (0.357025ms)
✔ service unit uses absolute executables, isolated overrides, and systemd-valid paths with spaces (56.508875ms)
✔ online backup captures committed WAL data while the source remains open (13.646948ms)
✔ updater includes build tools under NODE_ENV=production and restarts only the test service after success (96.133274ms)
✔ updater preserves the previous build and never restarts after install failure (57.128162ms)
✔ updater preserves the previous build and never restarts after build failure (81.504415ms)
✔ provider factory implements exact Map surface (1.462027ms)
✔ Claude cumulative usage subtracts resumed totals including cache and subagents (0.293024ms)
✔ Claude preserves resume, model, effort and bypass questions without duplicated answer (2.176875ms)
✔ Claude errors and default permission denial terminate cleanly (0.91295ms)
✔ Codex maps question answers even when bypass permissions are configured (0.464255ms)
✔ Codex maps approvals and typed MCP elicitation without granting persistent approval (0.431665ms)
✔ pending question can be aborted without user input (0.304073ms)
✔ Codex run resumes exact owned thread and accounts repeated totals once (6.238902ms)
✔ Codex cancellation sends interrupt and closes its process (1.290795ms)
✔ current Codex async choice messages open input cards and continue the same thread (2.159865ms)
✔ simultaneous provider inputs are serialized and queued inputs respect cancellation (0.273553ms)
✔ Codex persists separate parent and subagent counters across resume (4.173259ms)
✔ Codex provider failure and initialization failure close resources (0.88669ms)
✔ Codex discovers all model pages and quota without enumerating sessions (1.664329ms)
✔ Claude model and experimental quota discovery sends no prompt or transcript scan (1.666789ms)
✔ quota availability is factual and percentages keep provider units (0.140711ms)
✔ explicit update is gated, never runs during inspect, and calls only provider updater (0.433075ms)
✔ provider environment excludes application secrets and public details hide reasoning (0.237872ms)
✔ real stdio RPC handles out-of-order replies, server requests, errors, and process exit (64.540248ms)
ℹ tests 45
ℹ suites 0
ℹ pass 45
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 1318.931562

> orion-workspace@0.1.0 build
> vite build

vite v8.4.6 building client environment for production...
transforming...
✓ 1943 modules transformed.
rendering chunks...
computing gzip size...
dist/index.html                   1.00 kB │ gzip:   0.55 kB
dist/assets/index-ClYz2whO.css   58.68 kB │ gzip:  11.73 kB
dist/assets/index-CjPWcVFm.js   456.39 kB │ gzip: 138.67 kB

✓ built in 282ms

> orion-workspace@0.1.0 test:e2e
> playwright test

[WebServer] (node:2288752) ExperimentalWarning: SQLite is an experimental feature and might change at any time
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)

Running 3 tests using 1 worker

(node:2288763) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  1 tests/browser/workspace.spec.js:11:1 › session choices, two browsers, attachments, settings and cancellation (1.6s)
  ✓  2 tests/browser/workspace.spec.js:48:1 › program job creation, execution, output and pause; real project file preview (913ms)
  ✓  3 tests/browser/workspace.spec.js:71:1 › mobile navigation, dashboard, preferences and no horizontal overflow (676ms)

  3 passed (4.0s)
found 0 vulnerabilities

```
