const string = { type: 'string' };
const uuid = { type: 'string', format: 'uuid' };
const object = properties => ({ type: 'object', properties });
const jsonBody = (properties, required = []) => ({ required: true, content: { 'application/json': { schema: { ...object(properties), required, additionalProperties: false } } } });
const settings = { model: string, effort: string, permissionMode: { type: 'string', enum: ['default', 'bypass'] } };
const message = { text: { type: 'string', maxLength: 200000 }, attachmentIds: { type: 'array', items: uuid, maxItems: 10 } };
const job = { name: string, projectId: uuid, kind: { type: 'string', enum: ['program', 'agent'] }, cron: string, timezone: string, enabled: { type: 'boolean' }, command: { type: 'array', items: string }, prompt: string, provider: string, ...settings, timeoutSeconds: { type: 'integer', minimum: 5, maximum: 604800 } };
const paths = {};
function endpoint(route, method, summary, requestBody, code = '200', extra = {}) {
  const parameters = [...route.matchAll(/\{([^}]+)\}/g)].map(match => ({ name: match[1], in: 'path', required: true, schema: string }));
  paths[route] ||= {};
  paths[route][method] = { summary, operationId: `${method}_${route.replace(/[^a-zA-Z0-9]+/g, '_')}`, parameters,
    responses: { [code]: { description: 'Success; response shapes and event semantics are documented in docs/CONTRACT.md', content: { 'application/json': { schema: {} } } }, '400': { $ref: '#/components/responses/Error' }, '401': { $ref: '#/components/responses/Error' }, '404': { $ref: '#/components/responses/Error' }, '409': { $ref: '#/components/responses/Error' } },
    ...(requestBody ? { requestBody } : {}), ...extra,
  };
}
endpoint('/health', 'get', 'Public service health', null, '200', { security: [] });
endpoint('/auth/login', 'post', 'Sign in with .env username and password; sets HttpOnly cookie', jsonBody({ username: string, password: string }, ['username', 'password']), '200', { security: [] });
endpoint('/auth/me', 'get', 'Current authenticated username');
endpoint('/auth/logout', 'post', 'Invalidate the browser cookie');
endpoint('/openapi.json', 'get', 'Read this OpenAPI document');
endpoint('/dashboard', 'get', 'Status counts, recent sessions, providers, jobs, runs');
endpoint('/projects', 'get', 'List registered local folders');
endpoint('/projects', 'post', 'Register an existing absolute folder path', jsonBody({ name: string, path: string }, ['path']), '201');
endpoint('/projects/{id}', 'delete', 'Remove an empty project registration; never deletes its files');
endpoint('/projects/{id}/files', 'get', 'Paginated directory entries, no global entry cap');
paths['/projects/{id}/files'].get.parameters.push(...['path', 'cursor', 'limit'].map(name => ({ in: 'query', name, schema: name === 'limit' ? { type: 'integer', minimum: 1, maximum: 1000, default: 200 } : string })));
endpoint('/projects/{id}/file', 'get', 'Text preview up to 256 KiB');
paths['/projects/{id}/file'].get.parameters.push({ in: 'query', name: 'path', required: true, schema: string });
endpoint('/sessions', 'get', 'List Orion-created sessions');
paths['/sessions'].get.parameters.push({ in: 'query', name: 'projectId', schema: uuid });
endpoint('/sessions', 'post', 'Create a session; optional prompt starts it', jsonBody({ projectId: uuid, provider: string, title: string, ...settings, permissionMode: { ...settings.permissionMode, default: 'bypass' }, prompt: string }, ['projectId', 'provider']), '201');
endpoint('/sessions/{id}', 'get', 'Session state, usage, pending question, queued messages and provider resume ID');
endpoint('/sessions/{id}', 'patch', 'Rename or change model/effort/permissions for the next idle turn', jsonBody({ title: string, ...settings }));
endpoint('/sessions/{id}', 'delete', 'Delete inactive session records, events and attachment metadata, keeping all files on disk');
endpoint('/sessions/{id}/events', 'get', 'Replay durable ordered transcript events');
paths['/sessions/{id}/events'].get.parameters.push(...['after', 'limit'].map(name => ({ in: 'query', name, schema: { type: 'integer', minimum: 0, ...(name === 'limit' ? { maximum: 1000, default: 500 } : { default: 0 }) } })));
endpoint('/sessions/{id}/messages', 'post', 'Start another turn; returns immediately', jsonBody(message, ['text']), '202');
endpoint('/sessions/{id}/queue', 'post', 'Queue a follow-up during an active turn', jsonBody(message, ['text']), '201');
endpoint('/sessions/{id}/queue/{messageId}', 'patch', 'Replace a queued message at its current revision', jsonBody({ ...message, revision: { type: 'integer', minimum: 1 } }, ['text', 'revision']));
endpoint('/sessions/{id}/queue/{messageId}', 'delete', 'Remove a pending message from the queue');
endpoint('/sessions/{id}/queue/{messageId}/resume', 'post', 'Resume a paused queue from its first message', null, '202');
endpoint('/sessions/{id}/input', 'post', 'Answer exactly one pending question/permission request', jsonBody({ requestId: string, answers: { type: 'object', additionalProperties: { oneOf: [string, { type: 'array', items: string }] } }, decision: { type: 'string', enum: ['allow', 'deny'] }, text: string }, ['requestId']));
endpoint('/sessions/{id}/stop', 'post', 'Cancel the current turn');
endpoint('/sessions/{id}/attachments', 'post', 'Upload up to ten files; default limit 25 MiB per file', { required: true, content: { 'multipart/form-data': { schema: { ...object({ files: { type: 'array', items: { type: 'string', format: 'binary' }, maxItems: 10 } }), required: ['files'] } } } }, '201');
endpoint('/attachments/{id}', 'get', 'Download an authenticated session attachment', null, '200', { responses: { '200': { description: 'File download', content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } } } });
endpoint('/events', 'get', 'Live invalidation stream; refetch REST on reconnect', null, '200', { responses: { '200': { description: 'Named change events and heartbeats. Does not carry transcript replay.', content: { 'text/event-stream': { schema: string } } } } });
endpoint('/providers', 'get', 'Installed versions, discovered models, quotas and update availability');
endpoint('/providers/refresh', 'post', 'Refresh model catalogs, quota and release checks');
endpoint('/providers/{id}/models', 'get', 'Discovered model list and per-model effort choices');
endpoint('/providers/{id}/update', 'post', 'Explicit provider upgrade; requires env opt-in and idle provider');
endpoint('/jobs', 'get', 'List recurring program and agent jobs');
endpoint('/jobs', 'post', 'Create recurring job; five-field cron and IANA timezone', jsonBody(job, ['name', 'projectId', 'kind', 'cron']), '201');
endpoint('/jobs/{id}', 'patch', 'Edit schedule, command/prompt, configuration or enabled state', jsonBody(job));
endpoint('/jobs/{id}', 'delete', 'Delete inactive job definition; keeps run history');
endpoint('/jobs/{id}/run', 'post', 'Run now, including paused jobs; forbids overlapping runs', null, '202');
endpoint('/jobs/{id}/runs', 'get', 'Latest 200 runs for a job');
endpoint('/runs/{id}', 'get', 'Run state, exit code, output and linked agent session');
endpoint('/runs/{id}/stop', 'post', 'Cancel run and its process group or agent turn');
endpoint('/preferences', 'get', 'Read account theme and sound preferences');
endpoint('/preferences', 'patch', 'Update account theme and notification sound', jsonBody({ theme: { type: 'string', enum: ['dark', 'light', 'system'] }, sound: { type: 'boolean' } }));

export const openapi = {
  openapi: '3.1.0', info: { title: 'Orion API', version: '0.1.0', description: 'Self-hosted Claude Code/Codex sessions and recurring jobs. API keys grant access to execute programs as the service user. See docs/API.md and docs/CONTRACT.md for examples and data shapes.' },
  servers: [{ url: '/api' }], security: [{ ApiKey: [] }, { BearerKey: [] }, { BrowserCookie: [] }], paths,
  components: { securitySchemes: { ApiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' }, BearerKey: { type: 'http', scheme: 'bearer', description: 'The API key from .env' }, BrowserCookie: { type: 'apiKey', in: 'cookie', name: 'orion_session' } },
    responses: { Error: { description: 'Error with a readable message', content: { 'application/json': { schema: { ...object({ error: string }), required: ['error'] } } } } },
  },
};
