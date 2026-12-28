# Independent acceptance review

Reviewed 2026-12-27 on Linux with Node.js **24.13.1**, against `AGENTS.md`, `docs/CONTRACT.md`, `docs/REVIEW-CORE.md`, `docs/REVIEW-FINAL.md`, and the current backend, provider, client, and regression-test implementation.

**Verdict: existing automated acceptance checks pass.** No unresolved failure was observed in the reviewed functional flows. This review used the existing regression suite and ordinary code review; it did not construct additional adversarial cases.

## Evidence

| Check | Result and scope |
| --- | --- |
| `npm test` | **45 passed, 0 failed, 0 skipped**. API/session/job flows, persistence, pagination beyond 10,000 entries, controlled provider protocol fixtures, lifecycle regressions, and temporary-file operational tests. |
| `npm run build` | **Passed**, 1,943 modules transformed; production frontend generated. |
| `npm run test:e2e` | **3 passed**. Browser login, structured choices across two browsers, attachments, settings, reload and cancellation; program job execution/output/pause and text preview; mobile navigation, theme persistence, and horizontal overflow checks. |

These checks were rerun after the project-removal wording correction and the service `EnvironmentFile`/test-host changes. Browser tests used fake providers and disposable data on loopback port **3121**; API fixtures used ephemeral loopback ports. This reviewer did not access services on 3101 or 3001, run live provider turns or updates, change host services, or commit/push work.

## Contract and review findings

The reviewed implementation provides the documented authenticated REST routes and SSE invalidations; SQLite writes precede change notifications. The client refetches durable state after reconnect, paginates transcripts, supports model/effort/permission selection and structured input, and replaces streamed text with the final assistant message. Program jobs use executable/argument arrays; agent jobs retain linked sessions and input state.

Existing regressions pass for CORE-1 through CORE-6: partial job updates, program descendant termination, runtime ownership, canonical test-data isolation, session deletion exclusion, and nonblocking FIFO rejection. The three final-review regressions also pass: shared Codex cleanup completion terminates remaining descendants; aborted uploads retain ownership through cleanup; and preview validates the opened descriptor after intermediate-directory replacement. Directory enumeration uses the same Linux descriptor containment helper, although the existing replacement regression specifically exercises preview.

Project deletion intentionally requires removing all linked sessions and job definitions first. The initial contract/UI wording suggested only active work blocked deletion; both now accurately describe the implemented behavior.

## Remaining limits

- Live provider/account behavior, real service startup, production cutover, and provider updates are outside this independent rerun. Existing provider smoke claims must be assessed from their separately recorded evidence.
- Browser coverage uses controlled providers. It does not establish live approval, quota, background-agent, audible notification, or every mobile interaction behavior.
- Provider quota support remains capability-dependent; Codex does not report billed USD cost. These limits are explicitly documented in `docs/PROVIDERS.md`.
- Text previews are capped at 256 KiB, program output retains approximately the latest 2 MiB, and attachments require creating the session before uploading and sending them. These are functional limits rather than failed checks.
