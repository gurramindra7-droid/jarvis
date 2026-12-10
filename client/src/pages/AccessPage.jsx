import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext.jsx';
import { api } from '../api/client.js';
import { Empty, Icon, Modal, Spinner, fullDate, initials, timeAgo, timeUntil, useToast } from '../components/ui.jsx';

function GroupsEditor({ member, groups, onClose, onSaved }) {
  const [sel, setSel] = useState(member.groups.map((g) => String(g.id)));
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const save = async () => {
    setBusy(true);
    try {
      await api.updateMember(member.id, { groups: sel });
      toast('Departments updated', 'ok');
      onSaved();
      onClose();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`Departments · ${member.user.name}`} onClose={onClose}>
      <div className="stack">
        <p className="muted small">Department membership grants access to documents restricted to those departments.</p>
        {groups.length ? (
          <div className="chips">
            {groups.map((g) => {
              const on = sel.includes(String(g.id));
              return <button key={g.id} type="button" aria-pressed={on} className={`chip-toggle ${on ? 'on' : ''}`} onClick={() => setSel(on ? sel.filter((x) => x !== String(g.id)) : [...sel, String(g.id)])}>{g.name}</button>;
            })}
          </div>
        ) : <p className="faint small">Create departments first.</p>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={save} disabled={busy}>{busy ? <Spinner /> : 'Save'}</button>
        </div>
      </div>
    </Modal>
  );
}

function CodeReveal({ email, code, expiresAt, onClose }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="stack">
      <p className="muted small">Send this one-time code to <b>{email}</b>. It is shown only once, works only for that email address and expires {fullDate(expiresAt)}.</p>
      <div className="row" style={{ gap: 10, flexWrap: 'nowrap' }}>
        <code className="input mono code-box">{code}</code>
        <button className="btn" onClick={() => navigator.clipboard?.writeText(code).then(() => setCopied(true))}><Icon name={copied ? 'check' : 'copy'} size={15} /> {copied ? 'Copied' : 'Copy'}</button>
      </div>
      <p className="faint small">They choose “Join with invite” on the sign-in screen (or “Join another company” if they already have an account).</p>
      <button className="btn primary" onClick={onClose}>Done</button>
    </div>
  );
}

function InviteDialog({ roles, groups, isAdmin, onClose, onCreated }) {
  const toast = useToast();
  const [form, setForm] = useState({ email: '', role: 'member', groups: [], note: '' });
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const selected = roles.find((r) => r.id === form.role);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api.createInvite({ ...form, note: form.note.trim() || undefined });
      setResult(r);
      onCreated();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const approveNow = async () => {
    setBusy(true);
    try {
      const r = await api.approveInvite(result.invite.id);
      setResult(r);
      onCreated();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  if (result?.code) {
    return <Modal title="Invitation ready" onClose={onClose}><CodeReveal email={result.invite.email} code={result.code} expiresAt={result.invite.expiresAt} onClose={onClose} /></Modal>;
  }
  if (result) {
    const inv = result.invite;
    return (
      <Modal title="Waiting for approval" onClose={onClose}>
        <div className="stack">
          <div className="alert warn"><Icon name="clock" size={16} /><span>The {inv.roleLabel} invitation for <b>{inv.email}</b> needs an administrator's approval. No code exists until it is approved.</span></div>
          {inv.canDecide && <p className="muted small">You are the only active administrator, so you can approve it yourself.</p>}
          {inv.selfApprovalBlocked && <p className="muted small">Another administrator must approve requests you make. They've been notified.</p>}
          {!isAdmin && <p className="muted small">Administrators have been notified. You'll get a notification when it's decided; the approving administrator receives the code.</p>}
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn ghost" onClick={onClose}>Close</button>
            {inv.canDecide && <button className="btn primary" onClick={approveNow} disabled={busy}>{busy ? <Spinner /> : 'Approve now'}</button>}
          </div>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title="Invite someone" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <label className="field">Work email<input className="input" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoFocus /></label>
        <label className="field">Role
          <select className="select" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
            {roles.map((r) => <option key={r.id} value={r.id}>{r.label}{r.needsApproval ? ' (needs admin approval)' : ''}</option>)}
          </select>
          <span className="faint small">{ROLE_HELP[form.role]}</span>
        </label>
        {groups.length > 0 && (
          <div className="field">Departments{!isAdmin && <span className="faint small"> (only departments you belong to)</span>}
            <div className="chips">
              {groups.map((g) => {
                const on = form.groups.includes(String(g.id));
                return <button key={g.id} type="button" aria-pressed={on} className={`chip-toggle ${on ? 'on' : ''}`} onClick={() => setForm({ ...form, groups: on ? form.groups.filter((x) => x !== String(g.id)) : [...form.groups, String(g.id)] })}>{g.name}</button>;
              })}
            </div>
          </div>
        )}
        {selected?.needsApproval && (
          <>
            <div className="alert info small"><Icon name="shield" size={15} /><span>{selected.label} invitations are reviewed by an administrator before a code is issued.</span></div>
            <label className="field">Reason for the request (optional)<textarea className="input" rows={2} maxLength={300} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></label>
          </>
        )}
        {error && <div className="alert error">{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? <Spinner /> : selected?.needsApproval ? 'Request approval' : 'Create invite'}</button>
        </div>
      </form>
    </Modal>
  );
}

function RejectDialog({ invite, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.rejectInvite(invite.id, reason.trim() || undefined);
      toast('Invitation rejected', 'ok');
      onDone();
      onClose();
    } catch (err) {
      toast(err.message, 'error');
      setBusy(false);
    }
  };
  return (
    <Modal title={`Reject ${invite.roleLabel} invite`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p className="muted small">{invite.email} will not be invited. {invite.createdBy?.name} will be notified.</p>
        <label className="field">Reason (optional, shared with the requester)<textarea className="input" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></label>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn danger" disabled={busy}>{busy ? <Spinner /> : 'Reject'}</button>
        </div>
      </form>
    </Modal>
  );
}

const STATUS_BADGE = {
  PENDING_ADMIN_APPROVAL: { label: 'Pending approval', cls: 'orange' },
  APPROVED: { label: 'Awaiting acceptance', cls: 'accent' },
  ACCEPTED: { label: 'Accepted', cls: 'ok' },
  REJECTED: { label: 'Rejected', cls: 'danger' },
  EXPIRED: { label: 'Expired', cls: '' },
  REVOKED: { label: 'Revoked', cls: '' },
};
const InviteStatus = ({ status }) => <span className={`badge ${STATUS_BADGE[status]?.cls || ''}`}>{STATUS_BADGE[status]?.label || status}</span>;
const ROLE_HELP = {
  admin: 'Manages members, access and every document.',
  manager: 'Uploads documents, manages their own and can invite colleagues.',
  member: 'Searches, asks and downloads authorized documents.',
  viewer: 'Searches and asks; cannot download originals.',
};

function InviteTable({ invites, empty, actions }) {
  if (!invites.length) return <Empty icon="inbox" title={empty} />;
  return (
    <div className="table-wrap">
      <table>
        <thead><tr><th>Invitee</th><th>Role</th><th>Status</th><th>Requested by</th><th>Timeline</th><th /></tr></thead>
        <tbody>
          {invites.map((i) => (
            <tr key={i.id}>
              <td>
                <div style={{ fontWeight: 500, overflowWrap: 'anywhere' }}>{i.email}</div>
                {i.groups.length > 0 && <div className="faint small">{i.groups.join(', ')}</div>}
                {i.note && <div className="faint small" title={i.note}>“{i.note.length > 80 ? `${i.note.slice(0, 80)}…` : i.note}”</div>}
              </td>
              <td className="nowrap">{i.roleLabel}</td>
              <td><InviteStatus status={i.status} />{i.rejectionReason && <div className="faint small">{i.rejectionReason}</div>}</td>
              <td className="small">{i.createdBy?.name || '–'}<div className="faint">{timeAgo(i.createdAt)}</div></td>
              <td className="small faint">
                {i.status === 'PENDING_ADMIN_APPROVAL' && <>Request expires {timeUntil(i.expiresAt)}</>}
                {i.status === 'APPROVED' && <>Approved by {i.approvedBy?.name || '–'} · code …{i.codeHint} · expires {timeUntil(i.expiresAt)}</>}
                {i.status === 'ACCEPTED' && <>Joined {timeAgo(i.acceptedAt)}</>}
                {i.status === 'REJECTED' && <>Rejected by {i.rejectedBy?.name || '–'} {timeAgo(i.rejectedAt)}</>}
                {i.status === 'REVOKED' && <>Revoked {timeAgo(i.revokedAt)}</>}
                {i.status === 'EXPIRED' && <>Expired {fullDate(i.expiresAt)}</>}
              </td>
              <td className="num nowrap">{actions(i)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function AccessPage() {
  const { session, can } = useAuth();
  const isAdmin = can('org.manage');
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [groups, setGroups] = useState([]);
  const [inv, setInv] = useState(null);
  const [editing, setEditing] = useState(null);
  const [inviting, setInviting] = useState(false);
  const [rejecting, setRejecting] = useState(null);
  const [revealed, setRevealed] = useState(null);
  const [newGroup, setNewGroup] = useState('');
  const [error, setError] = useState('');

  const tabs = [
    ...(isAdmin ? [{ id: 'members', label: 'Active Members' }, { id: 'approvals', label: 'Pending Manager Approvals' }] : []),
    { id: 'invitations', label: 'Invitations' },
    { id: 'closed', label: 'Rejected / Expired' },
  ];
  const tab = tabs.some((t) => t.id === params.get('tab')) ? params.get('tab') : tabs[0].id;
  const setTab = (id) => setParams({ tab: id }, { replace: true });
  useEffect(() => { document.getElementById(`tab-${tab}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [tab, inv]);

  const load = useCallback(async () => {
    try {
      const [i, g, m] = await Promise.all([api.invites(), api.groups(), isAdmin ? api.members() : Promise.resolve(null)]);
      setInv(i);
      setGroups(g.groups);
      setData(m);
    } catch (e) {
      setError(e.message);
    }
  }, [isAdmin]);
  useEffect(() => { load(); }, [load]);

  const update = async (m, body, msg) => {
    try {
      await api.updateMember(m.id, body);
      toast(msg, 'ok');
      load();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const approve = async (i) => {
    try {
      const r = await api.approveInvite(i.id);
      setRevealed({ email: i.email, code: r.code, expiresAt: r.invite.expiresAt });
      load();
    } catch (e) {
      toast(e.message, 'error');
      load();
    }
  };
  const revoke = async (i) => {
    if (!window.confirm(`Revoke the invitation for ${i.email}? The code stops working immediately.`)) return;
    try {
      await api.revokeInvite(i.id);
      toast('Invitation revoked', 'ok');
    } catch (e) {
      toast(e.message, 'error');
    }
    load();
  };
  const addGroup = async (e) => {
    e.preventDefault();
    if (!newGroup.trim()) return;
    try {
      await api.createGroup(newGroup.trim());
      setNewGroup('');
      load();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const removeGroup = async (g) => {
    if (!window.confirm(`Delete department "${g.name}"? Documents restricted to it will no longer be shared through it.`)) return;
    try {
      await api.deleteGroup(g.id);
      load();
    } catch (e) {
      toast(e.message, 'error');
    }
  };

  if (error) return <div className="page"><div className="alert error">{error}</div></div>;
  if (!inv || (isAdmin && !data)) return <div className="page"><div className="row muted"><Spinner /> Loading…</div></div>;

  const pending = inv.invites.filter((i) => i.status === 'PENDING_ADMIN_APPROVAL');
  const openInv = inv.invites.filter((i) => ['APPROVED', 'ACCEPTED'].includes(i.status) || (!isAdmin && i.status === 'PENDING_ADMIN_APPROVAL'));
  const closed = inv.invites.filter((i) => ['REJECTED', 'EXPIRED', 'REVOKED'].includes(i.status));
  const count = { members: data?.members.filter((m) => m.status === 'active').length, approvals: pending.length, invitations: inv.invites.filter((i) => i.status === 'APPROVED').length, closed: closed.length };
  const inviteGroups = isAdmin ? groups : groups.filter((g) => session.groups.some((s) => String(s.id) === String(g.id)));
  const canInvite = isAdmin || inv.policy.managersCanInvite;

  const inviteActions = (i) => (
    <>
      {i.canDecide && <button className="btn primary sm" onClick={() => approve(i)}>Approve</button>}
      {i.canDecide && <button className="btn ghost sm danger" onClick={() => setRejecting(i)}>Reject</button>}
      {i.selfApprovalBlocked && <span className="faint small">Needs another admin</span>}
      {i.canRevoke && i.status === 'APPROVED' && <button className="btn ghost sm danger" onClick={() => revoke(i)}>Revoke</button>}
      {i.canRevoke && i.status === 'PENDING_ADMIN_APPROVAL' && !i.canDecide && <button className="btn ghost sm danger" onClick={() => revoke(i)}>Withdraw</button>}
    </>
  );

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">{isAdmin ? 'Administration' : 'Team'}</div>
          <h1>Access &amp; Members</h1>
          <p>{isAdmin ? 'Roles and departments decide which documents each person can search, open and cite. Changes apply immediately.' : 'Invite colleagues as Members or Read-only users, or request a Document Manager invite for an administrator to approve.'}</p>
        </div>
        {canInvite
          ? <button className="btn primary" onClick={() => setInviting(true)}><Icon name="plus" size={16} /> Invite</button>
          : <span className="badge">Invitations by managers are turned off</span>}
      </div>

      <div className="tabbar" role="tablist" aria-label="Access sections">
        {tabs.map((t) => (
          <button key={t.id} role="tab" id={`tab-${t.id}`} aria-selected={tab === t.id} aria-controls={`panel-${t.id}`} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
            {t.label}{count[t.id] ? <span className={`tab-count ${t.id === 'approvals' ? 'orange' : ''}`}>{count[t.id]}</span> : null}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="stack" style={{ gap: 22 }}>
        {tab === 'members' && (
          <>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Member</th><th>Role</th><th>Departments</th><th>Status</th><th>Joined</th><th /></tr></thead>
                <tbody>
                  {data.members.map((m) => (
                    <tr key={m.id}>
                      <td>
                        <div className="row" style={{ flexWrap: 'nowrap' }}>
                          <span className="avatar">{initials(m.user.name)}</span>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 500 }}>{m.user.name}{m.isYou && <span className="faint"> (you)</span>}</div>
                            <div className="faint small" style={{ overflowWrap: 'anywhere' }}>{m.user.email}</div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <select className="select sm" style={{ width: 200 }} value={m.role} disabled={m.isYou} title={m.isYou ? 'You cannot change your own role' : ROLE_HELP[m.role]} aria-label={`Role for ${m.user.name}`} onChange={(e) => update(m, { role: e.target.value }, 'Role updated')}>
                          {data.roles.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                        </select>
                      </td>
                      <td>
                        <button className="btn ghost sm" onClick={() => setEditing(m)} aria-label={`Edit departments for ${m.user.name}`}>
                          {m.groups.length ? m.groups.map((g) => g.name).join(', ') : <span className="faint">None</span>}
                          <Icon name="plus" size={13} />
                        </button>
                      </td>
                      <td>{m.status === 'active' ? <span className="badge ok"><span className="dot" /> Active</span> : <span className="badge danger">Suspended</span>}</td>
                      <td className="faint nowrap">{timeAgo(m.joinedAt)}</td>
                      <td className="num">
                        {!m.isYou && (m.status === 'active'
                          ? <button className="btn ghost sm danger" onClick={() => window.confirm(`Suspend ${m.user.name}? They lose access immediately.`) && update(m, { status: 'suspended' }, 'Member suspended')}>Suspend</button>
                          : <button className="btn ghost sm" onClick={() => update(m, { status: 'active' }, 'Member reactivated')}>Reactivate</button>)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="grid-2">
              <div className="card">
                <h3 style={{ marginBottom: 12 }}>Roles</h3>
                <div className="role-list">
                  {data.roles.map((r) => (
                    <div key={r.id} className="role-item"><b>{r.label}</b><span className="muted small">{ROLE_HELP[r.id]}</span></div>
                  ))}
                </div>
              </div>
              <div className="card">
                <div className="card-head"><h3>Departments</h3></div>
                <form className="row" onSubmit={addGroup} style={{ flexWrap: 'nowrap', marginBottom: 12 }}>
                  <input className="input sm" placeholder="New department, e.g. Finance" value={newGroup} onChange={(e) => setNewGroup(e.target.value)} maxLength={60} aria-label="New department name" />
                  <button className="btn sm" disabled={!newGroup.trim()}>Add</button>
                </form>
                {groups.length === 0 ? <p className="faint small">Use departments to share restricted documents with whole teams.</p> : (
                  <table className="compact">
                    <tbody>
                      {groups.map((g) => (
                        <tr key={g.id}>
                          <td>{g.name}</td>
                          <td className="faint small nowrap">{g.members} member{g.members === 1 ? '' : 's'}</td>
                          <td className="num"><button className="btn ghost sm icon" aria-label={`Delete ${g.name}`} onClick={() => removeGroup(g)}><Icon name="trash" size={14} /></button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </>
        )}
        {tab === 'approvals' && (
          <>
            <p className="muted small">Document Manager and Administrator invitations stay here until an administrator approves or rejects them. Approving issues the one-time code to you; rejecting notifies the requester.</p>
            <InviteTable invites={pending} empty="No invitations are waiting for approval" actions={inviteActions} />
          </>
        )}
        {tab === 'invitations' && <InviteTable invites={openInv} empty={isAdmin ? 'No open invitations' : 'You have not invited anyone yet'} actions={inviteActions} />}
        {tab === 'closed' && <InviteTable invites={closed} empty="Nothing rejected, expired or revoked" actions={() => null} />}
      </div>

      {editing && <GroupsEditor member={editing} groups={groups} onClose={() => setEditing(null)} onSaved={load} />}
      {inviting && <InviteDialog roles={inv.roles} groups={inviteGroups} isAdmin={isAdmin} onClose={() => setInviting(false)} onCreated={load} />}
      {rejecting && <RejectDialog invite={rejecting} onClose={() => setRejecting(null)} onDone={load} />}
      {revealed && <Modal title="Invitation approved" onClose={() => setRevealed(null)}><CodeReveal {...revealed} onClose={() => setRevealed(null)} /></Modal>}
    </div>
  );
}
