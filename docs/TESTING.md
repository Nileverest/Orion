# Testing and host acceptance

## Compute server production cutover

On **2026-12-29**, the compute server switched from `cloudcli.service` to `orion.service` on **127.0.0.1:3001** with Node **24.14.1**. CloudCLI was inactive and disabled. Orion was active and enabled under the user manager's `default.target` with `Linger=yes`. The host was not rebooted.

- All 55 Node tests and the production build passed. All 10 Playwright scenarios passed in a temporary copy using installed Chrome, controlled providers and port 3101. No live provider turns were run for this cutover.
- Local and tunneled HTTPS health checks identified Orion in production mode. Both returned 401 for anonymous requests to `/api/projects`. Local API key authentication and browser sign-in reached the expected account and dashboard. Chrome rendered the HTTPS sign-in page.
- The compute server playbook in `HostConfigurations/on_prem/compute_server` reported zero changes on preview and on both scoped and full applies. The service PID stayed the same.

## Earlier test service acceptance

Validated on **2026-12-27**, on Steven's Linux host with Node **24.13.1**, Claude Code **2.1.358**, Claude Agent SDK **0.3.358**, and Codex **0.180.0**. The test service was **orion-test.service**, listening on **0.0.0.0:3101**, with host-self health verified at **http://192.168.0.111:3101**. Incoming laptop access was subsequently found blocked by UFW; it requires the LAN firewall allowance in [OPERATIONS.md](OPERATIONS.md#access-from-another-lan-device). Its database and uploads are separate from production under `~/.local/share/orion-test`. The Orion source folder is registered as a test project.

CloudCLI was enabled and running on `0.0.0.0:3001` during these checks. This acceptance run did not perform a cutover or provider upgrade.

## Reproduce the automated checks

```sh
npm ci --include=dev
npx playwright install chromium
npm test
npm run build
npm run test:e2e
npm audit
```

| Check | Observed result | Scope |
|---|---|---|
| Node test suite | 45 passed, zero failures/skips | Real HTTP, SQLite, filesystem and subprocesses; controlled provider protocol fixtures; hosting scripts |
| Production frontend build | Passed | React/Vite production assets served by Express |
| Playwright | 3 scenarios passed | Real browser + backend, isolated provider fixtures, port 3121 |
| Dependency audit | Zero vulnerabilities | Locked installed dependencies |
| Live provider API smoke | Both providers passed | Real Orion HTTP API, installed/authenticated host CLIs, model discovery and separate-process resume |
| Live structured input | Both providers passed | Real choice requests under bypass, returned answers and continued execution |
| Live background subagent | Claude passed | Starts, updates, completion, parent-linked output and final response |
| Real host service/schedule | Passed | systemd restart, persistent project/session/upload, actual cron tick, program output and exit code |

Unit/integration test fixtures create and remove temporary directories. They do not require provider credentials. Browser tests start their own service on **3121**, never use the live test database, and use deterministic injected provider adapters. The production server has no mock-provider switch.

The browser scenarios cover:

1. Login, session creation, a structured choice visible from two independent browsers, closing the first browser, answering from the second, uploading a file, changing effort, reloading a running session, and cancellation.
2. Project text preview; create a paused program job, run it immediately, inspect its output, and retain its paused schedule.
3. A 390×844 mobile viewport, navigation drawer, theme persistence across reload, and no horizontal page overflow.

Screenshots and traces are saved under ignored `test-results/`; traces are retained on failure. Mobile, session, and jobs screenshots were inspected locally. Notification sound is implemented as a short opt-in beep; audible playback on physical mobile devices was not verified and depends on browser audio permissions.

The final automated command output is retained in [VALIDATION.md](VALIDATION.md). A separate browser login to the actual systemd-hosted instance also passed and displayed both real provider catalogs and quotas; its local screenshot is `test-results/host-dashboard.png`.

## Session permissions and queued follow-ups

On **2026-12-28**, an isolated copy passed all 55 Node tests with `npm test`, built with `npm run build`, and passed all 10 Chromium scenarios with `npm run test:e2e`. The temporary browser configuration used port **3101** and separate data. These checks used controlled providers and did not start live Claude or Codex turns.

- Both providers defaulted to bypass for fresh sessions. Explicit approval mode and the scheduled job default were preserved.
- API tests verified ordering after provider completion, reuse of the saved conversation ID, attachment ownership, stale edits, cancellation, failure, restart recovery, and queue removal on session deletion. A simulated transcript write failure rolled back the queue removal. A scheduled job's output excluded its follow-up.
- Chromium verified queueing by keyboard and button, editing with an attachment, deletion, a separate unsent draft, and delivery after answering a question. Two tabs saw the same queue and the editor preserved unsaved text after dispatch. At 320 pixels wide, Stop and Resume queue worked across reload with no horizontal page overflow.

## Session deletion

On **2026-12-28**, an isolated copy passed all 49 Node tests with `npm test`, built with `npm run build`, and passed all seven browser scenarios with `npm run test:e2e`. The temporary Playwright configuration used port **3101**, separate data, and controlled providers.

- The API tests verified that deletion removed the session, transcript events, and attachment metadata. A source file, generated report, uploaded bytes, and another session's attachment survived. Completed job runs retained their output, and a simulated database failure rolled back the deletion without notifying clients.
- Chromium covered confirmation and cancellation, project search filters, dashboard and sidebar deletion, and returning to the project after deleting the open session. The server refused deletion when a turn started after the dialog opened.
- Additional checks covered the session header and long titles at 320, 390, 768 and 1440 pixels. Session rows and dialogs fit without horizontal overflow.

## Conversation response details

On **2026-12-28**, the chronological grouping update passed all 48 tests with `npm test` and built with `npm run build` in an isolated copy. All five Playwright scenarios passed on port **3101** with a temporary configuration, a separate test data directory and controlled providers. The response details scenario checks that activity before, between and after replies expands independently. It also checks keyboard expansion, nested search results, approval while a group is open, follow-up prompts and collapsed history after reload.

Additional Chromium checks covered collapsed and expanded views at 320, 390, 768, 1024 and 1440 pixels with no horizontal page or transcript overflow. A synthetic run of 550 consecutive events spanning two API pages stayed in one bar between the same two assistant messages after reload. These checks used no live provider calls.

## Live provider acceptance

Start the real test service, then run:

```sh
npm run test:live
```

This uses the private API key from `.env`, creates a temporary project, asks each provider to remember a random verification token, closes the turn process, resumes the exact saved provider session in another process, and checks the remembered token. It verifies actual inference, not just an installed/authenticated status flag. Temporary Orion sessions and project records are removed. The host provider may retain its normal native session artifact.

Observed through the systemd service:

```text
PASS claude: discovered 15 models; API turn and separate-process resume; quota available.
PASS codex: discovered 9 models; API turn and separate-process resume; quota available.
PASS live Orion API verification.
```

Separate adapter acceptance exercised actual questions in bypass mode on both providers. Claude's `AskUserQuestion` is forwarded through a PreToolUse hook; current Codex asynchronous message questions are answered into the active turn. Claude background-agent acceptance captured task lifecycle and final parent output. See [PROVIDERS.md](PROVIDERS.md) for protocol details, capability limits and references. Live tests consume the signed-in provider account's usage; provider updates were not executed.

## Real service and recurring-job acceptance

```sh
# Requires the installed test service; deliberately restarts only that service.
npm run test:host
```

This creates a temporary project, idle session, uploaded proof file and enabled minute-based program job. It restarts `orion-test.service`, verifies persisted records and attachment bytes, then waits for a real cron occurrence and checks the recorded output and exit code. It removes its temporary records and files afterward.

```text
PASS systemd restart: project, session and attachment persist; test port remains isolated.
PASS real scheduler: persisted recurring job launched automatically and recorded output/exit code.
```

Host checks confirmed `orion-test.service` **enabled + active**, user linger **yes**, authenticated UI/API accessible from the host itself, and CloudCLI still **active** on 3001. These checks did not establish incoming access from another device; subsequent laptop attempts were explicitly blocked by UFW on port 3101. Boot startup is configured through the enabled user unit and linger; the physical machine was **not rebooted**. A normal service restart was tested. Active provider turns do not continue across a server restart: they become interrupted and can be resumed with another message. Browser closure does not stop them.

The host's repository is on a filesystem that does not enforce Unix modes. Setup now keeps `.env` as a managed symlink to a verified **0600**, user-owned file beneath a **0700** directory at `~/.config/orion/env/`; values were preserved. No credentials are included in this document or command output.

## Review fixes and regressions

On **2026-12-28**, Chromium reproduced a blank Codex session when a `thread/status/changed` event contained a structured status. The browser regression opens a saved Codex session by direct link, reloads it, expands response details, and checks that the status label and raw flags are both accessible. In an isolated copy on port 3101, `npm test` passed all 46 tests, `npm run build` succeeded, and `npm run test:e2e` passed all five scenarios with controlled providers. No live provider turn was started.

Typography was enlarged on **2026-12-27** using a shared rem-based scale: 12px metadata, 14px controls/filter tabs, 16px reading text/project tabs, and distinct larger headings at the default browser size. Independent Chromium review covered dashboard, projects, project sessions/files, jobs, settings, conversations, and the new-session dialog at **320, 390, 768, 1024, and 1440px** widths. No horizontal page overflow or JavaScript errors were observed. Mobile session controls and narrow sidebar branding were adjusted to wrap; dialog actions remain reachable by scrolling. Screenshots are stored locally as `test-results/typography-review-*.png`. The production build and all 45 Node tests passed; the three existing Playwright scenarios also passed after the style update. The service on port 3101 serves the rebuilt stylesheet. Steven confirmed successful laptop login after the earlier LAN troubleshooting.

Independent review records are in [REVIEW-CORE.md](REVIEW-CORE.md), [REVIEW-FINAL.md](REVIEW-FINAL.md), and [ACCEPTANCE-REVIEW.md](ACCEPTANCE-REVIEW.md). The implementation addressed the reported findings, with tests for partial job edits preserving pause/timezone/timeout, full process-group cancellation, exclusive runtime ownership, canonical test-data isolation, session deletion/upload serialization, special-file preview rejection, and checking opened file descriptors after path changes. The final acceptance reviewer reran the existing suite and browser checks successfully.

Actual host installation additionally caught systemd `EnvironmentFile` quoting and hidden-directory attachment download behavior. Both were corrected; service verification checks warnings as well as exit code, and HTTP fixtures now place data beneath a hidden directory to cover the deployed layout.

## Deliberate limits

- Production cutover, rollback with real production data, and an actual provider upgrade remain unexecuted. [OPERATIONS.md](OPERATIONS.md) provides explicit commands and rollback steps.
- Claude quota discovery uses an experimental SDK API and is labelled accordingly; unsupported accounts return unavailable. Codex does not provide billed USD cost. Token usage and subscription quota are distinct.
- Model catalogs come from the installed provider's supported catalog, refreshed on demand and periodically; listed models are not an entitlement guarantee.
- No automatic recovery/replay of partially executed commands after a host crash. Overlapping and missed job occurrences are skipped.
- Project tree entries have no global cap. Text previews remain bounded at 256 KiB, uploads default to 25 MiB per file, and program output keeps the latest 2 MiB. Session transcripts are paginated without a global event cap.
- Cursor/OpenCode, provider transcript discovery, Git hosting integration, voice, community links, registration and external login providers are outside scope. Orion uses `.env` credentials and the host's existing agent authentication.
