import { useRef, useState } from 'react';
import { api } from '../api/client.js';
import AccessPicker from './AccessPicker.jsx';
import { Icon, Modal, fmtBytes, Spinner } from './ui.jsx';

// Recursively collect files from a dropped folder, keeping relative paths.
async function filesFromDrop(dataTransfer) {
  const items = [...(dataTransfer.items || [])];
  const entries = items.map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dataTransfer.files];
  const out = [];
  const walk = async (entry, prefix) => {
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej));
      file.relativePath = prefix + file.name;
      out.push(file);
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      let batch;
      do {
        batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        for (const e of batch) await walk(e, `${prefix}${entry.name}/`);
      } while (batch.length);
    }
  };
  for (const e of entries) await walk(e, '');
  return out;
}

const RESULT = {
  queued: { label: 'Queued for indexing', cls: 'accent' },
  unchanged: { label: 'Unchanged', cls: '' },
  rejected: { label: 'Rejected', cls: 'danger' },
  failed: { label: 'Failed', cls: 'danger' },
};

export default function UploadDialog({ meta, onClose, onUploaded }) {
  const [files, setFiles] = useState([]);
  const [over, setOver] = useState(false);
  const [access, setAccess] = useState({ accessPolicy: 'restricted', allowedGroups: [], allowedUsers: [] });
  const [progress, setProgress] = useState(null);
  const [results, setResults] = useState(null);
  const [error, setError] = useState('');
  const fileRef = useRef(null);
  const folderRef = useRef(null);
  const exts = meta.formats.map((f) => f.ext);
  const max = meta.maxFileMb * 1024 * 1024;

  const add = (list) => {
    setResults(null);
    setError('');
    const incoming = [...list].map((f) => {
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      const problem = !exts.includes(ext) ? 'Unsupported format' : f.size > max ? `Larger than ${meta.maxFileMb} MB` : f.size === 0 ? 'Empty file' : null;
      return { file: f, problem, path: f.relativePath || f.webkitRelativePath || f.name };
    });
    setFiles((cur) => [...cur, ...incoming].slice(0, 500));
  };

  const valid = files.filter((f) => !f.problem);
  const upload = async () => {
    setError('');
    setProgress(0);
    const all = [];
    // Send files in batches of at most 10 files / ~60 MB so a big folder never becomes one huge request.
    const batches = [];
    let cur = [];
    let curBytes = 0;
    for (const f of valid) {
      if (cur.length && (cur.length >= Math.min(meta.maxFilesPerUpload, 10) || curBytes + f.file.size > 60 * 1024 * 1024)) {
        batches.push(cur);
        cur = [];
        curBytes = 0;
      }
      cur.push(f);
      curBytes += f.file.size;
    }
    if (cur.length) batches.push(cur);
    const totalBytes = valid.reduce((n, f) => n + f.file.size, 0) || 1;
    let sentBytes = 0;
    try {
      for (const chunk of batches) {
        const size = chunk.reduce((n, f) => n + f.file.size, 0);
        const r = await api.uploadFiles(chunk.map((f) => f.file), access, (p) => setProgress((sentBytes + p * size) / totalBytes));
        sentBytes += size;
        all.push(...r.results);
      }
      setProgress(1);
      setResults(all);
      onUploaded(all);
    } catch (e) {
      setError(e.message);
      if (all.length) {
        setResults(all);
        onUploaded(all);
      }
    } finally {
      setProgress(null);
    }
  };

  return (
    <Modal title="Upload documents" onClose={onClose} wide>
      <div className="stack" style={{ gap: 18 }}>
        <div
          className={`dropzone ${over ? 'over' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={async (e) => { e.preventDefault(); setOver(false); add(await filesFromDrop(e.dataTransfer)); }}
        >
          <div className="dz-icon"><Icon name="upload" /></div>
          <div><b>Drop files or folders here</b></div>
          <div className="row" style={{ justifyContent: 'center' }}>
            <button type="button" className="btn sm" onClick={() => fileRef.current.click()}><Icon name="file" size={15} /> Choose files</button>
            <button type="button" className="btn sm" onClick={() => folderRef.current.click()}><Icon name="folder" size={15} /> Choose folder</button>
          </div>
          <div className="faint small">{meta.formats.map((f) => f.ext.toUpperCase()).join(' · ')} — up to {meta.maxFileMb} MB each</div>
          <input ref={fileRef} type="file" hidden multiple accept={exts.map((e) => `.${e}`).join(',')} onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
          <input ref={folderRef} type="file" hidden multiple webkitdirectory="" directory="" onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
        </div>

        {files.length > 0 && (
          <div className="stack" style={{ gap: 8 }}>
            <div className="row-between">
              <span className="panel-title">{files.length} file{files.length === 1 ? '' : 's'} · {fmtBytes(valid.reduce((n, f) => n + f.file.size, 0))}</span>
              {!progress && <button className="link-btn small" onClick={() => { setFiles([]); setResults(null); }}>Clear</button>}
            </div>
            <div className="upload-list">
              {files.map((f, i) => {
                const r = results?.find((x) => x.path === f.path || x.path.endsWith(f.path));
                const st = f.problem ? { label: f.problem, cls: 'danger' } : r ? RESULT[r.status] || { label: r.status } : null;
                return (
                  <div key={i} className="upload-item">
                    <Icon name="file" size={15} />
                    <span className="name" title={f.path}>{f.path}</span>
                    <span className="faint small nowrap">{fmtBytes(f.file.size)}</span>
                    {st && <span className={`badge ${st.cls}`} title={r?.error || ''}>{st.label}</span>}
                  </div>
                );
              })}
            </div>
            {results?.some((r) => r.error) && (
              <div className="alert error small">{results.filter((r) => r.error).map((r) => <div key={r.path}><b>{r.path}</b>: {r.error}</div>)}</div>
            )}
          </div>
        )}

        <div className="stack" style={{ gap: 10 }}>
          <span className="panel-title">Who can access these documents</span>
          <AccessPicker value={access} onChange={setAccess} groups={meta.groups} />
          <p className="faint small">If a file with the same path already exists and you manage it, a new version is created and keeps its current access.</p>
        </div>

        {progress !== null && <div className="progress" aria-label="Upload progress"><div style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
        {error && <div className="alert error">{error}</div>}

        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn ghost" onClick={onClose}>{results ? 'Done' : 'Cancel'}</button>
          {!results && (
            <button className="btn primary" disabled={!valid.length || progress !== null} onClick={upload}>
              {progress !== null ? <><Spinner /> Uploading {Math.round(progress * 100)}%</> : <>Upload {valid.length || ''} file{valid.length === 1 ? '' : 's'}</>}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
