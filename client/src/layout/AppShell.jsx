import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext.jsx';
import { Icon, initials, Modal, useToast } from '../components/ui.jsx';
import { Credit } from '../pages/LoginPage.jsx';
import { api } from '../api/client.js';
import NotificationBell from './NotificationBell.jsx';

// Role-aware navigation. Visibility is cosmetic: every route and API call is authorized by the server.
const NAV = [
  { to: '/app/assistant', label: 'Assistant', icon: 'chat', perm: 'chat.use' },
  { to: '/app/library', label: 'Knowledge Library', icon: 'library', perm: 'docs.read' },
  { to: '/app/upload', label: 'Upload Documents', icon: 'upload', perm: 'docs.upload' },
];
const ADMIN_NAV = [
  { to: '/app/access', label: 'Access & Members', icon: 'users', perm: 'members.invite' },
  { to: '/app/insights', label: 'Retrieval Insights', icon: 'chart', perm: 'insights.read' },
  { to: '/app/audit', label: 'Audit Log', icon: 'shield', perm: 'audit.read' },
];

function useMedia(query) {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const h = () => setMatch(m.matches);
    m.addEventListener('change', h);
    return () => m.removeEventListener('change', h);
  }, [query]);
  return match;
}

function JoinCompanyModal({ onClose }) {
  const { refresh } = useAuth();
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const toast = useToast();
  const submit = async (e) => {
    e.preventDefault();
    try {
      await api.acceptInvite(code);
      await refresh();
      toast('Joined the company', 'ok');
      onClose();
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <Modal title="Join another company" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p className="muted small">Enter an invite code issued to your email address.</p>
        <input className="input mono" placeholder="XXXX-XXXX-XXXX" value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
        {error && <div className="alert error">{error}</div>}
        <button className="btn primary" disabled={!code.trim()}>Join</button>
      </form>
    </Modal>
  );
}

export default function AppShell() {
  const { session, can, logout, switchCompany } = useAuth();
  const [open, setOpen] = useState(false);
  const [joining, setJoining] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  const toast = useToast();
  useEffect(() => setOpen(false), [loc.pathname]);
  const mobile = useMedia('(max-width: 900px)');

  const admin = ADMIN_NAV.filter((n) => can(n.perm));
  const onSwitch = async (e) => {
    if (e.target.value === '__join') return setJoining(true);
    try {
      await switchCompany(e.target.value);
      nav('/app/assistant');
      toast('Switched company', 'ok');
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  return (
    <div className="shell">
      <header className="topbar">
        <button className="btn ghost icon" onClick={() => setOpen(true)} aria-label="Open navigation"><Icon name="menu" /></button>
        <span className="brand-name">RAG <span>2.O</span></span>
        <span className="faint small grow" style={{ textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{session.company.name}</span>
        {mobile && <NotificationBell companyId={session.company.id} />}
      </header>
      {open && <div className="scrim" style={{ zIndex: 55 }} onClick={() => setOpen(false)} />}

      <aside className={`sidebar ${open ? 'open' : ''}`} aria-label="Main navigation">
        <div className="brand">
          <span className="brand-mark"><Icon name="core" /></span>
          <span className="brand-name">RAG <span>2.O</span></span>
          <span className="grow" />
          {!mobile && <NotificationBell companyId={session.company.id} />}
        </div>

        {session.memberships.length > 1 ? (
          <label className="company-switch">
            <span className="sr-only">Company</span>
            <select className="select sm" value={session.company.id} onChange={onSwitch}>
              {session.memberships.map((m) => <option key={m.companyId} value={m.companyId}>{m.name}</option>)}
              <option value="__join">+ Join another company…</option>
            </select>
          </label>
        ) : (
          <div className="company-chip">
            <div className="row-between">
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{session.company.name}</div>
                <div className="faint">{session.roleLabel}</div>
              </div>
              <button className="btn ghost sm icon" title="Join another company" aria-label="Join another company" onClick={() => setJoining(true)}><Icon name="plus" size={15} /></button>
            </div>
          </div>
        )}

        <nav className="nav" aria-label="Sections">
          <div className="nav-section panel-title">Workspace</div>
          {NAV.filter((n) => can(n.perm)).map((n) => (
            <NavLink key={n.to} to={n.to} className={({ isActive }) => (isActive ? 'active' : '')}>
              <Icon name={n.icon} /> {n.label}
            </NavLink>
          ))}
          {admin.length > 0 && <div className="nav-section panel-title">{can('org.manage') ? 'Administration' : 'Team'}</div>}
          {admin.map((n) => (
            <NavLink key={n.to} to={n.to} className={({ isActive }) => (isActive ? 'active' : '')}>
              <Icon name={n.icon} /> {n.label}
            </NavLink>
          ))}
        </nav>

        <nav className="nav nav-bottom" aria-label="Account">
          <NavLink to="/app/settings" className={({ isActive }) => (isActive ? 'active' : '')}><Icon name="settings" /> Settings</NavLink>
        </nav>

        <div className="sidebar-foot">
          <div className="user-chip">
            <span className="avatar" aria-hidden>{initials(session.user.name)}</span>
            <div className="grow" style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{session.user.name}</div>
              <div className="faint small" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {session.roleLabel}{session.groups.length ? ` · ${session.groups.map((g) => g.name).join(', ')}` : ''}
              </div>
            </div>
            <button className="btn ghost icon sm" onClick={logout} title="Sign out of this browser" aria-label="Sign out"><Icon name="logout" size={16} /></button>
          </div>
          <Credit />
        </div>
      </aside>

      <main className="main" id="main">
        <Outlet />
      </main>
      {joining && <JoinCompanyModal onClose={() => setJoining(false)} />}
    </div>
  );
}
