import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client.js';
import QuestionLog from '../components/QuestionLog.jsx';

// Categorical slots (validated all-pairs for 3 series on a scatter); files beyond 3 fold into "Other".
// dark-mode categorical slots (validated set), files beyond 3 fold into "Other"
const SLOTS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)'];
const OTHER = 'var(--series-other)';
const W = 800, H = 440, PAD = 24;

function StatTile({ label, value, mono }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className={`stat-value ${mono ? 'mono' : ''}`}>{value}</div>
    </div>
  );
}

function EmbeddingMap({ points, colorOf, legend, focusFile, hits, queryPoint, onPick, picked }) {
  const [hover, setHover] = useState(null);

  const scale = useMemo(() => {
    const xs = points.map((p) => p.x).concat(queryPoint ? [queryPoint[0]] : []);
    const ys = points.map((p) => p.y).concat(queryPoint ? [queryPoint[1]] : []);
    const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
    const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
    const sx = (x) => PAD + ((x - x0) / (x1 - x0 || 1)) * (W - 2 * PAD);
    const sy = (y) => H - PAD - ((y - y0) / (y1 - y0 || 1)) * (H - 2 * PAD);
    return { sx, sy };
  }, [points, queryPoint]);

  // only chunks that pass the similarity threshold are actually retrieved (sent to the LLM)
  const hitRank = useMemo(() => new Map((hits || []).filter((h) => h.passes).map((h, i) => [h.id, i + 1])), [hits]);
  const dimmed = (p) => (focusFile && p.path !== focusFile) || (hits && !hitRank.has(p.id));

  if (!points.length) return <p className="muted">Upload at least two chunks to see the map.</p>;

  return (
    <div className="map-wrap">
      <div className="legend">
        {legend.map((l) => (
          <span key={l.label} className="legend-item">
            <span className="swatch" style={{ background: l.color }} />
            {l.label}
          </span>
        ))}
        {queryPoint && (
          <>
            <span className="legend-item"><span className="swatch query" />your query</span>
            <span className="legend-item muted">faded = not retrieved</span>
          </>
        )}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="map" role="img" aria-label="2D map of chunk embeddings">
        <rect x="0.5" y="0.5" width={W - 1} height={H - 1} rx="8" className="map-frame" />
        {/* draw dimmed first so highlighted points sit on top */}
        {[...points].sort((a, b) => Number(!dimmed(a)) - Number(!dimmed(b))).map((p) => {
          const cx = scale.sx(p.x), cy = scale.sy(p.y);
          const rank = hitRank.get(p.id);
          const isDim = dimmed(p);
          return (
            <g key={p.id} onMouseEnter={() => setHover({ p, cx, cy })} onMouseLeave={() => setHover(null)} onClick={() => onPick(p)} style={{ cursor: 'pointer' }}>
              <circle cx={cx} cy={cy} r="10" fill="transparent" />
              <circle
                cx={cx} cy={cy} r={rank ? 6 : 4.5}
                fill={colorOf(p.path)}
                opacity={isDim ? 0.25 : 1}
                stroke={picked?.id === p.id ? 'var(--chart-ink-strong)' : 'var(--chart-ink)'}
                strokeWidth={picked?.id === p.id ? 2.5 : 2}
              />
              {rank && rank <= 3 && (
                <text x={cx + 9} y={cy - 8 - (rank - 1) * 14} className="map-label">#{rank}</text>
              )}
            </g>
          );
        })}
        {queryPoint && (() => {
          const cx = scale.sx(queryPoint[0]), cy = scale.sy(queryPoint[1]);
          return (
            <g pointerEvents="none">
              <rect x={cx - 7} y={cy - 7} width="14" height="14" transform={`rotate(45 ${cx} ${cy})`} fill="var(--chart-ink-strong)" stroke="var(--chart-ink)" strokeWidth="2" />
              <text x={cx + 12} y={cy + 4} className="map-label strong">query</text>
            </g>
          );
        })()}
      </svg>
      {hover && (
        <div className={`tooltip ${hover.cy < H * 0.4 ? 'below' : ''}`} style={{ left: `${Math.min(80, Math.max(20, (hover.cx / W) * 100))}%`, top: `${(hover.cy / H) * 100}%` }}>
          <div className="tt-title"><span className="swatch" style={{ background: colorOf(hover.p.path) }} />{hover.p.path}</div>
          <div className="muted">chunk #{hover.p.chunkIndex}{hitRank.get(hover.p.id) ? ` · result #${hitRank.get(hover.p.id)}` : ''}</div>
          <div className="tt-body">{hover.p.preview}…</div>
        </div>
      )}
      <p className="muted small">
        Each dot is one chunk. Its 384-number embedding is squeezed to 2D (PCA), so dots that sit close together
        have similar meaning. The axes have no units.
      </p>
    </div>
  );
}

export default function VectorExplorer() {
  const [stats, setStats] = useState(null);
  const [map, setMap] = useState({ points: [] });
  const [error, setError] = useState('');
  const [focusFile, setFocusFile] = useState('');
  const [picked, setPicked] = useState(null);

  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [search, setSearch] = useState(null);

  const [chunks, setChunks] = useState([]);
  const [offset, setOffset] = useState(0);
  const [openChunk, setOpenChunk] = useState(null);
  const PAGE = 20;

  useEffect(() => {
    Promise.all([api.vectorStats(), api.vectorMap()])
      .then(([s, m]) => { setStats(s); setMap(m); })
      .catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    api.vectorChunks({ file: focusFile, offset, limit: PAGE })
      .then(({ chunks }) => setChunks(chunks))
      .catch((e) => setError(e.message));
  }, [focusFile, offset]);

  // color follows the file (entity), assigned by chunk count so it's stable across filters
  const { colorOf, legend } = useMemo(() => {
    const files = stats?.files || [];
    const named = files.slice(0, SLOTS.length).map((f, i) => ({ path: f.path, color: SLOTS[i] }));
    const lookup = new Map(named.map((n) => [n.path, n.color]));
    const lg = named.map((n) => ({ label: n.path, color: n.color }));
    if (files.length > SLOTS.length) lg.push({ label: `Other (${files.length - SLOTS.length} files)`, color: OTHER });
    return { colorOf: (p) => lookup.get(p) || OTHER, legend: lg };
  }, [stats]);

  const [view, setView] = useState('log');

  const runQuery = async (q) => {
    if (!q.trim()) return;
    setSearching(true);
    setError('');
    try {
      setSearch(await api.vectorSearch(q.trim(), 10));
    } catch (err) {
      setError(err.message);
    } finally {
      setSearching(false);
    }
  };
  const runSearch = (e) => {
    e.preventDefault();
    runQuery(query);
  };
  // from the Question log: replay a user's question on the embedding map
  const showOnMap = (q) => {
    setView('embeddings');
    setFocusFile('');
    setQuery(q);
    runQuery(q);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (error && !stats) return <div className="alert error">{error}</div>;
  if (!stats) return <div className="muted">Loading vector database…</div>;

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="segmented" role="tablist">
        <button role="tab" aria-selected={view === 'log'} className={view === 'log' ? 'on' : ''} onClick={() => setView('log')}>Question log & similarity</button>
        <button role="tab" aria-selected={view === 'embeddings'} className={view === 'embeddings' ? 'on' : ''} onClick={() => setView('embeddings')}>Embeddings & chunks</button>
      </div>
      {view === 'log' ? <QuestionLog onShowOnMap={showOnMap} /> : (<>
      <div className="stats">
        <StatTile label="Chunks stored" value={stats.totalChunks.toLocaleString()} />
        <StatTile label="Files" value={stats.files.length} />
        <StatTile label="Vector size" value={`${stats.dimensions} numbers`} />
        <StatTile label="Embedding model" value={stats.embeddingModel} mono />
        <StatTile label="Chroma collection" value={stats.collection} mono />
      </div>
      {error && <div className="alert error">{error}</div>}

      <div className="card">
        <div className="card-head">
          <h3>Embedding map</h3>
          <select className="select sm" value={focusFile} onChange={(e) => { setFocusFile(e.target.value); setOffset(0); }}>
            <option value="">All files</option>
            {stats.files.map((f) => <option key={f.path} value={f.path}>{f.path} ({f.chunks})</option>)}
          </select>
        </div>
        <EmbeddingMap
          points={map.points}
          colorOf={colorOf}
          legend={legend}
          focusFile={focusFile}
          hits={search?.results}
          queryPoint={search?.queryPoint}
          picked={picked}
          onPick={setPicked}
        />
        {map.truncated && <p className="muted small">Showing the first 3,000 of {map.total} chunks.</p>}
        {picked && (
          <div className="picked">
            <div className="row-between">
              <strong>{picked.path} · chunk #{picked.chunkIndex}</strong>
              <button className="link-btn" onClick={() => setPicked(null)}>Close</button>
            </div>
            <pre className="excerpt">{picked.preview}…</pre>
          </div>
        )}
      </div>

      <div className="card">
        <h3>Test retrieval</h3>
        <p className="muted small">
          See exactly which chunks the RAG pipeline would retrieve for a question, and how similar each one is.
          Only chunks at or above the threshold ({stats && search ? search.minSimilarity : '…'}) are sent to the LLM.
        </p>
        <form className="row" onSubmit={runSearch}>
          <input className="input sm" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Type a question…" />
          <button className="btn primary" disabled={searching}>{searching ? 'Searching…' : 'Search'}</button>
          {search && <button className="btn sm" type="button" onClick={() => { setSearch(null); setQuery(''); }}>Clear</button>}
        </form>
        {search && (
          <table>
            <thead><tr><th>#</th><th>File</th><th>Similarity</th><th>Sent to LLM?</th><th>Text</th></tr></thead>
            <tbody>
              {search.results.map((r, i) => (
                <tr key={r.id}>
                  <td>{i + 1}</td>
                  <td className="path">
                    <span className="swatch" style={{ background: colorOf(r.path) }} />{r.path}
                    <div className="muted small">chunk #{r.chunkIndex}</div>
                  </td>
                  <td className="score">
                    <div className="scorebar"><div style={{ width: `${Math.max(0, r.score) * 100}%` }} /></div>
                    {(r.score * 100).toFixed(1)}%
                  </td>
                  <td>{r.passes ? <span className="status ready">✓ yes</span> : <span className="status failed">✕ below threshold</span>}</td>
                  <td className="small">{r.text.slice(0, 220)}{r.text.length > 220 ? '…' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card">
        <div className="card-head">
          <h3>Raw chunks {focusFile && <span className="muted">· {focusFile}</span>}</h3>
          <div className="row">
            <button className="btn sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>← Prev</button>
            <span className="muted small">{offset + 1}–{offset + chunks.length}</span>
            <button className="btn sm" disabled={chunks.length < PAGE} onClick={() => setOffset(offset + PAGE)}>Next →</button>
          </div>
        </div>
        <table>
          <thead><tr><th>ID</th><th>File</th><th>#</th><th>Vector (first 8 of {stats.dimensions})</th><th>Text</th></tr></thead>
          <tbody>
            {chunks.map((c) => (
              <tr key={c.id} onClick={() => setOpenChunk(openChunk === c.id ? null : c.id)} style={{ cursor: 'pointer' }}>
                <td className="path small">{c.id}</td>
                <td className="path">{c.path}</td>
                <td>{c.chunkIndex}</td>
                <td className="path small">[{c.vectorPreview.join(', ')}, …]</td>
                <td className="small">{openChunk === c.id ? <pre className="excerpt">{c.text}</pre> : `${c.text.slice(0, 140)}…`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      </>)}
    </div>
  );
}
