# CloudCLI reference review and Orion scope

Reviewed the public [CloudCLI repository README](https://github.com/siteboon/claudecodeui#readme) on 2026-12-27. The upstream describes a web/mobile interface, provider-backed conversations, project tools, plugins, and hosting options. This review uses those published feature descriptions only. No upstream source code or assets were copied into Orion.

The following is an Orion scope decision, not a claim of upstream compatibility or a record of test results. Implementation acceptance belongs in [TESTING.md](TESTING.md).

| Reference area | Orion decision | Orion coverage or boundary |
| --- | --- | --- |
| Desktop/mobile interface | Keep | A responsive single-user workspace, with usable narrow-screen navigation. |
| Agent chat | Keep | Fresh Claude Code and Codex conversations, live activity, attachments, structured input, and cancellation. |
| Session history | Keep with a different boundary | Persist Orion-created sessions and returned provider IDs. Existing host conversations are not scanned or imported. |
| Project browsing | Keep part | Lazy paginated directory browsing and text preview. File editing is outside this initial scope. |
| Embedded terminal | Drop | No arbitrary interactive shell surface in the UI. Program schedules use explicit executable/argument arrays. |
| Git interface | Drop | Use existing host Git tools; Orion does not stage, commit, or switch branches through a dedicated Git panel. |
| Browser sessions | Drop | No embedded browser automation workspace. Browser acceptance tests are development tooling. |
| Plugin marketplace | Drop | Provider extension happens through reviewed source adapters and a documented contract. |
| Optional task planning | Drop | No TaskMaster dependency or PRD import. Orion owns a focused scheduler and run history. |
| Additional agents | Defer | Initial adapters target host Claude Code and Codex. Other providers require implementing and testing the adapter contract. |
| Provider model choices | Keep | Inspect available models and effort capabilities through the provider adapter; expose unsupported behavior honestly. |
| Native/cloud hosting | Drop | The initial deployment is an in-house Linux user service. A normal browser is the client. |
| Native settings integration | Narrow | Reuse installed binaries and their existing authentication. Orion does not manage global MCP or provider settings. |
| Remote API | Keep | Authenticated REST, API-key access, and server-sent state invalidations. |
| Scheduled work | Add as core | Cron schedules, timezones, program or agent jobs, run history, cancellation, and one concurrent run per job. |
| Operations isolation | Add | Separate test port/data, reviewable systemd units, explicit cutover, and documented rollback. |
| Durable observability | Add | Persist normalized messages, tools, activity, usage, requests for input, errors, and run state. |
| Controlled updates | Add | Explicit provider updates with busy checks; a separate local updater backs up SQLite and builds before restart. |

The initial product intentionally emphasizes sessions, scheduling, and operational clarity. It does not claim full feature parity with CloudCLI, a shared database format, or the ability to resume conversations that Orion did not create. Provider protocol behavior and subscription capability can differ; live checks must be recorded rather than inferred from the interface.

The API and provider boundaries are specified independently in [CONTRACT.md](CONTRACT.md). Hosting and test separation are documented in [OPERATIONS.md](OPERATIONS.md). Future extensions should start from these contracts and user needs rather than porting upstream implementation details.
