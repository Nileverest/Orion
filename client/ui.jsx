import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, ArrowUpRight, Check, ChevronDown, Circle, CircleHelp, Clock3, Loader2, Play, RefreshCw, Square, X, XCircle } from 'lucide-react';
import { api } from './api.js';

export function useResource(path, version = 0) {
  const [state, setState] = useState({ data: null, loading: true, error: '' });
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let ignore = false;
    setState(old => ({ ...old, loading: old.data === null, error: '' }));
    api(path).then(data => { if (!ignore) setState({ data, loading: false, error: '' }); }).catch(error => { if (!ignore) setState(old => ({ ...old, loading: false, error: error.message })); });
    return () => { ignore = true; };
  }, [path, version, refresh]);
  return { ...state, reload: () => setRefresh(n => n + 1) };
}

export const statusNames = { running: 'Running', needs_input: 'Needs input', finished: 'Finished', failed: 'Failed', idle: 'Ready', interrupted: 'Interrupted', cancelled: 'Cancelled' };
export function Status({ status, compact = false }) {
  return <span className={`status status-${status} ${compact ? 'compact' : ''}`} title={statusNames[status] || status}><span className="status-dot" />{!compact && (statusNames[status] || status)}</span>;
}

export function ProviderIcon({ id, size = 24 }) {
  return <span className={`provider-icon provider-${id}`} style={{ width: size, height: size }} aria-hidden="true">{id === 'claude' ? <svg viewBox="0 0 24 24"><path d="m12 2 1.3 6.1L18 4l-2.5 6 6.5-1-5.5 3.5 5 4-6.3-1.5 1.4 6.5-4.1-5.2-3 5.7-.2-6.7-6 2.9 4.3-5.1L1 11.6l6.5-1.1L3 5.5l6 2.8L9.5 2l2.5 6.1Z" fill="currentColor" /></svg> : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9"><path d="m9 7-5 5 5 5m6-10 5 5-5 5m-2-12-2 14" /></svg>}</span>;
}

export function Logo({ small = false }) {
  return <span className={`brand ${small ? 'small' : ''}`}><svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="m8 7 14 4-11 9 13 5M8 7l3 13m11-9 2 14" stroke="currentColor" strokeWidth="1.1" opacity=".5" /><circle cx="8" cy="7" r="3" fill="currentColor" /><circle cx="22" cy="11" r="2.7" fill="currentColor" /><circle cx="11" cy="20" r="2.6" fill="currentColor" /><circle cx="24" cy="25" r="2.3" fill="currentColor" /></svg>{!small && <span>orion<span className="brand-period">.</span></span>}</span>;
}

export function Button({ children, icon: Icon, variant = 'secondary', busy = false, className = '', type = 'button', ...props }) {
  return <button type={type} className={`button button-${variant} ${className}`} {...props} disabled={props.disabled || busy}>{busy ? <Loader2 className="spin" size={15} /> : Icon && <Icon size={15} />}{children}</button>;
}

export function IconButton({ icon: Icon, label, className = '', type = 'button', ...props }) {
  return <button type={type} className={`icon-button ${className}`} aria-label={label} title={label} {...props}><Icon size={17} /></button>;
}

export function ErrorNotice({ message, onRetry }) {
  if (!message) return null;
  return <div role="alert" className="error-notice"><AlertCircle size={17} /><span>{message}</span>{onRetry && <button onClick={onRetry}>Try again</button>}</div>;
}

export function Loading({ label = 'Loading workspace…' }) { return <div role="status" className="loading"><Loader2 size={20} className="spin" />{label}</div>; }

export function Empty({ icon: Icon = Circle, title, description, children }) {
  return <div className="empty-state"><div className="empty-icon"><Icon size={26} /></div><h3>{title}</h3>{description && <p>{description}</p>}{children}</div>;
}

export function Modal({ title, description, children, onClose, wide = false }) {
  const titleId = useId();
  const dialog = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement;
    const element = dialog.current;
    element?.showModal();
    const onCancel = event => { event.preventDefault(); closeRef.current(); };
    element?.addEventListener('cancel', onCancel);
    return () => { element?.removeEventListener('cancel', onCancel); previous?.focus?.(); };
  }, []);
  return <dialog ref={dialog} className={`modal ${wide ? 'modal-wide' : ''}`} aria-labelledby={titleId} aria-modal="true" onClick={event => { if (event.target === dialog.current) { const box = dialog.current.getBoundingClientRect(); if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) onClose(); } }}><div className="modal-heading"><div><h2 id={titleId}>{title}</h2>{description && <p>{description}</p>}</div><IconButton label="Close dialog" icon={X} onClick={onClose} /></div>{children}</dialog>;
}

export function Field({ label, hint, children, className = '' }) {
  const id = useId();
  return <div className={`field ${className}`}><label htmlFor={id}>{label}</label>{React.isValidElement(children) ? React.cloneElement(children, { id }) : children}{hint && <small>{hint}</small>}</div>;
}

export function ModelControls({ providers = [], value, onChange, disabled = false, showProvider = true }) {
  const provider = providers.find(p => p.id === value.provider);
  const models = provider?.models || [];
  const model = models.find(m => m.id === value.model) || models.find(m => m.isDefault) || models[0];
  const efforts = model?.efforts || [];
  function chooseProvider(id) {
    const nextProvider = providers.find(p => p.id === id);
    const nextModel = nextProvider?.models?.find(m => m.isDefault) || nextProvider?.models?.[0];
    onChange({ ...value, provider: id, model: nextModel?.id || '', effort: nextModel?.defaultEffort || nextModel?.efforts?.[0] || '' });
  }
  return <div className={`model-controls ${showProvider ? '' : 'without-provider'}`}>
    {showProvider && <Field label="Provider"><select disabled={disabled} value={value.provider || ''} onChange={event => chooseProvider(event.target.value)}>{!providers.length && <option value="">No providers available</option>}{providers.map(item => <option key={item.id} value={item.id}>{item.name}{!item.installed ? ' · Not installed' : ''}</option>)}</select></Field>}
    <Field label="Model"><select disabled={disabled} value={value.model || ''} onChange={event => { const next = models.find(m => m.id === event.target.value); onChange({ ...value, model: event.target.value, effort: next?.defaultEffort || next?.efforts?.[0] || '' }); }}><option value="">Provider default</option>{models.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
    <Field label="Reasoning effort"><select disabled={disabled || !efforts.length} value={value.effort || ''} onChange={event => onChange({ ...value, effort: event.target.value })}><option value="">Default</option>{efforts.map(effort => <option key={effort} value={effort}>{effort[0].toUpperCase() + effort.slice(1)}</option>)}</select></Field>
    <Field label="Permissions"><select disabled={disabled} value={value.permissionMode || 'default'} onChange={event => onChange({ ...value, permissionMode: event.target.value })}><option value="default">Ask for approval</option><option value="bypass">Bypass approvals</option></select></Field>
  </div>;
}

export function SectionHeading({ eyebrow, title, description, children }) {
  return <div className="section-heading"><div>{eyebrow && <div className="eyebrow">{eyebrow}</div>}<h1>{title}</h1>{description && <p>{description}</p>}</div>{children && <div className="heading-actions">{children}</div>}</div>;
}

export function ConfirmDialog({ title, description, onConfirm, onClose, label = 'Delete' }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <Modal title={title} description={description} onClose={onClose}><ErrorNotice message={error} /><div className="modal-actions"><Button onClick={onClose}>Cancel</Button><Button variant="danger" busy={busy} onClick={async () => { setBusy(true); try { await onConfirm(); onClose(); } catch (e) { setError(e.message); setBusy(false); } }}>{label}</Button></div></Modal>;
}
