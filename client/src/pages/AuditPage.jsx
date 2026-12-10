import { useEffect, useState } from 'react';
import { api } from '../api/client.js';
import { Empty, Spinner, fullDate } from '../components/ui.jsx';

const LABELS = {
  'company.created': 'Workspace created',
  'member.joined': 'Member joined',
  'member.role_changed': 'Role changed',
  'member.status_changed': 'Member status changed',
  'member.groups_changed': 'Departments changed',
  'invite.created': 'Invite created',
  'invite.revoked': 'Invite revoked',
  'group.created': 'Department created',
  'group.deleted': 'Department deleted',
  'doc.uploaded': 'Document uploaded',
  'doc.version_uploaded': 'New document version',
  'doc.upload_rejected': 'Upload rejected',
  'doc.deleted': 'Document deleted',
  'doc.access_changed': 'Document access changed',
  'doc.downloaded': 'Document downloaded',
  'doc.reprocessed': 'Document re-indexed',
  'doc.access_denied': 'Document access denied',
  'doc.manage_denied': 'Document change denied',
  'authz.denied': 'Permission denied',
  'auth.login': 'Signed in',
  'auth.login_failed': 'Failed sign-in',
};
const FILTERS = [['', 'All events'], ['doc', 'Documents'], ['member', 'Members'], ['invite', 'Invites'], ['auth', 'Sign-ins'], ['group', 'Departments']];

function describe(e) {
  const m = e.meta || {};
  if (e.action === 'member.role_changed' || e.action === 'member.status_changed') return `${m.from} → ${m.to}`;
  if (e.action === 'doc.access_changed') return `${m.before?.accessPolicy} → ${m.after?.accessPolicy}`;
  if (e.action === 'doc.upload_rejected') return m.reason;
  if (m.role) return `role: ${m.role}`;
  return '';
}

export default function AuditPage() {
  const [filter, setFilter] = useState(() => {
    const o = new URLSearchParams(window.location.search).get('outcome');
    return { action: '', outcome: ['success', 'denied', 'failure'].includes(o) ? o : '', page: 1 };
  });
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setData(null);
    api.audit({ ...filter, limit: 50 }).then(setData).catch((e) => setError(e.message));
  }, [filter]);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Administration</div>
          <h1>Audit Log</h1>
          <p>Security-relevant activity in this company. Document contents, passwords and secrets are never recorded.</p>
        </div>
      </div>
      <div className="toolbar">
        <div className="segmented" role="tablist">
          {FILTERS.map(([k, l]) => <button key={k} role="tab" aria-selected={filter.action === k} className={filter.action === k ? 'on' : ''} onClick={() => setFilter({ ...filter, action: k, page: 1 })}>{l}</button>)}
        </div>
        <select className="select sm" style={{ width: 'auto' }} value={filter.outcome} onChange={(e) => setFilter({ ...filter, outcome: e.target.value, page: 1 })} aria-label="Outcome">
          <option value="">Any outcome</option>
          <option value="success">Success</option>
          <option value="denied">Denied</option>
          <option value="failure">Failure</option>
        </select>
      </div>
      {error && <div className="alert error">{error}</div>}
      <div className="table-wrap">
        {!data ? <div style={{ padding: 20 }} className="row muted"><Spinner /> Loading…</div> : data.items.length === 0 ? <Empty icon="shield" title="No events" /> : (
          <>
            <table>
              <thead><tr><th>When</th><th>Event</th><th>Actor</th><th>Target</th><th>Details</th><th>Outcome</th></tr></thead>
              <tbody>
                {data.items.map((e) => (
                  <tr key={e.id}>
                    <td className="faint nowrap small">{fullDate(e.at)}</td>
                    <td>{LABELS[e.action] || e.action}</td>
                    <td className="small">{e.actorEmail || '–'}</td>
                    <td className="small" style={{ maxWidth: 280, overflowWrap: 'anywhere' }}>{e.targetLabel || '–'}</td>
                    <td className="faint small">{describe(e)}</td>
                    <td>{e.outcome === 'success' ? <span className="badge ok">Success</span> : e.outcome === 'denied' ? <span className="badge danger">Denied</span> : <span className="badge warn">Failure</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="pager">
              <span>{data.total} events</span>
              <div className="row">
                <button className="btn sm" disabled={data.page <= 1} onClick={() => setFilter({ ...filter, page: data.page - 1 })}>Newer</button>
                <span>Page {data.page} of {Math.max(1, data.pages)}</span>
                <button className="btn sm" disabled={data.page >= data.pages} onClick={() => setFilter({ ...filter, page: data.page + 1 })}>Older</button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
