import { useCallback, useEffect, useMemo, useState } from 'react';
import { NavLink, Navigate, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api/client.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { applyAppearance, getAppearance } from '../lib/appearance.js';
import { Icon, Spinner, fullDate, initials, timeAgo, useToast } from '../components/ui.jsx';

const SECTIONS = [
  { id: 'profile', label: 'Profile', icon: 'user' },
  { id: 'appearance', label: 'Appearance', icon: 'palette' },
  { id: 'notifications', label: 'Notifications', icon: 'bell' },
  { id: 'security', label: 'Security', icon: 'lock' },
  { id: 'company', label: 'Company', icon: 'building', perm: 'org.manage' },
  { id: 'integrations', label: 'Integrations', icon: 'plug' },
];

/** Warn before closing the tab with unsaved edits. */
function useUnsavedGuard(dirty) {
  useEffect(() => {
    if (!dirty) return;
    const h = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);
}

function SaveBar({ dirty, busy, onSave, onDiscard }) {
  if (!dirty) return null;
  return (
    <div className="savebar" role="region" aria-label="Unsaved changes">
      <span><Icon name="alert" size={15} /> You have unsaved changes</span>
      <div className="row">
        <button type="button" className="btn ghost sm" onClick={onDiscard} disabled={busy}>Discard</button>
        <button type="button" className="btn primary sm" onClick={onSave} disabled={busy}>{busy ? <Spinner /> : 'Save changes'}</button>
      </div>
    </div>
  );
}

function Toggle({ checked, onChange, label, description, disabled }) {
  return (
    <label className={`toggle-row ${disabled ? 'disabled' : ''}`}>
      <span className="grow">
        <span className="toggle-label">{label}</span>
        {description && <span className="toggle-desc">{description}</span>}
      </span>
      <input type="checkbox" role="switch" className="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

function Choice({ name, value, options, onChange }) {
  return (
    <div className="choice" role="radiogroup" aria-label={name}>
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={value === o.id} className={value === o.id ? 'on' : ''} onClick={() => onChange(o.id)}>
          <b>{o.label}</b>
          {o.hint && <span>{o.hint}</span>}
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ profile
function Profile({ setDirty }) {
  const { session, refresh } = useAuth();
  const toast = useToast();
  const [name, setName] = useState(session.user.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dirty = name.trim() !== session.user.name;
  useEffect(() => setDirty(dirty), [dirty, setDirty]);
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await api.updateProfile({ name: name.trim() });
      await refresh();
      toast('Profile updated', 'ok');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="card">
        <div className="profile-head">
          <span className="avatar xl">{initials(name || session.user.name)}</span>
          <div>
            <h3>{session.user.name}</h3>
            <div className="faint small">{session.user.email}</div>
          </div>
        </div>
        <form className="stack form-narrow" onSubmit={(e) => { e.preventDefault(); if (dirty) save(); }}>
          <label className="field">Display name
            <input className="input" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} autoComplete="name" required />
          </label>
          <label className="field">Email
            <input className="input" value={session.user.email} readOnly aria-readonly="true" />
            <span className="faint small">Your email is your sign-in and invitation identity. It can't be changed here because email verification isn't set up on this server.</span>
          </label>
          {error && <div className="alert error">{error}</div>}
        </form>
      </div>
      <div className="card">
        <h3 style={{ marginBottom: 12 }}>Workspace</h3>
        <dl className="kv">
          <dt>Company</dt><dd>{session.company.name}</dd>
          <dt>Role</dt><dd>{session.roleLabel}</dd>
          <dt>Departments</dt><dd>{session.groups.length ? session.groups.map((g) => g.name).join(', ') : <span className="faint">None</span>}</dd>
          <dt>Other companies</dt><dd>{session.memberships.filter((m) => m.companyId !== session.company.id).map((m) => m.name).join(', ') || <span className="faint">None</span>}</dd>
        </dl>
        <p className="faint small" style={{ marginTop: 10 }}>Roles and departments are managed by your company administrators.</p>
      </div>
      <SaveBar dirty={dirty} busy={busy} onSave={save} onDiscard={() => setName(session.user.name)} />
    </>
  );
}

// ------------------------------------------------------------------ appearance
function Appearance() {
  const { session, refresh } = useAuth();
  const toast = useToast();
  const [prefs, setPrefs] = useState({ ...getAppearance(), ...(session.preferences || {}) });
  const update = async (patch) => {
    if (patch.theme) {
      // Theme is a device preference: applied and stored locally, not sent to the server.
      setPrefs({ ...prefs, ...patch });
      applyAppearance(patch);
      toast('Appearance saved', 'ok');
      return;
    }
    const before = prefs;
    const next = { ...prefs, ...patch };
    setPrefs(next);
    applyAppearance(next); // instant preview
    try {
      await api.updatePreferences(patch);
      refresh();
      toast('Appearance saved', 'ok');
    } catch (e) {
      setPrefs(before);
      applyAppearance(before);
      toast(e.message, 'error');
    }
  };
  return (
    <div className="card stack" style={{ gap: 22 }}>
      <div className="stack">
        <h3>Theme</h3>
        <Choice name="Theme" value={prefs.theme} onChange={(theme) => update({ theme })} options={[
          { id: 'system', label: 'Match system', hint: 'Follow your device setting' },
          { id: 'light', label: 'Light', hint: 'Warm paper tones' },
          { id: 'dark', label: 'Dark', hint: 'Easier on the eyes at night' },
        ]} />
        <p className="faint small">Saved on this device.</p>
      </div>
      <div className="stack">
        <h3>Motion</h3>
        <Choice name="Motion" value={prefs.motion} onChange={(motion) => update({ motion })} options={[
          { id: 'system', label: 'Match system', hint: 'Follow your device setting' },
          { id: 'reduce', label: 'Reduced', hint: 'No animated 3D scenes or transitions' },
          { id: 'full', label: 'Full', hint: 'All animations' },
        ]} />
        <p className="faint small">Applies to the interface, the 3D upload scene and the intro.</p>
      </div>
      <div className="stack">
        <h3>Density</h3>
        <Choice name="Density" value={prefs.density} onChange={(density) => update({ density })} options={[
          { id: 'comfortable', label: 'Comfortable', hint: 'More breathing room' },
          { id: 'compact', label: 'Compact', hint: 'More rows on screen' },
        ]} />
      </div>
      <p className="faint small">Saved to your account, so it follows you to every browser you sign in to.</p>
    </div>
  );
}

// ------------------------------------------------------------------ notifications
function Notifications() {
  const { session, refresh } = useAuth();
  const toast = useToast();
  const [n, setN] = useState(session.preferences?.notifications || { processing: true, invitations: true });
  const set = async (key, value) => {
    const before = n;
    setN({ ...n, [key]: value });
    try {
      await api.updatePreferences({ notifications: { [key]: value } });
      refresh();
      toast('Notification settings saved', 'ok');
    } catch (e) {
      setN(before);
      toast(e.message, 'error');
    }
  };
  const canInvite = session.permissions.includes('members.invite');
  return (
    <>
      <div className="card">
        <div className="card-head"><h3>In-app notifications</h3><span className="badge ok">Active</span></div>
        <div className="toggles">
          <Toggle label="Document processing" description="When documents you uploaded finish indexing or fail to process." checked={n.processing} onChange={(v) => set('processing', v)} disabled={!session.permissions.includes('docs.upload')} />
          <Toggle label="Invitations and approvals" description={canInvite ? 'Approval requests, approvals, rejections and accepted invitations.' : 'Only relevant for people who can invite others.'} checked={n.invitations} onChange={(v) => set('invitations', v)} disabled={!canInvite} />
        </div>
        <p className="faint small" style={{ marginTop: 10 }}>Notifications appear under the bell icon in the sidebar.</p>
      </div>
      <div className="card">
        <div className="card-head"><h3>Email notifications</h3><span className="badge">Not configured</span></div>
        <p className="muted small">This server has no email delivery set up, so nothing is sent by email. Invitation codes are shown once to the person who issues or approves them, who shares them with the invitee.</p>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ security
function Security() {
  const { logout, logoutAll } = useAuth();
  const toast = useToast();
  const [sessions, setSessions] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api.sessions().then((r) => setSessions(r.sessions)).catch((e) => toast(e.message, 'error')), [toast]);
  useEffect(() => { load(); }, [load]);
  const revoke = async (s) => {
    if (s.current) return logout();
    try {
      await api.revokeSession(s.id);
      toast('Session signed out', 'ok');
      load();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const all = async () => {
    if (!window.confirm('Sign out of every browser and device, including this one?')) return;
    setBusy(true);
    try {
      await logoutAll();
    } catch (e) {
      toast(e.message, 'error');
      setBusy(false);
    }
  };
  return (
    <>
      <div className="card">
        <div className="card-head">
          <h3>Active sessions</h3>
          <button className="btn sm" onClick={logout}><Icon name="logout" size={14} /> Sign out of this browser</button>
        </div>
        {!sessions ? <Spinner /> : (
          <ul className="session-list">
            {sessions.map((s) => (
              <li key={s.id}>
                <Icon name="globe" />
                <div className="grow">
                  <div>{s.device} {s.current && <span className="badge accent">This browser</span>}</div>
                  <div className="faint small">Signed in {fullDate(s.createdAt)} · active {timeAgo(s.lastSeenAt)}{s.ip ? ` · ${s.ip}` : ''}</div>
                </div>
                <button className="btn ghost sm danger" onClick={() => revoke(s)}>{s.current ? 'Sign out' : 'Revoke'}</button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="card danger-zone">
        <div className="card-head"><h3>Sign out everywhere</h3></div>
        <p className="muted small">Ends every session on every device immediately, including this one. Use it if you signed in on a shared computer or think someone else has access.</p>
        <button className="btn danger" style={{ marginTop: 12 }} onClick={all} disabled={busy}>{busy ? <Spinner /> : 'Sign out of all sessions'}</button>
      </div>
      <div className="card">
        <h3>Password &amp; two-factor authentication</h3>
        <p className="muted small" style={{ marginTop: 6 }}>Password changes and two-factor authentication are not available in this version. Contact your administrator if you need your access reset.</p>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ company (administrators)
function Company({ setDirty }) {
  const { refresh } = useAuth();
  const toast = useToast();
  const [saved, setSaved] = useState(null);
  const [form, setForm] = useState(null);
  const [domainsText, setDomainsText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const { company } = await api.companySettings();
      setSaved(company);
      setForm({ name: company.name, ...company.settings });
      setDomainsText(company.settings.inviteDomains.join(', '));
    } catch (e) {
      setError(e.message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  const domains = useMemo(() => domainsText.split(/[\s,]+/).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean), [domainsText]);
  const dirty = Boolean(saved && form) && (
    form.name.trim() !== saved.name || form.defaultAccessPolicy !== saved.settings.defaultAccessPolicy ||
    form.managersCanInvite !== saved.settings.managersCanInvite || Number(form.inviteTtlDays) !== saved.settings.inviteTtlDays ||
    domains.join(',') !== saved.settings.inviteDomains.join(',')
  );
  useEffect(() => setDirty(dirty), [dirty, setDirty]);
  if (error && !form) return <div className="alert error">{error}</div>;
  if (!form) return <Spinner />;
  const set = (k) => (v) => setForm({ ...form, [k]: v });
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const { company } = await api.updateCompanySettings({
        name: form.name.trim(), defaultAccessPolicy: form.defaultAccessPolicy, managersCanInvite: form.managersCanInvite,
        inviteTtlDays: Number(form.inviteTtlDays), inviteDomains: domains,
      });
      setSaved(company);
      setForm({ name: company.name, ...company.settings });
      setDomainsText(company.settings.inviteDomains.join(', '));
      await refresh();
      toast('Company settings saved', 'ok');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="card stack">
        <h3>Company profile</h3>
        <label className="field form-narrow">Company name
          <input className="input" value={form.name} maxLength={100} onChange={(e) => set('name')(e.target.value)} />
        </label>
        <p className="faint small">Workspace ID: <span className="mono">{saved.slug}</span> (fixed; used to prevent duplicate sign-ups)</p>
      </div>
      <div className="card stack">
        <h3>Default access for new uploads</h3>
        <Choice name="Default access" value={form.defaultAccessPolicy} onChange={set('defaultAccessPolicy')} options={[
          { id: 'restricted', label: 'Restricted (recommended)', hint: 'Only selected departments and people, plus admins and the uploader' },
          { id: 'company', label: 'Everyone in the company', hint: 'All active members can find and cite new files' },
        ]} />
        <p className="faint small">Used when an upload doesn't choose access explicitly; uploaders can still pick per upload. Existing documents are not changed.</p>
      </div>
      <div className="card stack">
        <h3>Invitations</h3>
        <div className="toggles">
          <Toggle label="Document Managers can invite" description="Managers may invite Members and Read-only users, and request Document Manager invites (always approved by an administrator)." checked={form.managersCanInvite} onChange={set('managersCanInvite')} />
        </div>
        <label className="field">Allowed email domains
          <input className="input" placeholder="Any domain (e.g. example.com, example.in)" value={domainsText} onChange={(e) => setDomainsText(e.target.value)} />
          <span className="faint small">Comma-separated. Leave empty to allow any domain. Applies to new invitations.</span>
        </label>
        <label className="field" style={{ maxWidth: 220 }}>Invitation lifetime (days)
          <input className="input" type="number" min={1} max={30} value={form.inviteTtlDays} onChange={(e) => set('inviteTtlDays')(e.target.value)} />
        </label>
        <p className="faint small">Document Manager and Administrator invitations always need an administrator's approval; with two or more administrators, someone other than the requester must approve.</p>
      </div>
      {error && <div className="alert error">{error}</div>}
      <SaveBar dirty={dirty} busy={busy} onSave={save} onDiscard={() => { setForm({ name: saved.name, ...saved.settings }); setDomainsText(saved.settings.inviteDomains.join(', ')); setError(''); }} />
    </>
  );
}

// ------------------------------------------------------------------ integrations
function Integrations() {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api.systemInfo().then(setInfo).catch((e) => setError(e.message)); }, []);
  if (error) return <div className="alert error">{error}</div>;
  if (!info) return <Spinner />;
  const Row = ({ icon, title, value, ok, okText = 'Connected', badText = 'Not configured' }) => (
    <div className="integ">
      <span className="integ-icon"><Icon name={icon} /></span>
      <div className="grow"><b>{title}</b><div className="faint small">{value}</div></div>
      {ok !== undefined && <span className={`badge ${ok ? 'ok' : 'warn'}`}><span className="dot" />{ok ? okText : badText}</span>}
    </div>
  );
  return (
    <>
      <div className="card">
        <div className="card-head"><h3>Services</h3><span className="faint small">Read-only · keys and addresses are never shown</span></div>
        <div className="integ-list">
          <Row icon="chat" title={`Answer generation · ${info.llm.provider}`} value={info.llm.model} ok={info.llm.configured} okText="API key set" badText="API key missing" />
          <Row icon="layers" title={`Embeddings · ${info.embeddings.provider}`} value={`${info.embeddings.model} (${info.embeddings.precision})`} />
          <Row icon="core" title={`Vector index · ${info.vectorStore.provider}`}
            value={info.vectorStore.index === 'building' ? 'Index is building: new documents become searchable when it is ready'
              : info.vectorStore.index === 'missing' ? 'Index does not exist yet: see deploy/RENDER_VERCEL.md, section 2'
              : info.vectorStore.index === 'failed' ? 'Index build failed: recreate it in Atlas'
              : 'Searches are restricted to each company and each person\'s documents'}
            ok={info.vectorStore.connected && (info.vectorStore.index || 'ready') === 'ready'}
            okText="Ready" badText={!info.vectorStore.connected ? 'Unreachable' : info.vectorStore.index === 'building' ? 'Building' : info.vectorStore.index === 'missing' ? 'Missing' : 'Not ready'} />
          {info.storage && <Row icon="folder" title={`Original files · ${info.storage.backend === 'gridfs' ? 'MongoDB GridFS' : 'Server disk'}`}
            value={info.storage.durable ? 'Kept in the database: survives restarts and redeploys' : 'Kept on the server disk: lost if the host resets its disk'}
            ok={info.storage.durable} okText="Durable" badText="Local disk" />}
          <Row icon="inbox" title="Email delivery" value={info.email.note} ok={info.email.configured} />
        </div>
      </div>
      <div className="card">
        <h3 style={{ marginBottom: 12 }}>Limits</h3>
        <dl className="kv">
          <dt>Upload size</dt><dd>{info.uploads.maxFileMb} MB per file, {info.uploads.maxFilesPerUpload} files per request</dd>
          <dt>Formats</dt><dd>{info.uploads.formats.join(', ')}</dd>
          {info.retrieval && <><dt>Retrieval</dt><dd>Top {info.retrieval.topK} passages · minimum similarity {Math.round(info.retrieval.minSimilarity * 100)}%</dd></>}
          {info.retrieval && <><dt>Chunking</dt><dd>{info.retrieval.chunkSize} characters, {info.retrieval.chunkOverlap} overlap</dd></>}
          {info.session && <><dt>Session lifetime</dt><dd>{info.session.lifetimeHours} hours</dd></>}
        </dl>
        <p className="faint small" style={{ marginTop: 10 }}>These are set by the server operator in <span className="mono">server/.env</span>.</p>
      </div>
    </>
  );
}

export default function SettingsPage() {
  const { section = 'profile' } = useParams();
  const { can } = useAuth();
  const nav = useNavigate();
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty);
  const visible = SECTIONS.filter((s) => !s.perm || can(s.perm));
  const current = visible.find((s) => s.id === section);
  if (!current) return <Navigate to="/app/settings/profile" replace />;

  const go = (e, id) => {
    if (dirty && id !== section && !window.confirm('Discard your unsaved changes?')) {
      e.preventDefault();
      return;
    }
    if (id !== section) setDirty(false);
  };
  const Body = { profile: Profile, appearance: Appearance, notifications: Notifications, security: Security, company: Company, integrations: Integrations }[current.id];

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Settings</div>
          <h1>{current.label}</h1>
        </div>
      </div>
      <div className="settings">
        <nav className="settings-nav" aria-label="Settings sections">
          {visible.map((s) => (
            <NavLink key={s.id} to={`/app/settings/${s.id}`} onClick={(e) => go(e, s.id)} className={({ isActive }) => (isActive ? 'active' : '')}>
              <Icon name={s.icon} size={16} /> {s.label}
            </NavLink>
          ))}
        </nav>
        <div className="settings-body stack" style={{ gap: 16 }} key={current.id}>
          <Body setDirty={setDirty} onNavigate={nav} />
        </div>
      </div>
    </div>
  );
}
