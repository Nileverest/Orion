# Implementation contract

ESM JavaScript, Node 24, Express 5, SQLite via node:sqlite; React/Vite client. REST under `/api`, same-origin HttpOnly session cookie; API callers `X-API-Key` or Bearer API key. Success returns direct JSON objects/arrays. Error `{error: message}`. All timestamps ISO strings. IDs UUID strings, event IDs integers. All routes authenticated except `/api/health`, `/api/auth/login`; `/api/auth/me` returns 401 if not logged in.

## REST

- GET /auth/me -> `{username}`; POST /auth/login `{username,password}` -> `{username}` + cookie; POST /auth/logout.
- GET /dashboard -> `{counts:{running,needs_input,finished,failed,idle,interrupted,cancelled},sessions:Session[],providers:Provider[],jobs:Job[],recentRuns:Run[]}`.
- GET /projects -> Project[]; POST `{name,path}` -> Project; DELETE /projects/:id (requires removal of all linked sessions and job definitions first; never deletes host project files).
- GET /projects/:id/files?path=&cursor=&limit=200 -> `{path,entries:[{name,path,type,size}],nextCursor}`. Lazy, paginated, no total entry cap. GET /projects/:id/file?path= -> `{path,content,truncated}` text preview.
- GET /sessions?projectId= -> Session[]. POST /sessions `{projectId,title?,provider,model?,effort?,permissionMode?:'default'|'bypass',prompt?,attachmentIds?}` -> Session. Omitted permission mode selects `bypass` for new sessions. Scheduled agent jobs retain `default` when omitted.
- GET /sessions/:id and PATCH /sessions/:id `{title?,model?,effort?,permissionMode?}` return Session plus `{queuedMessages:QueuedMessage[],queuePaused:boolean}`. Only title may change during a turn.
- DELETE /sessions/:id -> `{ok:true}` for inactive sessions without active uploads or job runs. Deletes the session, queue, events and attachment records, clears completed run links and leaves all files on disk.
- GET /sessions/:id/events?after=0&limit=500 -> Event[]; POST /sessions/:id/messages `{text,attachmentIds?:[]}` -> `{accepted:true}` (409 if busy).
- POST /sessions/:id/queue `{text,attachmentIds?:[]}` -> QueuedMessage (201 during an active turn, otherwise 409). A successful turn starts the next queued message in submission order. Cancellation, failure, and interruption pause the queue.
- PATCH /sessions/:id/queue/:messageId `{text,attachmentIds?:[],revision}` -> QueuedMessage with replaced contents and incremented revision. DELETE /sessions/:id/queue/:messageId -> `{ok:true}`. A stale edit or missing queue entry returns 409.
- POST /sessions/:id/queue/:messageId/resume -> `{accepted:true}` (202). Requires the first pending message ID. Starts delivery immediately if idle or after the current turn succeeds.
- POST /sessions/:id/input `{requestId,answers?:{[questionId]:string|string[]},decision?:'allow'|'deny',text?:string}` -> `{accepted:true}`. POST /sessions/:id/stop.
- POST /sessions/:id/attachments multipart `files` -> Attachment[]; GET /attachments/:id -> download.
- GET /events -> SSE `event: change`, data `{entity:'session'|'queue'|'event'|'job'|'run'|'provider'|'project',id,...}`. Queue changes use the session ID. Clients refetch durable state on reconnect. Periodic heartbeat. Notifications are invalidations, transcript replay via events REST.
- GET /providers -> Provider[]; POST /providers/refresh -> Provider[]; GET /providers/:id/models -> Model[]; POST /providers/:id/update -> `{...}` (explicit user click; fails if provider busy; config must allow updates).
- GET /jobs -> Job[]; POST /jobs; PATCH /jobs/:id; DELETE /jobs/:id; POST /jobs/:id/run -> Run; GET /jobs/:id/runs -> Run[]; GET /runs/:id -> Run; POST /runs/:id/stop.
- GET /preferences -> `{theme:'dark'|'light'|'system',sound:boolean}`; PATCH same.

## Shapes

Project `{id,name,path,createdAt}`.
Session `{id,projectId,title,provider,model,effort,permissionMode,status:'idle'|'running'|'needs_input'|'finished'|'failed'|'cancelled'|'interrupted',providerSessionId,createdAt,updatedAt,usage:{inputTokens,outputTokens,costUsd},pendingInput:null|InputRequest,error?:string}`.
QueuedMessage `{id,text,attachments:Attachment[],createdAt,revision}`. Attachment paths are omitted. Revisions start at 1.
Event `{id,sessionId,type:'message'|'delta'|'tool'|'activity'|'usage'|'input_request'|'input_response'|'status'|'error'|'provider',data,createdAt}`. message data `{role:'user'|'assistant',text,attachments?}`; delta `{text}`; tool/activity data `{name,status,text?,input?,output?,parentId?,...}`; input_request data InputRequest. Raw provider details go in provider events (collapsed UI).
InputRequest `{id,kind:'question'|'permission',title,questions?:[{id,question,options:[{label,description?}],multiSelect?:boolean}],toolName?,input?}`.
Attachment `{id,sessionId,name,mime,size,path}` (path is host-local absolute file for provider only, API can omit path).
Provider `{id:'claude'|'codex',name,installed,version,latestVersion,updateAvailable,models:Model[],quota:{supported:boolean,windows?:[{name,usedPercent,resetsAt?}],message?:string},error?,modelsUpdatedAt?,capabilities?}`. Model `{id,name,description?,efforts:string[],defaultEffort?,isDefault?}`.
Job `{id,name,projectId,kind:'program'|'agent',cron,timezone,enabled,command?:string[],prompt?:string,provider?,model?,effort?,permissionMode?,timeoutSeconds,nextRunAt,lastRunAt?,createdAt}`. Command executable + args array, no implicit shell. Single concurrent run per job, skip missed schedules; cron 5 fields, timezone IANA.
Run `{id,jobId,status:'running'|'needs_input'|'finished'|'failed'|'cancelled'|'interrupted',startedAt,finishedAt,sessionId?,output,exitCode?,error?}`.

## Provider module contract

`server/providers/index.js` exports `createProviders(config)` -> Map keyed claude/codex. Each adapter: `{id,name, async inspect({refresh=false}={}) -> Provider, async run(context) -> Promise<void>, async update() -> result, async close()}`.
`context={session,project,prompt,attachments,signal,emit,requestInput,setProviderSessionId}`. `emit(type,data)` synchronous durable callback. `requestInput(InputRequest)` async -> submitted `{answers,decision,text}`; orchestrator supplies id if omitted. `setProviderSessionId(id)` durable callback. Run returns on completion and throws on failure, AbortSignal on cancel. Adapters emit message final assistant text, tool/activity/usage/provider observability. Delta optional: client must avoid doubling final text. Usage events canonical delta `{inputTokens,outputTokens,costUsd}` for this turn; no double counting. Prefer Claude SDK against configured host binary and Codex app-server stdio protocol. Never scan/import existing sessions. Persist only returned provider IDs.
Config adapter fields `claudeBin`, `codexBin`, `allowProviderUpdates`, `dataDir`; tests can inject adapters through createApp options.
