# Independent final review

Reviewed on 2026-12-27 against `AGENTS.md`, `README.md`, `docs/CONTRACT.md`, `docs/REVIEW-CORE.md`, the complete server implementation and provider adapters, the automated tests, and the frontend session/input/job flows. This review did not modify implementation files.

**Initial verdict: changes required.** The review reproduced one P1 process-lifecycle defect and two P2 ownership/containment defects. Implementation work was concurrent; verification updates below distinguish the initial findings from their final disposition.

## Verification performed

- `npm test`: **40 passed, 0 failed, 0 skipped** on the initial reviewed tree.
- Reviewed authentication gates, cookie revocation, API-key CORS behavior, durable event ordering, session resume/model selection, provider request serialization, scheduler advancement, program cancellation, and runtime data-directory ownership.
- Reproduced the new findings with fake executable/provider or HTTP fixtures and disposable directories. HTTP fixtures listened on ephemeral loopback ports. No request was sent to the existing Orion service on 3101 or CloudCLI on 3001.
- No live provider turn, provider update, service installation, production data access, commit, or push was performed. Browser/build and host-operation acceptance belong to the other validation workstreams and are not implied by this review.

## Earlier core findings

| Finding | Reviewed disposition |
| --- | --- |
| CORE-1, PATCH resets job fields | Fixed: PATCH explicitly removes creation defaults; regression passes. |
| CORE-2, program cancellation leaves descendants | Fixed for program jobs: the close path kills the owned group after the leader exits; regression passes. A separate equivalent defect remained in Codex RPC cleanup, FINAL-1. |
| CORE-3, duplicate runtime recovers live work | Fixed for ordinary duplicate startup: the canonical data directory is locked before recovery; regression passes. |
| CORE-4, test data aliases production | Fixed: runtime/setup canonicalize existing ancestors and symlinks; regressions pass. |
| CORE-5, deletion races new work | Turn/deletion serialization is fixed and its regression passes. Interrupted attachment completion still races deletion, FINAL-2. |
| CORE-6, preview blocks on FIFO | Fixed: regular-file checks plus nonblocking/no-follow open; FIFO regression passes. Intermediate-directory replacement remains a separate containment issue, FINAL-3. |

## FINAL-1 — P1: Codex cleanup reports completion while an owned descendant still executes

**Initial location:** `server/providers/rpc.js:65`, especially the SIGTERM/escalation/exit handling at lines 75–79. `server/providers/codex.js:277` awaits this cleanup before returning the run to the session manager.

`CodexRpc.close()` sent SIGTERM to the process group, then cancelled its SIGKILL timer as soon as the direct app-server process exited. A descendant that ignores SIGTERM and closes inherited stdio therefore survived the provider connection. This is the same failure pattern fixed for ordinary program jobs in CORE-2. The session could be reported cancelled/finished, the provider considered idle, and the runtime lock released while descendant work continued to modify files.

**Reproduction:** Construct `CodexRpc` using a temporary Node executable fixture. Its parent spawns an ordinary child with `stdio:'ignore'`; the child handles SIGTERM and writes a heartbeat every 20 ms. Wait for readiness, call `rpc.close()`, and compare heartbeat contents 1.7 seconds later. Observed `{rpcClosed:true, leaderExited:true, descendantStillWriting:true}`. The review killed its remaining fixture child with SIGKILL and removed all temporary files.

**Required behavior:** Complete process-group termination even if the leader exits first or has already exited. Concurrent `close()` callers should await the same cleanup promise. Add a real subprocess regression that detects continuing descendant activity, rather than checking only a fake RPC `closed` flag.

## FINAL-2 — P2: An aborted upload can persist an attachment after its session is deleted

**Initial location:** `server/app.js:179`–`server/app.js:193`, specifically releasing `uploading` on response `close` before the final asynchronous upload handler finishes.

The deletion guard tracks the HTTP response lifetime. A client disconnect closes that response while post-upload processing may still be awaiting `fs.chmod`. Deletion then sees no upload, removes the session, and returns success. The pending upload handler subsequently writes an attachment record without rechecking session ownership. Its file and metadata survive as an orphan, contradicting the delete behavior and allowing repeated interrupted uploads to accumulate retained data.

**Reproduction:** In a temporary HTTP fixture, pause only the upload's `fs.chmod` call after multipart parsing; abort the client's fetch; allow the server's response-close event to run; DELETE the session; then release chmod. Observed `{deletionStatus:200, sessionExists:false, orphanAttachments:1, remainingFiles:1}`. The fixture used no real user attachment and was removed afterward.

**Required behavior:** Hold the upload/deletion exclusion until multipart parsing and all asynchronous commit/cleanup work settle, regardless of disconnect. On abort or failure, remove staged files and do not commit attachment records for a missing/deleting session. Test abort during post-upload processing as well as deletion during streamed multipart input.

## FINAL-3 — P2: Replacing an intermediate directory bypasses preview containment

**Initial location:** `server/files.js:13`–`server/files.js:21` (canonical-path check) and `server/files.js:35`–`server/files.js:43` (later pathname open/read). `listFiles` similarly uses the checked path in a later pathname operation.

The path is resolved and checked, but then opened again by name. `O_NOFOLLOW` protects only the final component. If a project subdirectory is replaced with an outside-pointing symlink between the check and the open, the descriptor can refer to a regular file outside the project and the endpoint returns its contents. A concurrently running agent or other filesystem writer can trigger this boundary violation; the ordinary static-symlink test does not cover replacement races.

**Reproduction:** Create temporary `project/nested/note.txt` and sibling `outside/note.txt`. Intercept the call to `fs.open` after path checking, rename `nested` aside and replace it with a symlink to `outside`, then perform the original open. `previewFile({path:project}, 'nested/note.txt')` returned the outside sentinel. Cleanup restored the filesystem API and removed the entire temporary tree.

**Required behavior:** Validate containment of the actual opened descriptor before reading, or use an equivalent descriptor-based traversal that cannot follow a replaced intermediate component. Apply the same boundary model to directory enumeration. Add a deterministic replacement-race regression using temporary paths.

## Final verification updates

Implementation-owner update: all three findings were corrected. `tests/lifecycle.test.js` covers provider-group cleanup, aborted-upload ownership through cleanup, and containment of the opened preview descriptor. The later independent [acceptance review](ACCEPTANCE-REVIEW.md) reran the existing regression suite and browser scenarios successfully. Final recorded output is in [VALIDATION.md](VALIDATION.md); real host/provider results and remaining limits are in [TESTING.md](TESTING.md).
