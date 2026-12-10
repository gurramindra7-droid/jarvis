import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api/client.js';
import { useAuth } from '../auth/AuthContext.jsx';
import DocumentDrawer from '../components/DocumentDrawer.jsx';
import { AccessBadge, Empty, FileIcon, Icon, Spinner, StatusBadge, fmtBytes, timeAgo } from '../components/ui.jsx';

const ACTIVE = ['uploaded', 'queued', 'processing'];
const SORTS = { updated: 'Last updated', created: 'Uploaded', name: 'Name', size: 'Size' };

export default function LibraryPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const [meta, setMeta] = useState(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState(params.get('q') || '');
  const abortRef = useRef(null);

  const filters = {
    q: params.get('q') || '',
    type: params.get('type') || '',
    status: params.get('status') || '',
    access: params.get('access') || '',
    group: params.get('group') || '',
    sort: params.get('sort') || 'updated',
    order: params.get('order') || 'desc',
    page: Number(params.get('page') || 1),
  };
  const openId = params.get('doc');
  const setFilter = (k, v) => {
    const next = new URLSearchParams(params);
    v ? next.set(k, v) : next.delete(k);
    if (k !== 'page' && k !== 'doc') next.delete('page');
    setParams(next, { replace: true });
  };

  useEffect(() => { api.docMeta().then(setMeta).catch((e) => setError(e.message)); }, []);

  const load = useCallback(() => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const { page, ...rest } = filters;
    return api.documents({ ...rest, page, limit: 20 }, ctrl.signal)
      .then((r) => { setData(r); setError(''); })
      .catch((e) => e.name !== 'AbortError' && setError(e.message));
  }, [params.toString()]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

  // debounce search box -> URL
  useEffect(() => {
    const t = setTimeout(() => q !== filters.q && setFilter('q', q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  // poll documents that are still being processed
  useEffect(() => {
    const pending = (data?.items || []).filter((d) => ACTIVE.includes(d.status)).map((d) => d.id);
    if (!pending.length) return;
    const t = setTimeout(async () => {
      try {
        const { items } = await api.docStatus(pending);
        const byId = new Map(items.map((i) => [String(i.id), i]));
        setData((cur) => cur && { ...cur, items: cur.items.map((d) => (byId.has(String(d.id)) ? { ...d, ...byId.get(String(d.id)) } : d)) });
      } catch {}
    }, 2500);
    return () => clearTimeout(t);
  }, [data]);

  const sortBy = (key) => {
    const next = new URLSearchParams(params);
    if (filters.sort === key) next.set('order', filters.order === 'asc' ? 'desc' : 'asc');
    else { next.set('sort', key); next.set('order', key === 'name' ? 'asc' : 'desc'); }
    setParams(next, { replace: true });
  };
  const sortMark = (key) => (filters.sort === key ? (filters.order === 'asc' ? ' ↑' : ' ↓') : '');
  const anyFilter = filters.q || filters.type || filters.status || filters.access || filters.group;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Knowledge Library</div>
          <h1>Documents</h1>
          <p>Every file you're authorized to see. Results, previews and AI answers are all scoped to your permissions.</p>
        </div>
        {can('docs.upload') && <Link className="btn primary" to="/app/upload"><Icon name="upload" size={16} /> Upload documents</Link>}
      </div>

      <div className="toolbar" role="search">
        <label className="search">
          <Icon name="search" />
          <span className="sr-only">Search documents</span>
          <input className="input" placeholder="Search by name or folder…" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <select className="select" aria-label="Format" value={filters.type} onChange={(e) => setFilter('type', e.target.value)}>
          <option value="">All formats</option>
          {meta?.formats.map((f) => <option key={f.ext} value={f.ext}>{f.label} (.{f.ext})</option>)}
        </select>
        <select className="select" aria-label="Status" value={filters.status} onChange={(e) => setFilter('status', e.target.value)}>
          <option value="">Any status</option>
          {meta?.statuses.map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
        </select>
        <select className="select" aria-label="Access" value={filters.access} onChange={(e) => setFilter('access', e.target.value)}>
          <option value="">Any access</option>
          <option value="company">Company-wide</option>
          <option value="restricted">Restricted</option>
        </select>
        {meta?.groups.length > 0 && (
          <select className="select" aria-label="Department" value={filters.group} onChange={(e) => setFilter('group', e.target.value)}>
            <option value="">All departments</option>
            {meta.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        )}
        <select className="select" aria-label="Sort" value={filters.sort} onChange={(e) => setFilter('sort', e.target.value)}>
          {Object.entries(SORTS).map(([k, v]) => <option key={k} value={k}>Sort: {v}</option>)}
        </select>
      </div>

      {error && <div className="alert error">{error}</div>}

      <div className="table-wrap">
        {!data ? (
          <div style={{ padding: 16 }} className="stack">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ height: 40 }} />)}</div>
        ) : data.items.length === 0 ? (
          anyFilter ? (
            <Empty icon="search" title="No documents match these filters" action={<button className="btn sm" onClick={() => { setQ(''); setParams({}, { replace: true }); }}>Clear filters</button>} />
          ) : (
            <Empty icon="library" title="No documents yet" action={can('docs.upload') ? <Link className="btn primary sm" to="/app/upload"><Icon name="upload" size={15} /> Upload documents</Link> : null}>
              {can('docs.upload') ? 'Upload PDFs, Word, Excel, PowerPoint, CSV, JSON or text files to build your knowledge base.' : 'No documents have been shared with you yet.'}
            </Empty>
          )
        ) : (
          <>
            <table>
              <thead>
                <tr>
                  <th className="sortable" onClick={() => sortBy('name')} aria-sort={filters.sort === 'name' ? (filters.order === 'asc' ? 'ascending' : 'descending') : 'none'}>Document{sortMark('name')}</th>
                  <th>Status</th>
                  <th>Access</th>
                  <th className="sortable num" onClick={() => sortBy('size')}>Size{sortMark('size')}</th>
                  <th>Uploaded by</th>
                  <th className="sortable" onClick={() => sortBy('updated')}>Updated{sortMark('updated')}</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((d) => (
                  <tr key={d.id} className={`clickable ${openId === String(d.id) ? 'selected' : ''}`} onClick={() => setFilter('doc', d.id)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setFilter('doc', d.id)}>
                    <td>
                      <div className="file-cell">
                        <FileIcon ext={d.ext} />
                        <div style={{ minWidth: 0 }}>
                          <div className="file-name">{d.title}</div>
                          <div className="file-path">{d.path.includes('/') ? d.path.slice(0, d.path.lastIndexOf('/')) : d.format}{d.version > 1 ? ` · v${d.version}` : ''}</div>
                        </div>
                      </div>
                    </td>
                    <td><StatusBadge status={d.status} title={d.error} progress={d.progress} stage={d.stage} /></td>
                    <td><AccessBadge doc={d} /></td>
                    <td className="num faint">{fmtBytes(d.size)}</td>
                    <td className="faint nowrap">{d.uploadedBy?.name || '–'}</td>
                    <td className="faint nowrap" title={new Date(d.updatedAt).toLocaleString()}>{timeAgo(d.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="pager">
              <span>{data.total} document{data.total === 1 ? '' : 's'}</span>
              <div className="row">
                <button className="btn sm" disabled={data.page <= 1} onClick={() => setFilter('page', String(data.page - 1))}>Previous</button>
                <span>Page {data.page} of {Math.max(data.pages, 1)}</span>
                <button className="btn sm" disabled={data.page >= data.pages} onClick={() => setFilter('page', String(data.page + 1))}>Next</button>
              </div>
            </div>
          </>
        )}
        {data && !data.items && <Spinner />}
      </div>

      {openId && meta && <DocumentDrawer id={openId} groups={meta.groups} onClose={() => setFilter('doc', '')} onChanged={load} />}
    </div>
  );
}
