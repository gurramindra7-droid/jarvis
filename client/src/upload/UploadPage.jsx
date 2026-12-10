import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client.js';
import AccessPicker from '../components/AccessPicker.jsx';
import { FileIcon, Icon, Spinner, fmtBytes, useToast } from '../components/ui.jsx';
import { batches, extOf, filesFromDrop, filesFromInput } from './files.js';

const KnowledgeStage = lazy(() => import('./KnowledgeStage.jsx'));

// Real lifecycle, driven by the upload response and GET /documents/status.
const LIFE = ['uploaded', 'queued', 'processing', 'indexed'];
const TERMINAL = new Set(['indexed', 'failed', 'rejected', 'unchanged', 'upload_error', 'missing']);
const STEPS = ['Select', 'Review', 'Access', 'Upload', 'Process', 'Ready'];

let seq = 0;

function stageText(doc) {
  if (doc.status !== 'processing') return '';
  if (doc.stage === 'extracting') return 'Reading file';
  if (doc.stage === 'finalizing') return 'Verifying';
  if (doc.stage === 'verifying') return 'Making it searchable';
  return doc.chunkTotal ? `Embedding ${doc.chunkCount || 0}/${doc.chunkTotal}` : 'Embedding';
}

function Lifecycle({ item }) {
  const st = item.state;
  if (st === 'ready') return <span className="faint small">Ready to upload</span>;
  if (st === 'invalid') return <span className="badge danger" title={item.problem}>{item.problem}</span>;
  if (st === 'sending') return <span className="badge accent"><span className="dot pulse" /> Uploading</span>;
  if (st === 'upload_error') return <span className="badge danger" title={item.error}><Icon name="alert" size={12} /> Upload failed</span>;
  if (st === 'rejected') return <span className="badge danger" title={item.error}><Icon name="x" size={12} /> Rejected</span>;
  if (st === 'unchanged') return <span className="badge"><Icon name="check" size={12} /> Already indexed</span>;
  if (st === 'missing') return <span className="badge">No longer available</span>;
  const idx = st === 'failed' ? 3 : LIFE.indexOf(st);
  return (
    <ol className="life" aria-label={`Status: ${st}`}>
      {LIFE.map((s, i) => {
        const failedHere = st === 'failed' && i === 3;
        const cls = failedHere ? 'fail' : i < idx || st === 'indexed' ? 'done' : i === idx ? 'now' : '';
        return (
          <li key={s} className={cls}>
            <span className="life-dot" />
            <span className="life-label">
              {failedHere ? 'Failed' : s === 'processing' && st === 'processing' ? `Processing ${item.doc?.progress || 0}%` : s[0].toUpperCase() + s.slice(1)}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export default function UploadPage() {
  const toast = useToast();
  const [meta, setMeta] = useState(null);
  const [error, setError] = useState('');
  const [items, setItems] = useState([]);
  const [access, setAccess] = useState(null);
  const [phase, setPhase] = useState('select'); // select | review | uploading | processing | done
  const [sendProgress, setSendProgress] = useState(0);
  const [drag, setDrag] = useState(false);
  const [announce, setAnnounce] = useState('');
  const fileRef = useRef(null);
  const folderRef = useRef(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  useEffect(() => {
    api.docMeta().then((m) => {
      setMeta(m);
      setAccess({ accessPolicy: m.defaultAccessPolicy || 'restricted', allowedGroups: [], allowedUsers: [] });
    }).catch((e) => setError(e.message));
  }, []);

  // Warn before closing the tab while files are still being sent.
  useEffect(() => {
    if (phase !== 'uploading') return;
    const h = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [phase]);

  const exts = useMemo(() => new Set(meta?.formats.map((f) => f.ext) || []), [meta]);
  const maxBytes = (meta?.maxFileMb || 0) * 1024 * 1024;

  const add = useCallback((incoming) => {
    if (!meta || ['uploading', 'processing'].includes(phase)) return;
    setItems((cur) => {
      const seen = new Set(cur.map((i) => `${i.path}|${i.file.size}`));
      const next = [...cur];
      for (const { file, path } of incoming) {
        if (seen.has(`${path}|${file.size}`)) continue;
        const ext = extOf(file.name);
        const problem = !exts.has(ext) ? (ext ? `.${ext} not supported` : 'No file extension') : file.size === 0 ? 'Empty file' : file.size > maxBytes ? `Over ${meta.maxFileMb} MB` : null;
        next.push({ key: ++seq, file, path, ext, problem, state: problem ? 'invalid' : 'ready' });
      }
      return next.slice(0, 1000);
    });
    setPhase((p) => (p === 'done' || p === 'select' ? 'review' : p));
  }, [meta, phase, exts, maxBytes]);

  const remove = (key) => setItems((cur) => {
    const next = cur.filter((i) => i.key !== key);
    if (!next.length) setPhase('select');
    return next;
  });
  const patch = (keys, fn) => setItems((cur) => cur.map((i) => (keys.has(i.key) ? { ...i, ...fn(i) } : i)));

  // ---- upload through the existing endpoint (same validation + ingestion pipeline) ----
  const send = async (toSend) => {
    if (!toSend.length) return;
    setPhase('uploading');
    setSendProgress(0);
    setAnnounce(`Uploading ${toSend.length} file${toSend.length === 1 ? '' : 's'}`);
    const total = toSend.reduce((n, i) => n + i.file.size, 0) || 1;
    let sent = 0;
    for (const batch of batches(toSend, { maxFiles: Math.min(meta.maxFilesPerUpload, 10), maxBytes: 60 * 1024 * 1024 })) {
      const keys = new Set(batch.map((i) => i.key));
      const size = batch.reduce((n, i) => n + i.file.size, 0);
      patch(keys, () => ({ state: 'sending', error: undefined }));
      try {
        const r = await api.uploadFiles(batch.map((i) => i.file), access, (p) => setSendProgress((sent + p * size) / total), batch.map((i) => i.path));
        // Results come back in the order the files were sent.
        const byKey = new Map(batch.map((it, idx) => [it.key, r.results[idx]]));
        setItems((cur) => cur.map((i) => {
          const res = byKey.get(i.key);
          if (!res) return i;
          if (res.status === 'rejected' || (res.status === 'failed' && !res.docId)) return { ...i, state: 'rejected', error: res.error, result: res };
          if (res.status === 'unchanged') return { ...i, state: 'unchanged', result: res };
          return { ...i, state: 'uploaded', result: res, doc: { status: 'queued' } };
        }));
      } catch (e) {
        patch(keys, () => ({ state: 'upload_error', error: e.message }));
        if (e.status === 401) return;
      }
      sent += size;
      setSendProgress(sent / total);
    }
    setPhase('processing');
  };

  // ---- poll real processing status until every document reaches a terminal state ----
  useEffect(() => {
    if (phase !== 'processing') return;
    let stop = false;
    let timer;
    const tick = async () => {
      const pending = itemsRef.current.filter((i) => i.result?.docId && !TERMINAL.has(i.state));
      if (!pending.length) {
        setPhase('done');
        return;
      }
      try {
        const { items: docs } = await api.docStatus(pending.map((i) => i.result.docId));
        const byId = new Map(docs.map((d) => [String(d.id), d]));
        setItems((cur) => cur.map((i) => {
          if (!i.result?.docId || TERMINAL.has(i.state)) return i;
          const d = byId.get(String(i.result.docId));
          if (!d) return { ...i, state: 'missing' };
          return { ...i, state: d.status, doc: d, error: d.error };
        }));
      } catch {
        /* transient: try again */
      }
      if (!stop) timer = setTimeout(tick, 1800);
    };
    tick();
    return () => { stop = true; clearTimeout(timer); };
  }, [phase]);

  const counts = useMemo(() => {
    const c = { total: items.length, invalid: 0, ready: 0, indexed: 0, failed: 0, rejected: 0, unchanged: 0, upload_error: 0, active: 0, missing: 0 };
    for (const i of items) {
      if (i.state in c) c[i.state]++;
      if (['uploaded', 'queued', 'processing', 'sending'].includes(i.state)) c.active++;
    }
    return c;
  }, [items]);

  useEffect(() => {
    if (phase === 'done') {
      setAnnounce(`Finished: ${counts.indexed} indexed, ${counts.failed + counts.rejected + counts.upload_error} need attention.`);
      if (counts.indexed) toast(`${counts.indexed} document${counts.indexed === 1 ? '' : 's'} indexed`, 'ok');
    }
  }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps

  const retry = async () => {
    const reprocess = items.filter((i) => i.state === 'failed' && i.result?.docId);
    const resend = items.filter((i) => i.state === 'upload_error');
    for (const i of reprocess) {
      try {
        await api.reprocess(i.result.docId);
        patch(new Set([i.key]), () => ({ state: 'queued', error: undefined, doc: { status: 'queued' } }));
      } catch (e) {
        patch(new Set([i.key]), () => ({ error: e.message }));
      }
    }
    if (resend.length) await send(resend);
    else if (reprocess.length) setPhase('processing');
  };

  const reset = () => {
    setItems([]);
    setPhase('select');
    setSendProgress(0);
  };

  const valid = items.filter((i) => i.state === 'ready');
  const busy = phase === 'uploading' || phase === 'processing';
  const processed = items.filter((i) => i.result?.docId);
  const procDone = processed.filter((i) => TERMINAL.has(i.state)).length;
  const procFraction = processed.length ? (procDone + processed.reduce((n, i) => n + (i.state === 'processing' ? (i.doc?.progress || 0) / 100 : 0), 0)) / processed.length : 0;
  const stageState = drag ? 'drag' : phase === 'uploading' ? 'uploading' : phase === 'processing' ? 'processing' : phase === 'done' ? (counts.indexed || counts.unchanged ? 'done' : 'error') : 'idle';
  const stageProgress = phase === 'uploading' ? sendProgress : phase === 'processing' ? procFraction : phase === 'done' ? 1 : 0;
  const stepIndex = phase === 'select' ? 0 : phase === 'review' ? (valid.length ? 2 : 1) : phase === 'uploading' ? 3 : phase === 'processing' ? 4 : 5;
  const needsRetry = counts.failed + counts.upload_error;

  if (error) return <div className="page"><div className="alert error">{error}</div></div>;
  if (!meta || !access) return <div className="page"><div className="row muted"><Spinner /> Preparing the upload workspace…</div></div>;

  const onDrop = async (e) => {
    e.preventDefault();
    setDrag(false);
    if (busy) return;
    add(await filesFromDrop(e.dataTransfer));
  };

  return (
    <div className="page addk-page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Upload Documents</div>
          <h1>Add knowledge</h1>
          <p>Files go through the same validation, access control and indexing as every other upload. Only indexed documents can be cited by the Assistant.</p>
        </div>
        <Link className="btn" to="/app/library"><Icon name="library" size={15} /> Knowledge Library</Link>
      </div>

      <ol className="stepper" aria-label="Upload progress">
        {STEPS.map((s, i) => (
          <li key={s} className={i < stepIndex ? 'done' : i === stepIndex ? 'now' : ''} aria-current={i === stepIndex ? 'step' : undefined}>
            <span className="step-n">{i < stepIndex ? <Icon name="check" size={12} strokeWidth={2.4} /> : i + 1}</span>
            <span className="step-label">{s}</span>
          </li>
        ))}
      </ol>
      <div className="sr-only" role="status" aria-live="polite">{announce}</div>

      <div className="addk">
        <section
          className={`addk-drop ${drag ? 'over' : ''} ${busy ? 'busy' : ''}`}
          onDragEnter={(e) => { e.preventDefault(); if (!busy) setDrag(true); }}
          onDragOver={(e) => e.preventDefault()}
          onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDrag(false); }}
          onDrop={onDrop}
          aria-label="Drop zone"
        >
          <Suspense fallback={<div className="kstage" />}>
            <KnowledgeStage state={stageState} progress={stageProgress} />
          </Suspense>
          <div className="addk-drop-copy">
            {phase === 'uploading' ? (
              <>
                <div className="addk-big">{Math.round(sendProgress * 100)}%</div>
                <div className="muted">Sending files securely…</div>
              </>
            ) : phase === 'processing' ? (
              <>
                <div className="addk-big">{procDone}/{processed.length}</div>
                <div className="muted">Extracting, embedding and indexing. You can leave this page; processing continues on the server.</div>
              </>
            ) : phase === 'done' ? (
              <>
                <div className="addk-big">{counts.indexed + counts.unchanged}<span>/{counts.total}</span></div>
                <div className="muted">documents ready to answer questions</div>
              </>
            ) : (
              <>
                <h2>{drag ? 'Release to add files' : 'Drop files or whole folders'}</h2>
                <div className="row" style={{ justifyContent: 'center' }}>
                  <button type="button" className="btn primary" onClick={() => fileRef.current.click()} disabled={busy}><Icon name="file" size={15} /> Choose files</button>
                  <button type="button" className="btn" onClick={() => folderRef.current.click()} disabled={busy}><Icon name="folder" size={15} /> Choose folder</button>
                </div>
                <div className="faint small">{meta.formats.map((f) => f.ext.toUpperCase()).join(' · ')} · up to {meta.maxFileMb} MB each</div>
              </>
            )}
          </div>
          <input ref={fileRef} type="file" hidden multiple accept={[...exts].map((e) => `.${e}`).join(',')} onChange={(e) => { add(filesFromInput(e.target.files)); e.target.value = ''; }} />
          <input ref={folderRef} type="file" hidden multiple webkitdirectory="" directory="" onChange={(e) => { add(filesFromInput(e.target.files)); e.target.value = ''; }} />
        </section>

        <aside className="addk-side">
          <div className="card addk-card">
            <div className="card-head">
              <h3>Files {items.length > 0 && <span className="faint">· {items.length} · {fmtBytes(items.reduce((n, i) => n + i.file.size, 0))}</span>}</h3>
              {items.length > 0 && !busy && phase !== 'done' && <button className="link-btn small" onClick={reset}>Clear all</button>}
            </div>
            {items.length === 0 ? (
              <p className="faint small">No files selected yet. Folder structure is kept as the document path (e.g. <span className="mono">HR/policies/leave.pdf</span>).</p>
            ) : (
              <ul className="addk-list">
                {items.map((i) => (
                  <li key={i.key} className={`addk-item st-${i.state}`}>
                    <FileIcon ext={i.ext} />
                    <div className="grow">
                      <div className="addk-name" title={i.path}>{i.path}</div>
                      <div className="addk-meta">
                        <span className="faint small">{fmtBytes(i.file.size)}</span>
                        <Lifecycle item={i} />
                        {i.state === 'processing' && <span className="faint small">{stageText(i.doc)}</span>}
                      </div>
                      {i.error && ['failed', 'rejected', 'upload_error'].includes(i.state) && <div className="addk-err">{i.error}</div>}
                      {i.result?.replaced && <div className="faint small">New version of an existing document (keeps its current access).</div>}
                    </div>
                    {(i.state === 'ready' || i.state === 'invalid') && (
                      <button className="btn ghost icon sm" onClick={() => remove(i.key)} aria-label={`Remove ${i.path}`}><Icon name="x" size={14} /></button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {counts.invalid > 0 && phase === 'review' && <div className="alert warn small"><Icon name="alert" size={15} />{counts.invalid} file{counts.invalid === 1 ? '' : 's'} will be skipped. Remove them or replace with a supported format.</div>}
          </div>

          {(phase === 'select' || phase === 'review') && (
            <div className="card addk-card">
              <div className="card-head"><h3>Who can access these documents</h3></div>
              <AccessPicker value={access} onChange={setAccess} groups={meta.groups} />
              <p className="faint small" style={{ marginTop: 10 }}>The server checks every department and person you pick. Administrators and you (the uploader) always keep access.</p>
            </div>
          )}

          {phase === 'done' ? (
            <div className="card addk-card addk-summary">
              <h3>Summary</h3>
              <div className="sum-grid">
                <div><b className="ok-t">{counts.indexed}</b><span>Indexed</span></div>
                <div><b>{counts.unchanged}</b><span>Unchanged</span></div>
                <div><b className="warn-t">{counts.failed + counts.upload_error}</b><span>Failed</span></div>
                <div><b className="danger-t">{counts.rejected + counts.invalid}</b><span>Rejected</span></div>
              </div>
              <div className="row">
                {needsRetry > 0 && <button className="btn primary" onClick={retry}><Icon name="refresh" size={15} /> Retry {needsRetry} failed</button>}
                <Link className={`btn ${needsRetry ? '' : 'primary'}`} to="/app/library">Open Library <Icon name="arrow" size={15} /></Link>
                <button className="btn ghost" onClick={reset}>Add more</button>
              </div>
            </div>
          ) : (
            <div className="addk-actions">
              {phase === 'uploading' && <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(sendProgress * 100)} aria-label="Upload progress"><div style={{ width: `${Math.round(sendProgress * 100)}%` }} /></div>}
              {phase === 'processing' && <div className="progress orange" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(procFraction * 100)} aria-label="Processing progress"><div style={{ width: `${Math.round(procFraction * 100)}%` }} /></div>}
              <button className="btn primary block lg" disabled={!valid.length || busy} onClick={() => send(valid)}>
                {phase === 'uploading' ? <><Spinner /> Uploading {Math.round(sendProgress * 100)}%</> : phase === 'processing' ? <><Spinner /> Processing {counts.active} file{counts.active === 1 ? '' : 's'}…</> : <><Icon name="upload" size={16} /> Upload {valid.length || ''} file{valid.length === 1 ? '' : 's'}</>}
              </button>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
