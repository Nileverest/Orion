# Operating Orion

Orion runs as the logged-in operating-system user and uses that user's installed, authenticated provider CLIs. The host baseline is Node.js 24.13.1, Claude at `~/.local/bin/claude`, Codex at `~/.local/bin/codex`, and an available `systemd --user` manager with linger enabled. Recheck these facts if deploying on another host.

## Configuration and first start

```sh
npm ci --include=dev
npm run setup
npm run build
npm run start:test
```

Setup preserves nonempty `.env` values and fills missing settings. Missing password, API key, and cookie secret values are generated with the Node cryptographic random generator. It verifies mode `0600` on the configuration file and mode `0700` on data directories, including ownership. Credentials are not printed. Open `.env` with a private editor to obtain or replace them. `ORION_USERNAME` overrides the setup username when creating a missing value; otherwise setup selects `steven` on Steven's account and `admin` on other accounts.

Some filesystems, including this host's NTFS checkout, report permissive modes even after `chmod`. Setup probes file permissions before writing new secrets. If the checkout cannot enforce private access, it stores configuration at `~/.config/orion/env/<repository-hash>.env`, verifies mode `0600` inside a verified `0700` directory, and atomically replaces `.env` with a symlink to that file. Existing configuration is preserved during migration. Repeated setup recognizes its managed symlink; unrelated `.env` symlinks are rejected. The application and systemd environment file continue to use the `.env` path. Include the private target when backing up configuration; preserve the link when editing it. After moving the checkout, create configuration for the new location using setup and transfer the desired values privately.

| Setting | Default | Meaning |
| --- | --- | --- |
| `ORION_HOST` | `127.0.0.1` | Listener address; production remote access must be enabled deliberately. |
| `ORION_TEST_HOST` | `127.0.0.1` | Test listener address; use `0.0.0.0` for testing across LAN devices. |
| `ORION_PORT` | `3001` | Production port. |
| `ORION_TEST_MODE` | `false` | Select test port and data. |
| `ORION_TEST_PORT` | `3101` | Isolated test port. |
| `ORION_DATA_DIR` | `~/.local/share/orion` | Production database and attachments. |
| `ORION_TEST_DATA_DIR` | `~/.local/share/orion-test` | Separate test database and attachments. |
| `ORION_USERNAME` | `steven` on this host | Browser login username. |
| `ORION_PASSWORD` | Generated | Browser login password. |
| `ORION_API_KEY` | Generated | API authentication via `X-API-Key` or Bearer. |
| `ORION_COOKIE_SECRET` | Generated | Browser session signing secret. |
| `ORION_SECURE_COOKIE` | `false` | Set `true` when serving through HTTPS. |
| `ORION_CORS_ORIGINS` | `*` | Browser-origin policy; accepts comma-separated origins. |
| `ORION_ALLOW_PROVIDER_UPDATES` | `false` | Permit explicit provider update actions. |
| `CLAUDE_CLI_PATH` | `~/.local/bin/claude` | Configured host Claude executable; setup writes an absolute path. |
| `CODEX_CLI_PATH` | `~/.local/bin/codex` | Configured host Codex executable; setup writes an absolute path. |
| `ORION_MAX_UPLOAD_MB` | `25` | Per-file upload limit; up to 10 files per upload request. |

Production and test data directories must differ. The database filename is `orion.sqlite`. Both modes use the login credentials in the same `.env`; they maintain separate Orion histories. Test mode still runs real provider processes if you submit work, and provider authentication remains the host user's authentication.

For browser development, `ORION_TEST_MODE=true npm run dev` starts the backend and `npm run dev:client` starts the optional Vite listener on 5174. Production serves the built `dist/` directly and does not need Vite.

## User service

Inspect the unit without installing anything:

```sh
node scripts/service.mjs print --test
```

Install the isolated test service after setup and build:

```sh
npm run service:install:test
systemctl --user status orion-test.service
journalctl --user -u orion-test.service -n 100 --no-pager
curl --fail http://127.0.0.1:3101/api/health
```

The installer writes `~/.config/systemd/user/orion-test.service`, reloads the user manager, and enables and starts the unit. It uses the absolute Node executable that ran the installer, the repository as `WorkingDirectory`, `.env` as an environment file, an explicit `PATH`, `Restart=on-failure`, and a private umask. A second environment file under `~/.config/orion/` forces the test unit into test mode. The test listener follows `ORION_TEST_HOST`, defaulting to loopback. The production unit similarly forces production mode. Environment files take precedence over systemd `Environment=` settings, so these mode overrides are intentionally loaded last. See the [systemd execution documentation](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#EnvironmentFile=) for environment-file behavior.

Reinstall after moving the repository or replacing the pinned Node installation. Reinstalling an active Orion unit restarts that unit. Normal installation refuses an occupied port and never stops another service. `service.mjs status`, `restart`, and `stop` act only on `orion.service`, or `orion-test.service` with `--test`.

Linger is already enabled on Steven's host. On another host, inspect `loginctl show-user "$USER" -p Linger`; an administrator may need to enable linger if the service must survive logout. The installer does not change this host policy.

### Access from another LAN device

Binding to `0.0.0.0` does not open the host firewall. Check UFW on the host and, if it is enabled, allow the test port from the intended LAN subnet. For this host's `192.168.0.0/24` network:

```sh
sudo ufw status verbose
sudo ufw allow from 192.168.0.0/24 to any port 3101 proto tcp comment 'Orion LAN test'
```

Then open `http://192.168.0.111:3101` from the laptop, or run `curl --connect-timeout 5 http://192.168.0.111:3101/api/health` there. A successful request from the server to its own LAN address is only a host-self check, not proof that incoming laptop traffic is permitted. UFW blocks can be checked with `journalctl -k --since '10 minutes ago' --no-pager | rg 'UFW.*DPT=3101'`. The service installer does not change firewall rules. If no requests reach the host, confirm that the laptop is on the same LAN or has a route through its VPN; guest Wi-Fi may isolate devices. For SSH port forwarding, forward local port 3101 to server `127.0.0.1:3101` and open `http://localhost:3101` on the laptop.

On 2026-12-27, host logs confirmed UFW blocked incoming connections from `192.168.0.146` to test port 3101 while Orion was healthy. Applying the LAN allowance required an administrator's sudo authentication.

To remove the test service, stop and disable it before deleting its unit:

```sh
systemctl --user disable --now orion-test.service
rm ~/.config/systemd/user/orion-test.service
rm ~/.config/orion/test-service.env
systemctl --user daemon-reload
```

This leaves test data intact.

## Deliberate production cutover

The [compute server cutover](TESTING.md#compute-server-production-cutover) is complete. On hosts where `cloudcli.service` still owns port 3001, keep it running while accepting Orion on 3101. Review [TESTING.md](TESTING.md), complete required live-provider acceptance, and privately back up configuration before changing production.

Set the intended production host in `.env`: `127.0.0.1` for a local reverse proxy, or `0.0.0.0` if the listener itself must be reachable on the network. Configure TLS and network access appropriately for the deployment. Set `ORION_SECURE_COOKIE=true` for HTTPS and restrict browser origins when exposing the service. Orion controls local files and provider processes with the privileges of its service user; keep access limited to trusted users.

Only when intentionally transferring port 3001, run:

```sh
node scripts/service.mjs install --cutover --cloudcli-service cloudcli.service
curl --fail http://127.0.0.1:3001/api/health
```

This explicitly stops the named CloudCLI user service, enables and starts `orion.service`, and waits for health. If startup fails, the installer stops Orion and attempts to restart CloudCLI if it was previously active. Inspect both services after a failed attempt. The command preserves CloudCLI's enabled state. After accepting Orion, prevent a reboot port conflict by explicitly disabling the old service:

```sh
systemctl --user disable cloudcli.service
```

Rollback to CloudCLI:

```sh
systemctl --user disable --now orion.service
systemctl --user enable --now cloudcli.service
systemctl --user status cloudcli.service
```

Orion and CloudCLI data are independent; there is no conversation migration or reverse migration. Keep Orion data until deciding whether any new work needs to be retained.

## Updates and backups

Obtain and review the desired code revision yourself. The updater does not perform Git operations or update provider CLIs. Use it during a maintenance window with active work finished: dependency replacement and a restart can interrupt sessions.

```sh
# Back up just the isolated test database:
npm run update -- --test --backup-only

# Back up, install locked dependencies, build, and restart the test service:
npm run update -- --test --restart

# Production: back up and build, with restart held for a separate decision:
npm run update
systemctl --user restart orion.service
```

The updater uses [Node's SQLite online backup API](https://nodejs.org/docs/latest-v24.x/api/sqlite.html#sqlitebackupsource-db-path-options) against `orion.sqlite`. It includes committed WAL state and supports a running database; copying only the live `.sqlite` file is not a valid substitute. Backup files have mode `0600` under the selected data directory's `backups/`. A missing database is reported and does not prevent a first build.

After backup, the updater runs `npm ci --include=dev` and builds to a staging directory. Including development dependencies explicitly keeps Vite and Playwright installed even when the host sets `NODE_ENV=production`. Only a successful build replaces `dist/`; the previous frontend is retained under `.orion-update/`. A failed dependency install or build does not request a service restart. `--restart` targets only the selected Orion service. Verify `/api/health`, the journal, login, and a representative session after updating. Old code and database compatibility may require rolling back a reviewed revision and restoring its matching database; the updater does not attempt an automatic code rollback.

SQLite backups do not include attachments, project working trees, `.env`, or provider authentication. Back up those separately to private storage if needed. For a complete consistent data-directory archive, first stop the selected Orion service and copy its entire data directory. Never run production and test services against one database.

To restore a SQLite snapshot, stop the selected Orion service, preserve its current full data directory, then replace `orion.sqlite` with the chosen backup and remove the old `orion.sqlite-wal` and `orion.sqlite-shm` files while the service remains stopped. Restore corresponding attachments if necessary, check ownership and private permissions, then start and verify the service. Do not restore a snapshot over a running database.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Port 3001 unavailable | Leave CloudCLI running; use test mode until deliberate cutover. |
| Laptop times out but host health is OK | Check `ORION_TEST_HOST`, the listener, UFW port 3101 allowance, and the laptop's LAN/VPN route. Verify from the laptop itself. |
| User systemd manager unavailable | Confirm a user login session and `XDG_RUNTIME_DIR`; inspect linger for after-logout operation. |
| Provider unavailable | Verify the configured executable and that the service user's provider login works in a terminal. |
| Provider model or quota missing | Refresh provider inspection; inspect reported capability/error details. Do not infer values that the provider does not expose. |
| Login rejected | Read `.env` privately, confirm username/password and mode, then restart after intended configuration edits. |
| Cookie absent on local HTTP | Leave `ORION_SECURE_COOKIE=false` for local HTTP; secure cookies require HTTPS. |
| Service fails after a Node change | Re-run the installer using the intended Node 24+ executable. |
| Session interrupted after restart | Inspect its durable history and start/resume explicitly; schedules do not replay missed runs. |

Do not paste `.env`, API keys, authentication headers, or provider tokens into issue reports. Share the command, sanitized error, relevant version, and exact verification scope.
