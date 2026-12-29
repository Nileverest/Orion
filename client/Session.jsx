import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ArrowLeft, ArrowUp, Check, ChevronRight, Code2, Copy, FileText, Folder, GitBranch, Globe, ListOrdered, ListPlus, Loader2, MessageSquare, Paperclip, Pencil, Play, Plus, Settings2, Shield, Square, Terminal, Trash2, User, X } from 'lucide-react';
import { activeStatuses, api, formatBytes, formatDate, navigate } from './api.js';
import { Button, Empty, ErrorNotice, Field, IconButton, Loading, Modal, ModelControls, ProviderIcon, Status } from './ui.jsx';
import { DeleteSessionButton, useWorkspace } from './App.jsx';
import { buildTranscript } from './transcript.js';

const draftKey = id => `orion-draft-${id}`;
const readDraft = id => { try { return localStorage.getItem(draftKey(id)) || ''; } catch { return ''; } };

export function NewSessionDialog({ projectId, onClose }) {
  const { providers, projects, refresh, notify, openProject } = useWorkspace();
  const provider = providers.find(p => p.installed) || providers[0];
  const model = provider?.models?.find(m => m.isDefault) || provider?.models?.[0];
  const [form, setForm] = useState({ projectId: projectId || projects[0]?.id || '', title: '', provider: provider?.id || '', model: model?.id || '', effort: model?.defaultEffort || '', permissionMode: 'bypass', prompt: '' });
  const [files, setFiles] = useState([]); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault(); setBusy(true); setError(''); let session;
    try {
      const { prompt, title, ...settings } = form;
      session = await api('/sessions', { method: 'POST', body: { ...settings, ...(title.trim() ? { title: title.trim() } : {}), ...(prompt.trim() && !files.length ? { prompt } : {}) } });
      if (files.length) {
        const body = new FormData(); files.forEach(file => body.append('files', file));
        const attachments = await api(`/sessions/${session.id}/attachments`, { method: 'POST', body });
        if (prompt.trim() || attachments.length) await api(`/sessions/${session.id}/messages`, { method: 'POST', body: { text: prompt, attachmentIds: attachments.map(a => a.id) } });
      }
      refresh(); navigate(`/sessions/${session.id}`); onClose();
    } catch (e) {
      if (session) { try { localStorage.setItem(draftKey(session.id), form.prompt); } catch {} refresh(); navigate(`/sessions/${session.id}`); notify(`Session created; initial message needs attention: ${e.message}`); onClose(); }
      else setError(e.message);
    } finally { setBusy(false); }
  }
  return <Modal title="Start a new session" description="Pick a project, choose your agent, and make something happen." onClose={onClose} wide><form onSubmit={submit}><ErrorNotice message={error} />{!projects.length ? <Empty icon={Folder} title="First, add a project" description="Connect a local folder so your agent knows where to work."><Button variant="primary" icon={Plus} onClick={() => { onClose(); openProject(); }}>Add project</Button></Empty> : <><div className="form-grid"><Field label="Project"><select required value={form.projectId} onChange={e => setForm({ ...form, projectId: e.target.value })}>{projects.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}</select></Field><Field label="Session name" hint="Optional. Give this conversation a useful name."><input placeholder="What are you working on?" value={form.title} maxLength={160} onChange={e => setForm({ ...form, title: e.target.value })} /></Field></div><ModelControls providers={providers} value={form} onChange={setForm} />{form.permissionMode === 'bypass' && <p className="permission-note"><Shield size={14} />The agent can run tools and modify files without asking for approval.</p>}<Field label="Your prompt"><textarea rows={5} autoFocus placeholder="Describe what you’d like to build, explore, or fix…" value={form.prompt} onChange={e => setForm({ ...form, prompt: e.target.value })} /></Field><div className="attachment-picker"><label className="button button-ghost"><Paperclip size={15} />Attach files<input type="file" multiple className="visually-hidden" onChange={e => { setFiles([...files, ...Array.from(e.target.files)]); e.target.value = ''; }} /></label><span>Files are shared with the agent.</span></div>{files.length > 0 && <div className="attachment-chips">{files.map((file, index) => <span key={`${file.name}-${index}`}><FileText size={13} />{file.name}<button type="button" aria-label={`Remove ${file.name}`} onClick={() => setFiles(files.filter((_, i) => i !== index))}><X size={12} /></button></span>)}</div>}<div className="modal-actions"><Button type="button" onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" busy={busy} disabled={!form.provider} icon={ArrowUp}>Create session</Button></div></>}</form></Modal>;
}

export default function SessionPage({ id }) {
  const { version, refresh, projects, providers } = useWorkspace();
  const [session, setSession] = useState(null); const [events, setEvents] = useState([]); const [error, setError] = useState('');
  const [loading, setLoading] = useState(true); const [controls, setControls] = useState(false); const [editTitle, setEditTitle] = useState(false); const [title, setTitle] = useState(''); const [busy, setBusy] = useState(false);
  const lastId = useRef(0); const scrollRef = useRef(null); const nearBottom = useRef(true); const fetchSessionRef = useRef(null);
  useEffect(() => {
    let ignore = false; let fetching = false; let pending = false;
    async function fetchSession() {
      if (fetching) { pending = true; return; }
      fetching = true;
      try {
        const nextSession = await api(`/sessions/${id}`);
        let cursor = lastId.current; const incoming = [];
        while (true) {
          const batch = await api(`/sessions/${id}/events?after=${cursor}&limit=500`);
          incoming.push(...batch);
          if (batch.length) cursor = batch[batch.length - 1].id;
          if (batch.length < 500 || ignore) break;
        }
        if (ignore) return;
        setSession(nextSession); setError(''); setLoading(false);
        if (incoming.length) { lastId.current = cursor; setEvents(old => [...old, ...incoming.filter(event => !old.some(item => item.id === event.id))]); }
      } catch (e) { if (!ignore) { setError(e.message); setLoading(false); } }
      finally { fetching = false; if (pending && !ignore) { pending = false; fetchSession(); } }
    }
    fetchSessionRef.current = fetchSession;
    return () => { ignore = true; fetchSessionRef.current = null; };
  }, [id]);
  useEffect(() => { fetchSessionRef.current?.(); }, [version]);
  useEffect(() => { if (nearBottom.current && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight; }, [events, session?.pendingInput, session?.queuedMessages?.length]);
  const transcript = useMemo(() => buildTranscript(events), [events]);
  const latestGroup = transcript.findLast(row => row.type === 'details');
  async function saveSettings(value) { try { setError(''); const updated = await api(`/sessions/${id}`, { method: 'PATCH', body: { model: value.model, effort: value.effort, permissionMode: value.permissionMode } }); setSession(updated); refresh(); } catch (e) { setError(e.message); } }
  async function stop() { setBusy(true); try { await api(`/sessions/${id}/stop`, { method: 'POST' }); refresh(); } catch (e) { setError(e.message); } finally { setBusy(false); } }
  if (loading) return <Loading label="Opening session…" />;
  if (!session) return <div className="page-padding"><ErrorNotice message={error} onRetry={refresh} /><a className="text-link" href="#/">Back to overview</a></div>;
  const project = projects.find(p => p.id === session.projectId); const isActive = activeStatuses.includes(session.status);
  return <div className="session-page"><div className="session-header"><a href={project ? `#/projects/${project.id}` : '#/'} className="icon-button" aria-label="Back to project"><ArrowLeft size={18} /></a><span className={`session-logo tile-${session.provider}`}><ProviderIcon id={session.provider} size={25} /></span><div className="session-title-block">{editTitle ? <form onSubmit={async e => { e.preventDefault(); try { const value = await api(`/sessions/${id}`, { method: 'PATCH', body: { title } }); setSession(value); setEditTitle(false); refresh(); } catch (error) { setError(error.message); } }}><input aria-label="Session name" autoFocus value={title} onChange={e => setTitle(e.target.value)} required maxLength={160} /><IconButton label="Save session name" icon={Check} type="submit" /><IconButton label="Cancel rename" icon={X} type="button" onClick={() => setEditTitle(false)} /></form> : <h1>{session.title || 'Untitled session'}<IconButton label="Rename session" icon={Pencil} onClick={() => { setTitle(session.title || ''); setEditTitle(true); }} /></h1>}<div className="session-subtitle">{project && <a href={`#/projects/${project.id}`}><Folder size={12} />{project.name}</a>}<span>·</span><span>{session.model || 'Provider default'}</span>{session.effort && <><span>·</span><span>{session.effort} effort</span></>}</div></div><div className="session-header-actions"><Status status={session.status} /><IconButton label="Session settings" icon={Settings2} onClick={() => setControls(!controls)} aria-expanded={controls} /><DeleteSessionButton session={session} label="Delete session" /></div></div>
    {controls && <div className="session-settings"><ModelControls providers={providers} value={session} onChange={saveSettings} disabled={isActive} showProvider={false} /><p>{isActive ? 'Model, effort, and permissions can be changed after the current turn ends.' : 'Changes apply to your next message.'}{session.permissionMode === 'bypass' && ' Tool approvals are bypassed.'}</p></div>}
    <div className="session-error"><ErrorNotice message={error || session.error} onRetry={error ? refresh : undefined} /></div>
    <div className="transcript-scroll" ref={scrollRef} onScroll={e => { const element = e.currentTarget; nearBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 140; }}><div className="transcript">
      <div className="conversation-start"><span />{formatDate(session.createdAt, true)}<span /></div>
      {!transcript.length && <Empty icon={MessageSquare} title="An open space for your next idea" description={`Ask ${session.provider === 'claude' ? 'Claude Code' : 'Codex'} to explore the project, make a change, or help you think it through.`} />}
      {transcript.map(row => row.type === 'message'
        ? <Message key={row.id} data={row.data} streaming={row.streaming} provider={session.provider} />
        : <ResponseDetails key={row.id} group={row} sessionUsage={row === latestGroup ? session.usage : null} />
      )}
      {session.status === 'running' && <div className="agent-working" role="status"><span className="working-dots"><i /><i /><i /></span><span>{session.provider === 'claude' ? 'Claude' : 'Codex'} is working</span></div>}
      {session.pendingInput && <InputCard key={session.pendingInput.id} sessionId={id} request={session.pendingInput} onDone={refresh} />}
      {session.status === 'interrupted' && <div className="inline-info">This turn was interrupted. Send a message to continue the conversation.</div>}
    </div></div>
    <div className="composer-area">
      <MessageQueue session={session} onChange={refresh} />
      <Composer id={id} status={session.status} onSent={() => { nearBottom.current = true; refresh(); }} onStop={stop} stopping={busy} />
      <div className="composer-footer"><span><Shield size={11} />{session.permissionMode === 'bypass' ? 'Approvals bypassed' : 'Approval required for protected actions'}</span><span>Runs in your project folder</span></div></div>
  </div>;
}

function Message({ data, streaming, provider }) {
  const { notify } = useWorkspace();
  const isUser = data.role === 'user';
  return <article className={`message message-${isUser ? 'user' : 'assistant'}`}><div className={`message-avatar ${isUser ? '' : `tile-${provider}`}`}>{isUser ? <User size={16} /> : <ProviderIcon id={provider} size={20} />}</div><div className="message-content"><div className="message-heading"><strong>{isUser ? 'You' : provider === 'claude' ? 'Claude Code' : 'Codex'}</strong>{streaming && <span>Writing…</span>}<IconButton label="Copy message" icon={Copy} onClick={async () => { try { await navigator.clipboard.writeText(data.text || ''); notify('Message copied'); } catch { notify('Your browser could not copy this message'); } }} /></div><div className="markdown"><ReactMarkdown remarkPlugins={[remarkGfm]}>{data.text || ''}</ReactMarkdown></div>{data.attachments?.length > 0 && <div className="message-attachments">{data.attachments.map((attachment, i) => <a key={attachment.id || i} href={`/api/attachments/${attachment.id}`} target="_blank" rel="noreferrer"><FileText size={15} />{attachment.name || 'Attachment'}<span>{attachment.size ? formatBytes(attachment.size) : ''}</span></a>)}</div>}</div></article>;
}

function formatUsage(usage) {
  const tokens = (usage?.inputTokens || 0) + (usage?.outputTokens || 0);
  const parts = [];
  if (tokens > 0) parts.push(`${tokens.toLocaleString()} ${tokens === 1 ? 'token' : 'tokens'}`);
  if (usage?.costUsd > 0) parts.push(`$${usage.costUsd.toFixed(3)}`);
  return parts.join(' · ');
}

function ResponseDetails({ group, sessionUsage }) {
  const [open, setOpen] = useState(false);
  const count = group.events.length;
  const total = formatUsage(sessionUsage);
  return <details className="event-details" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <ChevronRight size={15} />
      Response details
      <span className="event-count">{count} {count === 1 ? 'event' : 'events'}</span>
      {['failed', 'cancelled', 'interrupted'].includes(group.status) && <Status status={group.status} />}
    </summary>
    {open && <>
      <div className="event-list">
        {group.events.map(event => <EventDetails key={event.id} event={event} />)}
      </div>
      {total && <div className="session-usage">Session total <span>{total}</span></div>}
    </>}
  </details>;
}

// Codex thread/status/changed carries { type, activeFlags } instead of a string.
// Keep the full object in the event body and only render text in the summary.
function eventStatusLabel(status) {
  if (typeof status === 'string') return status;
  return typeof status?.type === 'string' ? status.type : '';
}

function EventDetails({ event }) {
  const [open, setOpen] = useState(false);
  const data = event.data || {};
  const status = eventStatusLabel(data.status);
  const webSearch = event.type === 'tool' && /^web[ _-]?search$/i.test(data.name);
  const labels = {
    tool: webSearch ? 'Web search' : data.name || 'Tool call',
    activity: data.name || 'Agent activity',
    provider: 'Raw provider event',
    status: `Session ${status || eventStatusLabel(data.to) || 'status changed'}`,
    error: 'Error details',
    input_response: 'Your response',
    input_request: data.title || 'Input requested',
    usage: 'Turn usage',
  };
  const Icon = webSearch ? Globe : event.type === 'tool' ? Terminal : event.type === 'activity' ? GitBranch : Code2;
  const state = event.type === 'usage' ? formatUsage(data) : event.type !== 'status' && status;
  return <details className={`event-row event-${event.type}`} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <ChevronRight size={13} /><Icon size={14} />
      <span>{labels[event.type] || event.type}</span>
      {state && <span className="event-state">{state}</span>}
      {data.parentId && <span className="event-state">subagent</span>}
    </summary>
    {open && <div className="event-body">
      {data.text && <div className="markdown"><ReactMarkdown remarkPlugins={[remarkGfm]}>{String(data.text)}</ReactMarkdown></div>}
      {data.input !== undefined && <><div className="code-label">Input</div><pre>{typeof data.input === 'string' ? data.input : JSON.stringify(data.input, null, 2)}</pre></>}
      {data.output !== undefined && <><div className="code-label">Output</div><pre>{typeof data.output === 'string' ? data.output : JSON.stringify(data.output, null, 2)}</pre></>}
      {!data.text && data.input === undefined && data.output === undefined && <pre>{JSON.stringify(data, null, 2)}</pre>}
    </div>}
  </details>;
}

function MessageQueue({ session, onChange }) {
  const { id, queuedMessages = [], queuePaused } = session;
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = queuedMessages.find(message => message.id === editing?.id);

  async function update(messageId, resume = false) {
    setBusy(true);
    setError('');
    try {
      await api(`/sessions/${id}/queue/${messageId}${resume ? '/resume' : ''}`, { method: resume ? 'POST' : 'DELETE' });
    } catch (e) { setError(e.message); }
    finally { setBusy(false); onChange(); }
  }

  return <>
    <ErrorNotice message={error} />
    {queuedMessages.length > 0 && <section className="message-queue" aria-label="Queued messages">
      <div className="queue-heading">
        <h2><ListOrdered size={16} />{queuePaused ? 'Queue paused' : 'Queued'} ({queuedMessages.length})</h2>
        {queuePaused
          ? <Button icon={Play} disabled={busy} onClick={() => update(queuedMessages[0].id, true)}>Resume queue</Button>
          : <span>Sends in order after this turn</span>}
      </div>
      <ol>
        {queuedMessages.map(message => <li key={message.id}>
          <div className="queue-message">
            {message.text && <p>{message.text}</p>}
            {message.attachments.map(file => <a key={file.id} href={`/api/attachments/${file.id}`}><Paperclip size={12} />{file.name}</a>)}
          </div>
          <IconButton icon={Pencil} label="Edit queued message" disabled={busy} onClick={() => { setError(''); setEditing(message); }} />
          <IconButton icon={Trash2} label="Delete queued message" disabled={busy} onClick={() => update(message.id)} />
        </li>)}
      </ol>
    </section>}
    {editing && <Modal title="Edit queued message" description={queuePaused || !current ? undefined : 'Delivery continues while you edit. Save before the message sends.'} onClose={() => setEditing(null)} wide>
      <Composer id={id} editing={editing} stale={current?.revision !== editing.revision}
        onCancel={() => setEditing(null)} onSent={() => { setEditing(null); onChange(); }} />
    </Modal>}
  </>;
}

function Composer({ id, status, onSent, onStop, stopping, editing, stale, onCancel }) {
  const [text, setText] = useState(() => editing?.text ?? readDraft(id));
  const [attachments, setAttachments] = useState(editing?.attachments || []);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const input = useRef(null);
  const queue = activeStatuses.includes(status);
  const action = editing ? 'Save changes' : queue ? 'Queue' : 'Send';
  const disabled = uploading || sending || stopping || stale;
  const canSubmit = !disabled && (text.trim() || attachments.length);
  useEffect(() => {
    if (!editing) try { localStorage.setItem(draftKey(id), text); } catch {}
  }, [id, text, editing]);

  async function upload(files) {
    if (!files.length || disabled) return;
    setUploading(true);
    setError('');
    try {
      const body = new FormData();
      Array.from(files).forEach(file => body.append('files', file));
      const result = await api(`/sessions/${id}/attachments`, { method: 'POST', body });
      setAttachments(old => [...old, ...result]);
    } catch (e) { setError(e.message); }
    finally { setUploading(false); }
  }

  async function send(event) {
    event.preventDefault();
    if (!canSubmit) return;
    setSending(true);
    setError('');
    try {
      const path = editing ? `queue/${editing.id}` : queue ? 'queue' : 'messages';
      const body = { text, attachmentIds: attachments.map(a => a.id), revision: editing?.revision };
      await api(`/sessions/${id}/${path}`, { method: editing ? 'PATCH' : 'POST', body });
      setText('');
      setAttachments([]);
      onSent();
    } catch (e) { setError(e.message); }
    finally { setSending(false); }
  }

  const placeholder = status === 'needs_input' ? 'Answer above, or queue a follow-up for later…'
    : queue ? 'Queue a follow-up for when your agent finishes…' : 'Ask a question or describe your next task…';
  return <>
    <ErrorNotice message={stale ? 'This message changed or left the queue. Copy any unsaved edits before closing.' : error} />
    <form className="composer" onSubmit={send} onDragOver={event => event.preventDefault()}
      onDrop={event => { event.preventDefault(); upload(event.dataTransfer.files); }}>
      <textarea aria-label={editing ? 'Queued message' : 'Message'} autoFocus={!!editing} placeholder={placeholder}
        value={text} readOnly={sending} onChange={e => setText(e.target.value)} rows={editing ? 5 : 2}
        onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(e); }} />
      {attachments.length > 0 && <div className="attachment-chips">
        {attachments.map(file => <span key={file.id}><FileText size={13} />{file.name}
          <button type="button" disabled={disabled} aria-label={`Remove ${file.name}`}
            onClick={() => setAttachments(attachments.filter(a => a.id !== file.id))}><X size={12} /></button>
        </span>)}
      </div>}
      <div className="composer-actions">
        <div>
          <input ref={input} className="visually-hidden" type="file" multiple disabled={disabled} aria-label="Attach files"
            onChange={e => { upload(e.target.files); e.target.value = ''; }} />
          <IconButton label="Attach files" icon={uploading ? Loader2 : Paperclip} disabled={disabled} onClick={() => input.current.click()} />
          <span>{uploading ? 'Uploading…' : `Ctrl / ⌘ + Enter to ${action.toLowerCase()}`}</span>
        </div>
        <div>
          {queue && <Button icon={Square} busy={stopping} onClick={onStop}>Stop</Button>}
          {editing && <Button onClick={onCancel}>Cancel</Button>}
          <Button type="submit" variant="primary" icon={editing ? Check : queue ? ListPlus : ArrowUp} busy={sending} disabled={!canSubmit}>{action}</Button>
        </div>
      </div>
    </form>
  </>;
}

function InputCard({ sessionId, request, onDone }) {
  const [answers, setAnswers] = useState({}); const [custom, setCustom] = useState({}); const [text, setText] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const permission = request.kind === 'permission';
  async function submit(decision) {
    setBusy(true); setError('');
    const combined = {};
    for (const question of request.questions || []) {
      const values = Array.isArray(answers[question.id]) ? answers[question.id] : answers[question.id] ? [answers[question.id]] : [];
      if (custom[question.id]?.trim()) values.push(custom[question.id].trim());
      combined[question.id] = question.multiSelect ? values : values.join('\n');
    }
    try { await api(`/sessions/${sessionId}/input`, { method: 'POST', body: { requestId: request.id, ...(permission ? { decision } : { answers: combined }), text } }); onDone(); }
    catch (e) { setError(e.message); setBusy(false); }
  }
  return <section className="input-card" aria-label={permission ? 'Approval request' : 'Agent questions'}><div className="input-card-heading"><span>{permission ? <Shield size={19} /> : <MessageSquare size={19} />}</span><div><div className="eyebrow">YOUR INPUT IS NEEDED</div><h3>{request.title || (permission ? 'Permission to continue' : 'A quick question before continuing')}</h3></div></div><ErrorNotice message={error} />{permission ? <><p className="input-description">The agent would like to use <strong>{request.toolName || 'a protected tool'}</strong>.</p>{request.input !== undefined && <pre className="permission-input">{typeof request.input === 'string' ? request.input : JSON.stringify(request.input, null, 2)}</pre>}</> : (request.questions || []).map(question => <fieldset className="question" key={question.id}><legend>{question.question}</legend>{question.multiSelect && <small>Select all that apply.</small>}<div className="question-options">{(question.options || []).map((option, index) => { const label = typeof option === 'string' ? option : option.label; const selected = question.multiSelect ? (answers[question.id] || []).includes(label) : answers[question.id] === label; return <label key={`${label}-${index}`} className={`question-option ${selected ? 'selected' : ''}`}><input type={question.multiSelect ? 'checkbox' : 'radio'} name={`question-${question.id}`} value={label} checked={selected} onChange={() => { setAnswers(old => ({ ...old, [question.id]: question.multiSelect ? (selected ? (old[question.id] || []).filter(value => value !== label) : [...(old[question.id] || []), label]) : label })); if (!question.multiSelect) setCustom(old => ({ ...old, [question.id]: '' })); }} /><span><strong>{label}</strong>{option.description && <small>{option.description}</small>}</span></label>; })}</div><label className="custom-answer-label">{question.options?.length ? 'Or write your own answer' : 'Your answer'}<textarea rows={2} placeholder="Type your answer…" value={custom[question.id] || ''} onChange={e => { setCustom({ ...custom, [question.id]: e.target.value }); if (!question.multiSelect) setAnswers(old => ({ ...old, [question.id]: '' })); }} /></label></fieldset>)}<Field label={permission ? 'Note to your agent (optional)' : 'Additional context (optional)'}><textarea rows={2} value={text} onChange={e => setText(e.target.value)} placeholder="Anything else the agent should know…" /></Field><div className="input-card-actions">{permission ? <><Button disabled={busy} onClick={() => submit('deny')}>Deny</Button><Button variant="primary" busy={busy} icon={Check} onClick={() => submit('allow')}>Allow</Button></> : <Button variant="primary" busy={busy} icon={ArrowUp} onClick={() => submit()}>Submit answers</Button>}</div></section>;
}
