# Contributing to Orion

Use Node.js 24 or newer and npm with the committed lockfile. Read [AGENTS.md](AGENTS.md), [docs/CONTRACT.md](docs/CONTRACT.md), and [docs/CLOUDCLI-REVIEW.md](docs/CLOUDCLI-REVIEW.md) before changing the application. Keep implementation and documentation aligned with observable behavior.

## Local workflow

```sh
npm ci --include=dev
npm run setup
ORION_TEST_MODE=true npm run dev
```

Keep `--include=dev` even on a production-configured host: the frontend build needs Vite, and browser checks need Playwright. In a separate terminal, `npm run dev:client` starts Vite on port 5174. The backend test port defaults to 3101. For a production-style frontend, use `npm run build` followed by `npm run start:test`. Keep testing on the test listener and data directory while CloudCLI occupies port 3001.

Run the appropriate checks for your change:

```sh
# Unit and server integration tests; provider doubles avoid paid live calls.
npm test
# Equivalent direct Node command:
node --test tests/*.test.js

# One-time browser installation, then browser acceptance tests:
npx playwright install chromium
npm run test:e2e
# Equivalent direct Playwright command:
npx playwright test

npm run build
```

Use `npm run test:live` only when intentionally testing the authenticated host providers; live requests can consume subscription quota. Record the exact command, outcome, and any skipped behavior in [docs/TESTING.md](docs/TESTING.md). Do not describe a mock test as live provider verification. For operations scripts, exercise setup in temporary directories and render service units before installing them.

## Architecture and provider extensions

The browser communicates with an Express API. SQLite stores projects, sessions, transcript events, jobs, runs, and preferences. Server-sent events invalidate client state; the durable transcript comes from the events REST endpoint. The public shapes and provider adapter interface are defined in [docs/CONTRACT.md](docs/CONTRACT.md).

Register a provider through `createProviders(config)` in `server/providers/index.js`. An adapter implements `inspect`, `run`, `update`, and `close`; its `run(context)` receives the session, project, prompt, attachment paths, cancellation signal, durable event emitter, structured input callback, and provider session ID setter. Preserve these rules:

- Return accurate installed/version/model information and represent unsupported capabilities explicitly.
- Use the configured host binary. Spawn an executable with argument arrays; do not construct shell commands from user input.
- Persist returned session IDs and resume only those IDs. Do not scan a user's preexisting provider sessions.
- Emit canonical messages, activity, tool, status, and usage information. Count turn usage once; avoid rendering both deltas and final text as duplicate messages.
- Route permission decisions and questions through `requestInput`. Honor cancellation and settle child processes on shutdown.
- Keep provider updates opt-in, require the host configuration to allow them, and reject updates while the provider is busy.
- Avoid logging tokens, authentication headers, cookie secrets, or provider credentials.

Test protocol behavior with controlled subprocess fixtures and injected adapters before performing live calls. Cover event normalization, errors, cancellation, session resume, and structured input. New APIs need authentication and authorization checks, explicit input validation, and limits on file reads and uploads. File access must remain within the selected project after resolving symlinks.

## Changes and review

Prefer focused changes with meaningful tests. Update operation instructions when configuration or service behavior changes. Keep `.env`, SQLite files, uploaded files, browser artifacts, and local update backups out of version control. Do not add CloudCLI source or assets: the reference review is a feature-level comparison, and Orion has its own implementation.

Use the shared `--text-*` tokens in `client/styles.css` for typography. At the default browser size, metadata is 12px, controls and filter tabs are 14px, and reading text and project tabs are 16px; headings use the larger tokens. Preserve this hierarchy on mobile by wrapping layouts rather than shrinking reading text. Check both narrow screens and desktop after changing shared styles.

Do not install or stop production services, cut over port 3001, change provider configuration, or update host CLIs as an incidental part of a code change. Such actions require an explicit operational request. Do not commit or push unless requested.
