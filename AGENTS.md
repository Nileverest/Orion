# Orion agent guidance

Read `docs/CONTRACT.md` before changing API shapes or provider adapters. Read `docs/OPERATIONS.md` before touching host services. Keep the README and recorded acceptance results in `docs/TESTING.md` accurate.

## Runtime and isolation

- Node.js 24+, ESM JavaScript, Express, `node:sqlite`, React, and Vite are the current stack.
- Existing CloudCLI owns port 3001 on Steven's host. Do not stop, disable, restart, or replace it during development or testing.
- Use `ORION_TEST_MODE=true`, port 3101, and `ORION_TEST_DATA_DIR` for Orion testing. Vite uses 5174. Never point test data at the production data directory.
- Production cutover is a separate explicit operation. The service installer requires `--cutover --cloudcli-service cloudcli.service` to stop the previous service.
- Use host-installed Claude and Codex binaries. Do not import existing conversations or modify provider authentication as a side effect of testing.
- Do not publish, commit, or push work unless the user requests it.

## Implementation

- Preserve the session/event/provider contract. Store durable events before notifying the browser.
- Keep authentication on all non-public APIs, including streams and downloads. Never expose credentials through logs or API responses.
- Keep secrets in private `.env` and private runtime data. Add only explanatory placeholders to `.env.example`.
- Keep filesystem operations inside project boundaries after resolving paths and symlinks.
- Pass executable arguments without a shell. Support child-process cancellation and shutdown.
- Provider updates are explicit, configuration-gated actions, and must reject a busy provider.
- Do not fabricate supported model names, quota values, or test outcomes. Explain unsupported provider capabilities.
- Orion is a fresh implementation. Consult the upstream README for feature comparison only; do not copy CloudCLI source code or assets.

## Verification

Run `npm test`, `npm run build`, and relevant Playwright checks for changes that affect the full stack. Use controlled provider fixtures for routine tests. Run live provider checks only when authorized by the task, and report precisely what they cover. Exercise operational scripts against temporary files and use `node scripts/service.mjs print --test` before a service installation.

## Personal skills and memory

Steven's personal skills repository is `/home/steven/Disks/Code_Disk/MyProductivitySkills`. When a task calls for his skills or personal memory, read its `CLAUDE.md` skill index and `AGENTS.md`, then only relevant skill and memory records. For autopilot workers, use fresh contexts with `fork_turns: "none"`, following that repository's autopilot instructions.
