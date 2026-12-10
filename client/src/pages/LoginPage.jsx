import { useState } from 'react';
import { useAuth } from '../auth/AuthContext.jsx';
import { Icon, Spinner } from '../components/ui.jsx';

export function Credit({ className = '' }) {
  return (
    <div className={`credit ${className}`}>
      Architected &amp; Engineered by
      <b>Gurram Indrasena Yadav</b>
    </div>
  );
}

export default function LoginPage({ onReplayIntro }) {
  const { login, register, notice, clearNotice } = useAuth();
  const [mode, setMode] = useState('signin'); // signin | create | join
  const [form, setForm] = useState({ name: '', email: '', password: '', companyName: '', inviteCode: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    clearNotice();
    setBusy(true);
    try {
      if (mode === 'signin') await login(form.email, form.password);
      else if (mode === 'create') await register({ name: form.name, email: form.email, password: form.password, companyName: form.companyName });
      else await register({ name: form.name, email: form.email, password: form.password, inviteCode: form.inviteCode });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const tab = (id, label) => (
    <button type="button" role="tab" aria-selected={mode === id} className={mode === id ? 'on' : ''} onClick={() => { setMode(id); setError(''); }}>
      {label}
    </button>
  );

  return (
    <div className="auth">
      <section className="auth-visual" aria-hidden="false">
        <div className="auth-grid" />
        <div className="auth-ring" />
        <div className="auth-orb" />
        <div className="brand" style={{ position: 'relative', zIndex: 1, padding: 0 }}>
          <span className="brand-mark"><Icon name="core" /></span>
          <span className="brand-name">RAG <span>2.O</span></span>
        </div>
        <div className="auth-copy">
          <div className="eyebrow">Enterprise knowledge intelligence</div>
          <h1>Your company's knowledge, <span>answered.</span></h1>
          <p>Ask questions across your organisation's documents and get grounded answers with exact citations — only from the files you're allowed to see.</p>
          <div className="auth-points">
            <span><Icon name="shield" /> Permission-aware retrieval</span>
            <span><Icon name="layers" /> Company isolation</span>
            <span><Icon name="file" /> Page-level citations</span>
          </div>
        </div>
        <div className="auth-credit row-between">
          <Credit />
          <button type="button" className="btn ghost sm" onClick={onReplayIntro}><Icon name="play" size={12} /> Replay intro</button>
        </div>
      </section>

      <section className="auth-form-side">
        <form className="auth-form" onSubmit={submit} noValidate>
          <div>
            <h2>{mode === 'signin' ? 'Sign in' : mode === 'create' ? 'Create a company workspace' : 'Join your company'}</h2>
            <p className="muted" style={{ marginTop: 6, fontSize: 14 }}>
              {mode === 'signin' && 'Welcome back. Sign in with your work account.'}
              {mode === 'create' && 'You will be the administrator of the new workspace.'}
              {mode === 'join' && 'Use the invite code your administrator sent to your email. Already have a RAG 2.O account with that email? Enter your existing password and the company is added to it.'}
            </p>
          </div>
          <div className="tabs" role="tablist" aria-label="Account options">
            {tab('signin', 'Sign in')}
            {tab('join', 'Join with invite')}
            {tab('create', 'New company')}
          </div>

          {notice && <div className="alert info" role="status"><Icon name="clock" size={16} />{notice}</div>}

          {mode !== 'signin' && (
            <label className="field">{mode === 'join' ? 'Full name (only needed for a new account)' : 'Full name'}
              <input className="input" autoComplete="name" value={form.name} onChange={set('name')} required={mode === 'create'} />
            </label>
          )}
          {mode === 'create' && (
            <label className="field">Company name
              <input className="input" autoComplete="organization" value={form.companyName} onChange={set('companyName')} required />
            </label>
          )}
          {mode === 'join' && (
            <label className="field">Invite code
              <input className="input mono" placeholder="XXXX-XXXX-XXXX" value={form.inviteCode} onChange={set('inviteCode')} required autoCapitalize="characters" />
            </label>
          )}
          <label className="field">Work email
            <input className="input" type="email" autoComplete="email" value={form.email} onChange={set('email')} required />
          </label>
          <label className="field">Password
            <input className="input" type="password" autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} minLength={8} value={form.password} onChange={set('password')} required />
            {mode !== 'signin' && <span className="faint small">At least 8 characters.</span>}
          </label>

          {error && <div className="alert error" role="alert"><Icon name="alert" size={16} />{error}</div>}

          <button className="btn primary block" disabled={busy} style={{ height: 42 }}>
            {busy ? <Spinner /> : mode === 'signin' ? 'Sign in' : mode === 'create' ? 'Create workspace' : 'Join company'}
          </button>
          <p className="faint small" style={{ textAlign: 'center' }}>
            Sessions use a secure HTTP-only cookie. You can sign out of every device from Settings → Security.
          </p>
        </form>
      </section>
    </div>
  );
}
