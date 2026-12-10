import { useEffect, useState } from 'react';
import { api } from '../api/client.js';
import AccessPicker from './AccessPicker.jsx';
import { AccessBadge, Drawer, FileIcon, Icon, Spinner, StatusBadge, fmtBytes, fullDate, useToast } from './ui.jsx';

export default function DocumentDrawer({ id, groups, onClose, onChanged }) {
  const toast = useToast();
  const [doc, setDoc] = useState(null);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(null);
  const [access, setAccess] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = () =>
    api.document(id)
      .then((r) => {
        setDoc(r.document);
        setAccess({
          accessPolicy: r.document.accessPolicy,
          allowedGroups: r.document.groups.map((g) => String(g.id)),
          allowedUsers: (r.document.allowedUsers || []).map((u) => String(u.id)),
        });
      })
      .catch((e) => setError(e.status === 404 ? 'This document does not exist or you no longer have access to it.' : e.message));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  // keep the status/progress fresh while the document is being processed
  useEffect(() => {
    if (!doc || !['uploaded', 'queued', 'processing'].includes(doc.status)) return;
    const t = setTimeout(load, 3000);
    return () => clearTimeout(t);
  }, [doc]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (doc?.status === 'indexed' || (doc && doc.chunkCount)) api.preview(id, { limit: 4 }).then(setPreview).catch(() => setPreview({ chunks: [] }));
  }, [doc?.status, id]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveAccess = async () => {
    setSaving(true);
    try {
      await api.setAccess(id, access);
      toast('Access updated. Changes apply to search and answers immediately.', 'ok');
      await load();
      onChanged();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };
  const retry = async () => {
    try {
      await api.reprocess(id);
      toast('Queued for processing', 'ok');
      await load();
      onChanged();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const remove = async () => {
    if (!window.confirm(`Delete "${doc.title}"? It will be removed from the library and from all future answers.`)) return;
    try {
      await api.deleteDocument(id);
      toast('Document deleted', 'ok');
      onChanged();
      onClose();
    } catch (e) {
      toast(e.message, 'error');
    }
  };

  if (error) return <Drawer title="Document" onClose={onClose}><div className="alert warn"><Icon name="lock" size={16} />{error}</div></Drawer>;
  if (!doc) return <Drawer title="Loading…" onClose={onClose}><div className="row muted"><Spinner /> Loading document…</div></Drawer>;

  const dirty = access && JSON.stringify(access) !== JSON.stringify({ accessPolicy: doc.accessPolicy, allowedGroups: doc.groups.map((g) => String(g.id)), allowedUsers: (doc.allowedUsers || []).map((u) => String(u.id)) });
  const s = doc.stats || {};
  const structure = [s.pages && `${s.pages} pages`, s.sheets?.length && `Sheets: ${s.sheets.join(', ')}`, s.slides && `${s.slides} slides`, s.rows && `${s.rows} rows`, s.sections && `${s.sections} sections`].filter(Boolean).join(' · ');

  return (
    <Drawer
      title={doc.title}
      subtitle={doc.path !== doc.title ? doc.path : null}
      icon={<FileIcon ext={doc.ext} />}
      onClose={onClose}
      actions={doc.canDownload ? <a className="btn sm" href={api.downloadUrl(id)} download><Icon name="download" size={15} /> Download</a> : null}
    >
      <div className="row"><StatusBadge status={doc.status} progress={doc.progress} stage={doc.stage} /><AccessBadge doc={doc} /><span className="badge">v{doc.version}</span></div>
      {doc.status === 'failed' && (
        <div className="alert error">
          <Icon name="alert" size={16} />
          <div className="grow">{doc.error || 'Processing failed.'}</div>
          {doc.canManage && <button className="btn sm" onClick={retry}><Icon name="refresh" size={14} /> Retry</button>}
        </div>
      )}
      {(doc.status === 'queued' || doc.status === 'processing') && <div className="alert info"><Spinner /> {doc.status === 'queued' ? 'Queued: waiting for the documents ahead of it to finish.'
        : doc.stage === 'extracting' ? 'Reading the file and splitting it into chunks…'
        : doc.stage === 'finalizing' ? 'Verifying the index…'
        : doc.chunkTotal ? `Embedding ${Number(doc.chunkCount || 0).toLocaleString()} of ${doc.chunkTotal.toLocaleString()} chunks (${doc.progress || 0}%)`
        : 'Starting…'}</div>}

      <dl className="kv">
        <dt>Format</dt><dd>{doc.format}</dd>
        <dt>Size</dt><dd>{fmtBytes(doc.size)}</dd>
        {structure && (<><dt>Structure</dt><dd>{structure}</dd></>)}
        <dt>Indexed chunks</dt><dd>{doc.chunkCount || 0}</dd>
        <dt>Uploaded by</dt><dd>{doc.uploadedBy?.name || '–'}</dd>
        <dt>Uploaded</dt><dd>{fullDate(doc.createdAt)}</dd>
        <dt>Last indexed</dt><dd>{fullDate(doc.indexedAt)}</dd>
      </dl>

      {doc.canManage ? (
        <section className="stack" style={{ gap: 10 }}>
          <div className="row-between">
            <span className="panel-title">Access</span>
            {dirty && <button className="btn primary sm" disabled={saving} onClick={saveAccess}>{saving ? <Spinner /> : 'Save access'}</button>}
          </div>
          <AccessPicker value={access} onChange={setAccess} groups={groups} />
        </section>
      ) : (
        <section className="stack" style={{ gap: 6 }}>
          <span className="panel-title">Access</span>
          <p className="muted small">{doc.accessPolicy === 'company' ? 'Everyone in the company can read this document.' : 'This document is restricted. You have access through your role, department or a direct grant.'}</p>
        </section>
      )}

      <section className="stack" style={{ gap: 10 }}>
        <span className="panel-title">Extracted content preview</span>
        {!preview && doc.status === 'indexed' && <div className="row muted"><Spinner /> Loading…</div>}
        {preview?.chunks?.length === 0 && <p className="faint small">No preview available.</p>}
        {preview?.chunks?.map((c) => (
          <div key={c.chunkIndex}>
            {c.location && <div className="loc">{c.location}</div>}
            <pre className="excerpt">{c.text.length > 700 ? `${c.text.slice(0, 700)}…` : c.text}</pre>
          </div>
        ))}
        {preview?.total > (preview?.chunks?.length || 0) && <p className="faint small">Showing {preview.chunks.length} of {preview.total} chunks.</p>}
      </section>

      {doc.canManage && (
        <section className="row" style={{ borderTop: '1px solid var(--border-soft)', paddingTop: 16 }}>
          {doc.status !== 'failed' && <button className="btn sm" onClick={retry}><Icon name="refresh" size={14} /> Re-index</button>}
          <span className="grow" />
          <button className="btn sm danger" onClick={remove}><Icon name="trash" size={14} /> Delete document</button>
        </section>
      )}
    </Drawer>
  );
}
