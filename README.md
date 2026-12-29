# Orion

Orion is a self-hosted workspace for Claude Code and Codex. It provides a responsive project and session interface, a live activity stream, files and attachments, and scheduled agent or program jobs. It runs the provider CLIs already installed and authenticated on your host.

This is a fresh implementation for an in-house workflow. The public CloudCLI README informed the feature comparison in [docs/CLOUDCLI-REVIEW.md](docs/CLOUDCLI-REVIEW.md); CloudCLI source code was not used. Orion starts with its own database and does not discover or import existing CLI conversations.

## Start alongside CloudCLI

Use Node.js 24 or newer. On Steven's host the existing CloudCLI service keeps port **3001**. Start Orion in test mode on **127.0.0.1:3101** with separate data:

```sh
npm ci --include=dev
npm run setup
npm run build
npm run start:test
```

Open `http://127.0.0.1:3101`. Read the generated username and password privately from `.env`; setup does not print credentials. It also generates an API key and cookie secret, preserves existing values, and verifies private file permissions. If the checkout filesystem cannot enforce mode `0600`, setup stores the configuration under `~/.config/orion/env/` and makes `.env` a symlink to that private file. The provider paths default to `~/.local/bin/claude` and `~/.local/bin/codex`. Authenticate those tools as the same operating-system user before launching agent work.

The installation includes build and test dependencies explicitly so Vite and Playwright remain available when the host sets `NODE_ENV=production`.

To keep the isolated test instance running with the user systemd manager:

```sh
npm run service:install:test
systemctl --user status orion-test.service
```

Production defaults to port 3001 and `~/.local/share/orion`; test mode uses `~/.local/share/orion-test`. Production installation refuses an occupied port. A deliberate CloudCLI cutover and rollback procedure are in [docs/OPERATIONS.md](docs/OPERATIONS.md).

Set `ORION_TEST_HOST=0.0.0.0` to try the test workspace from other LAN devices. Production binding is controlled separately by `ORION_HOST`. This host's validation instance listens at `http://192.168.0.111:3101`; incoming LAN access also needs a firewall allowance, as described in [OPERATIONS.md](docs/OPERATIONS.md#access-from-another-lan-device). CloudCLI remains on 3001.

## Workspace scope

- Create projects and fresh Claude/Codex sessions. New sessions default to **Bypass approvals**, which allows the agent to run tools and change files without asking first. Choose **Ask for approval** to require approval for protected actions. Existing sessions and scheduled jobs keep their settings.
- While the agent works, use **Queue** to send a follow-up after the current turn finishes. View, edit, or delete pending messages above the composer. Messages and attachments stay queued across reloads and send in order. A stopped, failed, or interrupted turn pauses delivery until you select **Resume queue**.
- Expand **Response details** to inspect tool calls, web searches, provider events, and usage updates where they occurred in the conversation. Each group of consecutive events has its own bar, collapsed by default. The latest bar also shows the session total when available.
- Resume only sessions created through Orion, using stored provider session identifiers.
- Delete an inactive session from the project’s Sessions tab, Recent sessions, or the conversation header. Confirming removes the conversation and attachment records from Orion. Code, generated artifacts, and uploaded files stay on disk.
- Browse project directories lazily, preview text files, and attach files to messages.
- View sessions by status, switch theme, and control notification sound.
- Schedule agent prompts or executable-and-argument program jobs with cron and a timezone; inspect run history and cancel work.
- Inspect provider versions, model choices, supported quota information, and explicitly request permitted updates.
- Use the authenticated REST API and server-sent events for scripts and external clients.

Provider capabilities vary. Unsupported quota or protocol capabilities should be displayed explicitly; a UI control is not evidence that a live provider path passed testing. See [docs/TESTING.md](docs/TESTING.md) for recorded acceptance results and remaining limits, [docs/CONTRACT.md](docs/CONTRACT.md) for the integration contract, and [docs/API.md](docs/API.md) for API usage.

## Development and updates

```sh
# Backend with reload, isolated from production data:
ORION_TEST_MODE=true npm run dev

# Optional Vite frontend in another terminal, on port 5174:
npm run dev:client

npm test
npm run test:e2e
```

The normal build is served by the backend; Vite is optional during development. See [CONTRIBUTING.md](CONTRIBUTING.md) for browser setup and provider extension guidance.

After reviewing and obtaining code changes yourself, `npm run update -- --test --restart` backs up the test database using SQLite's online backup API, installs locked dependencies, builds a staged frontend, and restarts only `orion-test.service`. Omit `--restart` to leave service restart under your control. The updater never fetches, pulls, commits, or pushes Git changes. Backups, production operation, TLS, and recovery are documented in [docs/OPERATIONS.md](docs/OPERATIONS.md).
