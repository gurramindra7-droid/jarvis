import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client.js';
import { Drawer, FileIcon, Icon, Spinner } from './ui.jsx';
import { useAuth } from '../auth/AuthContext.jsx';

export const sourceLocation = (s) => {
  if (s.page) return `Page ${s.page}`;
  if (s.slide) return `Slide ${s.slide}`;
  if (s.sheet) return `Sheet "${s.sheet}"${s.rowStart ? ` · rows ${s.rowStart}–${s.rowEnd}` : ''}`;
  if (s.rowStart) return `Rows ${s.rowStart}–${s.rowEnd}`;
  if (s.section) return `Section "${s.section}"`;
  return null;
};

/**
 * Shows the cited passage in context. The preview request is authorized again by the server,
 * so a citation to a document the user lost access to shows "not available".
 */
export default function SourceDrawer({ source, onClose }) {
  const { can } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const focusRef = useRef(null);

  useEffect(() => {
    setData(null);
    setError('');
    api.preview(source.docId, { chunk: source.chunkIndex, limit: 6 })
      .then(setData)
      .catch((e) => setError(e.status === 404 ? 'This source is no longer available to you.' : e.message));
  }, [source.docId, source.chunkIndex]);
  useEffect(() => {
    focusRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [data]);

  const loc = sourceLocation(source);
  return (
    <Drawer
      title={source.title}
      subtitle={[source.path !== source.title ? source.path : null, loc].filter(Boolean).join(' · ')}
      icon={<FileIcon ext={(source.path || '').split('.').pop()} />}
      onClose={onClose}
      actions={can('docs.download') && !error ? (
        <a className="btn sm" href={api.downloadUrl(source.docId)} download><Icon name="download" size={15} /> Download</a>
      ) : null}
    >
      {typeof source.score === 'number' && (
        <div className="row">
          <span className="badge accent">Cited as [{source.n}]</span>
          <span className="badge">Match {(source.score * 100).toFixed(0)}%</span>
        </div>
      )}
      {error && <div className="alert warn"><Icon name="lock" size={16} />{error}</div>}
      {!data && !error && <div className="row muted"><Spinner /> Loading source…</div>}
      {data && data.chunks.length === 0 && <p className="muted">No preview is available for this document.</p>}
      {data?.chunks.map((c) => {
        const isFocus = c.chunkIndex === source.chunkIndex;
        return (
          <div key={c.chunkIndex} ref={isFocus ? focusRef : null}>
            {c.location && <div className="loc">{c.location}{isFocus ? ' · cited passage' : ''}</div>}
            <pre className={`excerpt ${isFocus ? 'focus' : ''}`}>{c.text}</pre>
          </div>
        );
      })}
    </Drawer>
  );
}
