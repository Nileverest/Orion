import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Activity, ArrowDownToLine, ArrowRight, ArrowUpRight, Bell, Check, ChevronRight, CircleCheck, Clock3, Folder, FolderPlus, Gauge, HelpCircle, LayoutDashboard, LogOut, Menu, MessageSquare, Monitor, Moon, Plus, RefreshCw, Search, Settings, Shield, Sparkles, Sun, Terminal, Timer, Trash2, X, Zap } from 'lucide-react';
import { api, activeStatuses, formatDate, navigate, relativeTime } from './api.js';
import { Button, ConfirmDialog, Empty, ErrorNotice, Field, IconButton, Loading, Logo, Modal, ModelControls, ProviderIcon, SectionHeading, Status, statusNames } from './ui.jsx';
import SessionPage, { NewSessionDialog } from './Session.jsx';
import ProjectsPage, { NewProjectDialog } from './Projects.jsx';
import JobsPage from './Jobs.jsx';

const WorkspaceContext = createContext(null);
export const useWorkspace = () => useContext(WorkspaceContext);

function notificationSound() {
  try {
    const Audio = window.AudioContext || window.webkitAudioContext;
    const context = new Audio();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'sine'; oscillator.frequency.setValueAtTime(720, context.currentTime);
    gain.gain.setValueAtTime(0.07, context.currentTime); gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.18);
    oscillator.connect(gain); gain.connect(context.destination); oscillator.start(); oscillator.stop(context.currentTime + 0.18);
    oscillator.onended = () => context.close();
  } catch { /* Some browsers require a user gesture before sound can play. */ }
}

export default function App() {
  const [user, setUser] = useState(undefined);
  const [bootError, setBootError] = useState('');
  const [route, setRoute] = useState(window.location.hash.slice(1) || '/');
  const [dashboard, setDashboard] = useState(null);
  const [projects, setProjects] = useState([]);
  const [preferences, setPreferences] = useState({ theme: 'dark', sound: false });
  const [version, setVersion] = useState(0);
  const [connection, setConnection] = useState('connecting');
  const [drawer, setDrawer] = useState(false);
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState('');
  const preferencesRef = useRef(preferences);
  const statuses = useRef(new Map());
  const boot = useCallback(() => { setBootError(''); api('/auth/me').then(setUser).catch(error => error.status === 401 ? setUser(null) : setBootError(error.message)); }, []);
  useEffect(boot, [boot]);
  useEffect(() => { const update = () => { setRoute(window.location.hash.slice(1) || '/'); setDrawer(false); }; window.addEventListener('hashchange', update); return () => window.removeEventListener('hashchange', update); }, []);
  useEffect(() => { preferencesRef.current = preferences; const query = window.matchMedia('(prefers-color-scheme: dark)'); const apply = () => { document.documentElement.dataset.theme = preferences.theme === 'system' ? (query.matches ? 'dark' : 'light') : preferences.theme; }; apply(); query.addEventListener('change', apply); return () => query.removeEventListener('change', apply); }, [preferences]);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 5000); return () => clearTimeout(timer); }, [notice]);
  const refresh = useCallback(() => setVersion(n => n + 1), []);
  useEffect(() => {
    if (!user) return;
    let ignore = false;
    Promise.all([api('/dashboard'), api('/projects'), api('/preferences')]).then(([nextDashboard, nextProjects, nextPreferences]) => {
      if (ignore) return;
      let shouldSound = false;
      for (const session of nextDashboard.sessions) {
        const before = statuses.current.get(session.id);
        if (before && before !== session.status && ['needs_input', 'finished', 'failed'].includes(session.status)) shouldSound = true;
        statuses.current.set(session.id, session.status);
      }
      if (shouldSound && preferencesRef.current.sound) notificationSound();
      setDashboard(nextDashboard); setProjects(nextProjects); setPreferences(nextPreferences); setBootError('');
    }).catch(error => { if (ignore) return; if (error.status === 401) setUser(null); else setBootError(error.message); });
    return () => { ignore = true; };
  }, [user, version]);
  useEffect(() => {
    if (!user) return;
    const events = new EventSource('/api/events');
    let debounce;
    events.onopen = () => { setConnection('connected'); refresh(); };
    events.onerror = () => setConnection('reconnecting');
    events.addEventListener('change', () => { if (!debounce) debounce = setTimeout(() => { debounce = null; refresh(); }, 350); });
    const poll = setInterval(refresh, 30000);
    const focus = () => refresh(); window.addEventListener('focus', focus);
    return () => { events.close(); clearTimeout(debounce); clearInterval(poll); window.removeEventListener('focus', focus); };
  }, [user, refresh]);
  const updatePreferences = async changes => { const result = await api('/preferences', { method: 'PATCH', body: changes }); setPreferences(result); if (changes.sound) notificationSound(); };
  const context = { user, dashboard, projects, providers: dashboard?.providers || [], version, refresh, notify: setNotice, preferences, updatePreferences, openSession: projectId => setDialog({ kind: 'session', projectId }), openProject: () => setDialog({ kind: 'project' }),
    requestSessionDeletion: session => setDialog({ kind: 'delete-session', session }),
  };
  if (user === undefined) return <div className="boot"><Logo /><ErrorNotice message={bootError} onRetry={boot} />{!bootError && <Loading />}</div>;
  if (!user) return <Login onLogin={setUser} />;
  const projectId = route.startsWith('/projects/') ? route.split('/')[2] : null;
  const sessionId = route.startsWith('/sessions/') ? route.split('/')[2] : null;
  const currentProject = projects.find(project => project.id === projectId);
  const pageTitle = sessionId ? 'Sessions' : route.startsWith('/projects') ? 'Projects' : route === '/jobs' ? 'Recurring jobs' : route === '/settings' ? 'Settings' : 'Overview';
  return <WorkspaceContext.Provider value={context}><div className="app-shell">
    {drawer && <button className="drawer-backdrop" aria-label="Close navigation" onClick={() => setDrawer(false)} />}
    <aside className={`sidebar ${drawer ? 'is-open' : ''}`}><div className="sidebar-brand"><a href="#/" aria-label="Orion home"><Logo /></a><span className="local-badge">LOCAL</span><IconButton className="mobile-only" label="Close navigation" icon={X} onClick={() => setDrawer(false)} /></div>
      <Button className="new-session-button" icon={Plus} variant="primary" onClick={() => context.openSession(projectId)}>New session<span className="key-hint">↗</span></Button>
      <div className="nav-label">WORKSPACE</div><nav aria-label="Main navigation"><NavItem href="/" current={route === '/'} icon={LayoutDashboard}>Overview</NavItem><NavItem href="/jobs" current={route === '/jobs'} icon={Clock3}>Recurring jobs{dashboard?.jobs?.filter(job => job.enabled).length > 0 && <span className="nav-count">{dashboard.jobs.filter(job => job.enabled).length}</span>}</NavItem></nav>
      <div className="nav-section-heading"><span className="nav-label">PROJECTS</span><IconButton label="Add project" icon={Plus} onClick={context.openProject} /></div>
      <nav className="projects-nav" aria-label="Projects">{projects.map(project => <NavItem key={project.id} href={`/projects/${project.id}`} current={project.id === projectId} icon={Folder}>{project.name}<span className="project-running">{dashboard?.sessions?.filter(s => s.projectId === project.id && activeStatuses.includes(s.status)).length || ''}</span></NavItem>)}{!projects.length && <button className="sidebar-empty" onClick={context.openProject}><FolderPlus size={15} />Add your first project</button>}</nav>
      <div className="nav-section-heading"><span className="nav-label">RECENT SESSIONS</span><MessageSquare size={13} /></div>
      <nav className="recent-nav" aria-label="Recent sessions">
        {dashboard?.sessions?.slice(0, 6).map(session => <div className="recent-entry" key={session.id}>
          <a href={`#/sessions/${session.id}`} className={`recent-link ${session.id === sessionId ? 'active' : ''}`}>
            <Status status={session.status} compact /><span>{session.title || 'Untitled session'}</span>
          </a>
          <DeleteSessionButton session={session} />
        </div>)}
        {!dashboard?.sessions?.length && <p className="sidebar-note">Your conversations will appear here.</p>}
      </nav>
      <div className="sidebar-bottom"><div className={`connection ${connection}`}><span />{connection === 'connected' ? 'Workspace connected' : connection === 'reconnecting' ? 'Reconnecting…' : 'Connecting…'}</div><NavItem href="/settings" current={route === '/settings'} icon={Settings}>Settings</NavItem><div className="profile"><span className="avatar">{user.username?.[0]?.toUpperCase() || 'S'}</span><div><strong>{user.username}</strong><small>Personal workspace</small></div><IconButton label="Sign out" icon={LogOut} onClick={async () => { try { await api('/auth/logout', { method: 'POST' }); setUser(null); setDashboard(null); } catch (e) { setNotice(e.message); } }} /></div></div>
    </aside>
    <div className="main-shell"><header className="topbar"><div className="breadcrumb"><IconButton className="mobile-only" label="Open navigation" icon={Menu} onClick={() => setDrawer(true)} /><span>Workspace</span><ChevronRight size={13} /><strong>{pageTitle}</strong>{currentProject && <><ChevronRight size={13} /><span>{currentProject.name}</span></>}</div><div className="topbar-right"><span className="private-label"><Shield size={13} />Self-hosted & private</span><IconButton label="Refresh workspace" icon={RefreshCw} onClick={refresh} /></div></header>
      <main id="main-content" className={sessionId ? 'session-main' : 'main-content'}><ErrorNotice message={bootError} onRetry={refresh} />{!dashboard && !bootError ? <Loading /> : sessionId ? <SessionPage key={sessionId} id={sessionId} /> : route.startsWith('/projects') ? <ProjectsPage key={projectId || 'all'} id={projectId} /> : route === '/jobs' ? <JobsPage /> : route === '/settings' ? <SettingsPage /> : <Dashboard />}</main>
      {!sessionId && <footer className="workspace-footer"><Logo small /><span>A little space to do your best work.</span><span>ORION WORKSPACE</span></footer>}
    </div>
    {notice && <div className="toast" role="status"><Check size={17} />{notice}<IconButton icon={X} label="Dismiss notification" onClick={() => setNotice('')} /></div>}
    {dialog?.kind === 'session' && <NewSessionDialog projectId={dialog.projectId} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'project' && <NewProjectDialog onClose={() => setDialog(null)} />}
    {dialog?.kind === 'delete-session' && <ConfirmDialog
      title={`Delete “${dialog.session.title || 'Untitled session'}”?`}
      description="This permanently removes the conversation, queued messages, and attachment records from Orion. Code changes, generated files, and uploads stay on disk."
      label="Delete session"
      onClose={() => setDialog(null)}
      onConfirm={async () => {
        const { id, projectId } = dialog.session;
        await api(`/sessions/${id}`, { method: 'DELETE' });
        if (sessionId === id) navigate(`/projects/${projectId}`);
        refresh();
        setNotice('Session deleted');
      }}
    />}
  </div></WorkspaceContext.Provider>;
}

function NavItem({ href, current, icon: Icon, children }) { return <a href={`#${href}`} className={`nav-item ${current ? 'active' : ''}`} aria-current={current ? 'page' : undefined}><Icon size={17} />{children}</a>; }

function Login({ onLogin }) {
  const [username, setUsername] = useState(''); const [password, setPassword] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  async function submit(event) { event.preventDefault(); setBusy(true); setError(''); try { onLogin(await api('/auth/login', { method: 'POST', body: { username, password } })); } catch (e) { setError(e.message); } finally { setBusy(false); } }
  return <div className="login-page"><div className="login-decoration" aria-hidden="true"><div className="orbit orbit-1" /><div className="orbit orbit-2" /><div className="orbit orbit-3" /><span className="orbit-star" /></div><div className="login-card"><Logo /><div className="eyebrow">YOUR PERSONAL AGENT WORKSPACE</div><h1>A place for<br />your next big idea.</h1><p>Sign in to bring your projects, agents, and everyday work together.</p><form onSubmit={submit}><ErrorNotice message={error} /><Field label="Username"><input autoComplete="username" required autoFocus value={username} onChange={event => setUsername(event.target.value)} /></Field><Field label="Password"><input type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)} /></Field><Button type="submit" variant="primary" busy={busy}>Sign in<ArrowRight size={16} /></Button></form><div className="login-footnote"><Shield size={14} />Your workspace. Your machine. Your credentials.</div></div><span className="login-corner">ORION WORKSPACE</span></div>;
}

function Dashboard() {
  const { dashboard, projects, openSession, openProject } = useWorkspace();
  const [query, setQuery] = useState(''); const [filter, setFilter] = useState('all');
  if (!dashboard) return null;
  const sessions = dashboard.sessions.filter(session => (filter === 'all' || (filter === 'active' ? activeStatuses.includes(session.status) : session.status === filter)) && `${session.title} ${projects.find(p => p.id === session.projectId)?.name || ''}`.toLowerCase().includes(query.toLowerCase()));
  const cards = [{ key: 'running', label: 'Running', icon: Activity, detail: 'Agents at work' }, { key: 'needs_input', label: 'Needs input', icon: MessageSquare, detail: 'Waiting for you' }, { key: 'finished', label: 'Finished', icon: CircleCheck, detail: 'Work completed' }, { key: 'failed', label: 'Failed', icon: HelpCircle, detail: 'Worth a look' }];
  const date = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date());
  return <div className="dashboard page-enter"><SectionHeading eyebrow={date} title="Workspace overview" description="A clear view of your agents and the work moving forward."><Button icon={FolderPlus} onClick={openProject}>Add project</Button><Button icon={Plus} variant="primary" onClick={() => openSession()}>New session</Button></SectionHeading>
    <div className="stats-grid">{cards.map(({ key, label, icon: Icon, detail }) => <button key={key} className={`stat-card stat-${key} ${filter === key ? 'selected' : ''}`} onClick={() => setFilter(filter === key ? 'all' : key)} aria-pressed={filter === key}><div className="stat-label"><span>{label}</span><Icon size={17} /></div><div className="stat-value">{dashboard.counts[key] || 0}</div><span className="stat-detail">{detail}</span></button>)}</div>
    <div className="other-statuses"><span>Also in your workspace</span>{['idle', 'interrupted', 'cancelled'].map(status => <button key={status} onClick={() => setFilter(filter === status ? 'all' : status)} aria-pressed={filter === status} className={filter === status ? 'selected' : ''}>{statusNames[status]}<strong>{dashboard.counts[status] || 0}</strong></button>)}</div>
    <div className="section-label"><div><Zap size={16} /><h2>Your providers</h2><span className="subtle">Connected to your local tools</span></div><a href="#/settings">Manage providers<ArrowUpRight size={14} /></a></div>
    <div className="providers-grid">{dashboard.providers.map(provider => <ProviderCard key={provider.id} provider={provider} />)}{!dashboard.providers.length && <Empty icon={Terminal} title="No providers available" description="Provider details will appear when the server connects to your local tools." />}</div>
    <div className="dashboard-lower"><section className="panel sessions-panel"><div className="panel-heading"><div><h2>Recent sessions</h2><span className="count-badge">{dashboard.sessions.length}</span></div><div className="search-field"><Search size={14} /><input aria-label="Search sessions" value={query} onChange={event => setQuery(event.target.value)} placeholder="Find a session…" /></div></div><div className="tabs" aria-label="Filter sessions">{[['all', 'All sessions'], ['active', 'Active'], ['finished', 'Finished']].map(([value, label]) => <button key={value} className={filter === value ? 'active' : ''} onClick={() => setFilter(value)}>{label}{value === 'active' && <span>{(dashboard.counts.running || 0) + (dashboard.counts.needs_input || 0)}</span>}</button>)}{!['all', 'active', 'finished'].includes(filter) && <button className="active" onClick={() => setFilter('all')}>{statusNames[filter] || filter}<X size={12} /></button>}</div>
      {sessions.length ? <div className="session-list">{sessions.slice(0, 12).map(session => <SessionRow key={session.id} session={session} project={projects.find(p => p.id === session.projectId)} />)}</div> : <Empty icon={MessageSquare} title={query || filter !== 'all' ? 'No matching sessions' : 'Good work starts with a conversation'} description={query || filter !== 'all' ? 'Try a different search or filter.' : 'Choose a project and give Claude Code or Codex something to work on.'}>{!query && filter === 'all' && <Button icon={Plus} onClick={() => openSession()}>Start a session</Button>}</Empty>}
      {sessions.length > 12 && <div className="panel-note">Showing 12 recent sessions. Open a project to see its full history.</div>}
    </section><section className="panel jobs-preview"><div className="panel-heading"><div><h2>On the schedule</h2></div><Clock3 size={16} /></div>{dashboard.jobs.length ? <div className="schedule-list">{dashboard.jobs.slice(0, 4).map(job => <a key={job.id} href="#/jobs" className="schedule-item"><span className={`schedule-icon ${job.enabled ? '' : 'muted'}`}>{job.kind === 'agent' ? <Sparkles size={17} /> : <Terminal size={17} />}</span><div><strong>{job.name}</strong><span>{job.enabled ? `Next: ${formatDate(job.nextRunAt, true)}` : 'Paused'}</span><code>{job.cron}</code></div><ChevronRight size={14} /></a>)}</div> : <Empty icon={Clock3} title="Make room for a routine" description="Schedule a prompt or program, and let Orion take care of the repeat work." />}
      <a className="panel-link" href="#/jobs">Manage recurring jobs<ArrowRight size={14} /></a><div className="workspace-tip"><span className="tip-orbit"><Sparkles size={19} /></span><div><strong>Pick up where you left off</strong><p>Your sessions stay here, even when you close this tab.</p></div></div></section></div>
  </div>;
}

export function DeleteSessionButton({ session, label }) {
  const { requestSessionDeletion } = useWorkspace();
  if (activeStatuses.includes(session.status)) return null;
  return <IconButton className="session-delete" icon={Trash2} aria-haspopup="dialog"
    label={label || `Delete session “${session.title || 'Untitled session'}”`}
    onClick={() => requestSessionDeletion(session)} />;
}

export function SessionRow({ session, project }) {
  return <div className="session-row">
    <a className="session-link" href={`#/sessions/${session.id}`}>
      <span className="session-provider"><ProviderIcon id={session.provider} size={22} /></span>
      <div className="session-row-main">
        <strong>{session.title || 'Untitled session'}</strong>
        <div>{project && <><Folder size={11} /><span>{project.name}</span><span className="meta-dot">·</span></>}<span>{session.model || (session.provider === 'claude' ? 'Claude Code' : 'Codex')}</span></div>
      </div>
      <div className="session-row-meta"><Status status={session.status} /><time dateTime={session.updatedAt}>{relativeTime(session.updatedAt)}</time></div>
      <ChevronRight className="row-arrow" size={15} />
    </a>
    <DeleteSessionButton session={session} />
  </div>;
}

function ProviderCard({ provider, settings = false }) {
  const { refresh, notify } = useWorkspace(); const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [confirmUpdate, setConfirmUpdate] = useState(false);
  async function update() { setBusy(true); setError(''); try { await api(`/providers/${provider.id}/update`, { method: 'POST' }); notify(`${provider.name} update completed`); refresh(); setConfirmUpdate(false); } catch (e) { setError(e.message); } finally { setBusy(false); } }
  const model = provider.models?.find(m => m.isDefault) || provider.models?.[0];
  return <article className={`provider-card ${!provider.installed ? 'provider-unavailable' : ''}`}><div className="provider-card-top"><span className={`provider-logo-tile tile-${provider.id}`}><ProviderIcon id={provider.id} size={30} /></span><div><h3>{provider.name}<span className="version-label">{provider.version ? `v${provider.version.replace(/^v/, '')}` : ''}</span></h3><p>{provider.id === 'claude' ? 'Thoughtful by design. Ready to build.' : 'From an idea to a working change.'}</p></div><span className={`availability ${provider.installed && !provider.error ? 'available' : ''}`}><span />{provider.installed ? provider.error ? 'Attention' : 'Available' : 'Not installed'}</span></div>
    <div className="provider-model"><span>DEFAULT MODEL</span><strong>{model?.name || 'Provider default'}</strong>{provider.models?.length > 0 && <span className="models-count">{provider.models.length} models</span>}</div>
    <div className="quota-section">{provider.quota?.supported && provider.quota.windows?.length ? provider.quota.windows.map((window, index) => <div className="quota-window" key={`${window.name}-${index}`}><div><span><Gauge size={12} />{window.name}</span><strong>{Math.round(window.usedPercent || 0)}% used</strong></div><div className="progress-track"><span style={{ width: `${Math.max(0, Math.min(100, window.usedPercent || 0))}%` }} /></div>{window.resetsAt && <small>Resets {formatDate(window.resetsAt, true)}</small>}</div>) : <div className="quota-unavailable"><Gauge size={14} /><span>{provider.quota?.message || 'Usage limits are not reported by this provider.'}</span></div>}{provider.quota?.supported && provider.quota?.message && <p className="quota-source">{provider.quota.message}</p>}</div>
    {provider.error && <p className="provider-error"><HelpCircle size={14} />{provider.error}</p>}
    {provider.updateAvailable && <div className="update-notice"><ArrowDownToLine size={14} /><span>{provider.latestVersion ? `Version ${provider.latestVersion} available` : 'An update is available'}</span>{settings ? <button onClick={() => setConfirmUpdate(true)}>Update</button> : <a href="#/settings">View</a>}</div>}
    {settings && provider.models?.length > 0 && <details className="model-details"><summary>Available models <ChevronRight size={13} /></summary><div>{provider.models.map(item => <div key={item.id}><strong>{item.name}</strong><code>{item.id}</code>{item.description && <p>{item.description}</p>}{item.efforts?.length > 0 && <small>Effort: {item.efforts.join(', ')}</small>}</div>)}</div></details>}
    {confirmUpdate && <Modal title={`Update ${provider.name}?`} description="This updates the local provider tool on the Orion host. Updates must be enabled on the server and the provider must be idle." onClose={() => setConfirmUpdate(false)}><ErrorNotice message={error} /><div className="modal-actions"><Button onClick={() => setConfirmUpdate(false)}>Cancel</Button><Button variant="primary" busy={busy} onClick={update}>Update provider</Button></div></Modal>}
  </article>;
}

function SettingsPage() {
  const { providers, preferences, updatePreferences, refresh, notify } = useWorkspace(); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  async function save(changes) { try { setError(''); await updatePreferences(changes); } catch (e) { setError(e.message); } }
  return <div className="settings-page page-enter"><SectionHeading eyebrow="MAKE YOURSELF AT HOME" title="Workspace settings" description="A few preferences to make this space your own." /><ErrorNotice message={error} /><section className="panel settings-panel"><div className="settings-section-title"><h2>Appearance</h2><p>Choose how Orion looks on your devices.</p></div><div className="theme-options">{[['dark', Moon, 'Dark'], ['light', Sun, 'Light'], ['system', Monitor, 'System']].map(([value, Icon, label]) => <button key={value} onClick={() => save({ theme: value })} className={`theme-option theme-${value} ${preferences.theme === value ? 'selected' : ''}`} aria-pressed={preferences.theme === value}><div className="theme-preview"><span /><div><i /><i /><i /></div></div><span><Icon size={15} />{label}{preferences.theme === value && <Check size={15} />}</span></button>)}</div><div className="setting-row"><div><h3>Notification sound</h3><p>A short sound when a session finishes or needs your attention.</p></div><button role="switch" aria-label="Notification sound" aria-checked={preferences.sound} className={`toggle ${preferences.sound ? 'on' : ''}`} onClick={() => save({ sound: !preferences.sound })}><span /></button></div></section><div className="section-label"><div><h2>Local providers</h2></div><Button icon={RefreshCw} busy={busy} onClick={async () => { setBusy(true); setError(''); try { await api('/providers/refresh', { method: 'POST' }); refresh(); notify('Provider information refreshed'); } catch (e) { setError(e.message); } finally { setBusy(false); } }}>Refresh providers</Button></div><div className="providers-grid settings-providers">{providers.map(provider => <ProviderCard key={provider.id} provider={provider} settings />)}</div><section className="settings-info"><Shield size={20} /><div><h3>A workspace that stays with you</h3><p>Conversations, project references, and schedules are stored on your Orion host. Sign in from another browser to continue your work. Provider updates happen only when you choose to run them.</p></div></section></div>;
}
