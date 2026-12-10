import { Fragment, useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { api } from '../api/client.js';
import { Icon } from './ui.jsx';

const STATUS = {
  answered: { label: 'Answered', cls: 'ready' },
  no_match: { label: 'No match', cls: 'failed', hint: 'No chunk reached the similarity threshold, so the LLM was not called' },
  llm_declined: { label: 'Not in docs', cls: 'processing', hint: 'Passages were retrieved, but the model found no answer in them' },
  error: { label: 'Failed', cls: 'failed', hint: 'The answer could not be generated' },
};
const statusOf = (c) => c.status || (c.grounded ? 'answered' : 'no_match');
const pct = (x) => (x == null ? '–' : `${(x * 100).toFixed(1)}%`);
const ms = (x) => (x == null ? '–' : x >= 1000 ? `${(x / 1000).toFixed(1)} s` : `${Math.round(x)} ms`);
const when = (d) => new Date(d).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function ScoreBar({ score, threshold }) {
  if (score == null) return <span className="muted">–</span>;
  return (
    <div className="score-cell">
      <div className="scorebar">
        <div style={{ width: `${Math.max(0, Math.min(1, score)) * 100}%` }} className={score >= threshold ? '' : 'below'} />
      </div>
      {pct(score)}
    </div>
  );
}

// Distribution of each question's best similarity score, with the threshold marked.
function Histogram({ bins, threshold }) {
  const [hover, setHover] = useState(null);
  const W = 640, H = 200, L = 32, R = 18, B = 26, T = 18;
  const max = Math.max(1, ...bins.map((b) => b.count));
  const PW = W - L - R; // plot width
  const bw = PW / bins.length;
  const y = (v) => H - B - (v / max) * (H - B - T);
  const tx = L + threshold * PW;
  const ticks = [0, Math.ceil(max / 2), max].filter((v, i, a) => a.indexOf(v) === i);

  return (
    <div className="map-wrap">
      <div className="legend">
        <span className="legend-item"><span className="swatch sq" style={{ background: 'var(--series-1)' }} />at/above threshold (sent to LLM)</span>
        <span className="legend-item"><span className="swatch sq" style={{ background: 'var(--series-other)' }} />below threshold (no answer)</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="map" role="img" aria-label="Histogram of best similarity per question">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className="grid" />
            <text x={L - 6} y={y(t) + 4} textAnchor="end" className="axis">{t}</text>
          </g>
        ))}
        {bins.map((b, i) => {
          const x = L + i * bw;
          const above = b.from >= threshold - 1e-9;
          const h = H - B - y(b.count);
          return (
            <g key={i} onMouseEnter={() => setHover({ b, x: x + bw / 2, y: y(b.count) })} onMouseLeave={() => setHover(null)}>
              <rect x={x} y={T} width={bw} height={H - B - T} fill="transparent" />
              {b.count > 0 && (
                <path
                  d={`M${x + 1},${H - B} V${y(b.count) + Math.min(4, h)} q0,-4 4,-4 H${x + bw - 5} q4,0 4,4 V${H - B} Z`}
                  fill={above ? 'var(--series-1)' : 'var(--series-other)'}
                  opacity={hover && hover.b !== b ? 0.6 : 1}
                />
              )}
            </g>
          );
        })}
        <line x1={L} x2={W - R} y1={H - B} y2={H - B} className="baseline" />
        {[0, 0.25, 0.5, 0.75, 1].map((v) => (
          <text key={v} x={L + v * PW} y={H - 8} textAnchor="middle" className="axis">{v * 100}%</text>
        ))}
        <line x1={tx} x2={tx} y1={T - 6} y2={H - B} className="threshold" />
        <text x={tx + 4} y={T - 6} className="axis strong">threshold {pct(threshold)}</text>
      </svg>
      {hover && (
        <div className="tooltip" style={{ left: `${Math.min(85, Math.max(15, (hover.x / W) * 100))}%`, top: `${(hover.y / H) * 100}%` }}>
          <div className="tt-title">{pct(hover.b.from)} – {pct(hover.b.to)}</div>
          <div>{hover.b.count} question{hover.b.count === 1 ? '' : 's'} had their best match here</div>
        </div>
      )}
      <p className="muted small">
        For every question, the similarity of its <b>best</b> matching chunk. Many questions just left of the threshold
        means it may be too strict. Many near 0% means users ask about things that are not in the documents.
      </p>
    </div>
  );
}

export default function QuestionLog({ stats, window: win }) {
  const [rows, setRows] = useState({ items: [], total: 0 });
  const [filters, setFilters] = useState({ q: '', status: '', user: '', feedback: '' });
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState(null);
  const [error, setError] = useState('');
  const PAGE = 25;

  useEffect(() => { setOffset(0); }, [win]);
  useEffect(() => {
    const t = setTimeout(() => {
      const params = { limit: PAGE, offset, window: win };
      for (const [k, v] of Object.entries(filters)) if (v) params[k] = v;
      api.queries(params).then(setRows).catch((e) => setError(e.message));
    }, 250);
    return () => clearTimeout(t);
  }, [filters, offset, win]);

  const setFilter = (k) => (e) => { setFilters({ ...filters, [k]: e.target.value }); setOffset(0); };
  const threshold = stats.threshold;

  return (
    <>
      <div className="grid-2">
        <div className="card">
          <h3>How well do questions match the documents?</h3>
          <Histogram bins={stats.histogram} threshold={threshold} />
        </div>
        <div className="card side">
          <h3>Questions by user</h3>
          <table className="compact">
            <tbody>
              {stats.users.map((u) => (
                <tr key={u.id}>
                  <td>{u.name}<div className="muted small" style={{ overflowWrap: 'anywhere' }}>{u.email}</div></td>
                  <td className="num">{u.questions}<div className="muted small">{Math.round((u.answered / u.questions) * 100)}% answered</div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h3>Recent questions ({rows.total})</h3>
          <div className="row filters">
            <input className="input sm" placeholder="Search questions…" value={filters.q} onChange={setFilter('q')} aria-label="Search questions" />
            <select className="select sm" value={filters.status} onChange={setFilter('status')} aria-label="Outcome">
              <option value="">All outcomes</option>
              {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
            <select className="select sm" value={filters.feedback} onChange={setFilter('feedback')} aria-label="Feedback">
              <option value="">Any feedback</option>
              <option value="up">Helpful</option>
              <option value="down">Not helpful</option>
            </select>
            <select className="select sm" value={filters.user} onChange={setFilter('user')} aria-label="User">
              <option value="">All users</option>
              {stats.users.filter((u) => u.id !== 'deleted').map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </div>
        </div>
        {error && <div className="alert error">{error}</div>}
        <div className="table-scroll">
        <table>
          <thead>
            <tr><th>When</th><th>User</th><th>Question</th><th>Outcome</th><th>Best match</th><th>Sources</th><th>Feedback</th><th>Time</th></tr>
          </thead>
          <tbody>
            {rows.items.map((c) => {
              const st = STATUS[statusOf(c)] || STATUS.answered;
              const isOpen = open === c._id;
              return (
                <Fragment key={c._id}>
                  <tr className={`clickable ${isOpen ? 'open' : ''}`} onClick={() => setOpen(isOpen ? null : c._id)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setOpen(isOpen ? null : c._id)} aria-expanded={isOpen}>
                    <td className="nowrap small">{when(c.createdAt)}</td>
                    <td className="small">{c.user?.name || 'Deleted user'}</td>
                    <td className="question">{c.question}</td>
                    <td><span className={`status ${st.cls}`} title={st.hint || ''}>{st.label}</span></td>
                    <td><ScoreBar score={c.topScore} threshold={c.threshold ?? threshold} /></td>
                    <td className="num">{(c.sources || []).length}</td>
                    <td>{c.feedback === 'up' ? <span className="fb up" title="Helpful"><Icon name="up" size={14} /></span> : c.feedback === 'down' ? <span className="fb down" title="Not helpful"><Icon name="down" size={14} /></span> : <span className="faint">–</span>}</td>
                    <td className="nowrap small">{c.timings ? ms((c.timings.retrievalMs || 0) + (c.timings.llmMs || 0)) : '–'}</td>
                  </tr>
                  {isOpen && (
                    <tr className="detail">
                      <td colSpan={8}>
                        <div className="detail-grid">
                          <div>
                            <div className="detail-title">Answer</div>
                            <div className="answer-box"><ReactMarkdown>{c.answer}</ReactMarkdown></div>
                            <div className="muted small">{c.model && <>Model {c.model} · </>}similarity threshold {pct(c.threshold ?? threshold)}</div>
                          </div>
                          <div>
                            <div className="detail-title">Cited sources</div>
                            {c.sources?.length ? (
                              <table className="compact">
                                <thead><tr><th>#</th><th>Document</th><th>Similarity</th></tr></thead>
                                <tbody>
                                  {c.sources.map((r) => (
                                    <tr key={r.n}>
                                      <td>{r.n}</td>
                                      <td className="path">{r.path || r.title}{(r.page || r.sheet || r.slide) && <div className="muted small">{r.page ? `page ${r.page}` : r.sheet ? `sheet ${r.sheet}` : `slide ${r.slide}`}</div>}</td>
                                      <td><ScoreBar score={r.score} threshold={c.threshold ?? threshold} /></td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            ) : <p className="muted small">{statusOf(c) === 'no_match' ? 'Nothing in the documents this person can access was similar enough, so the model was not called.' : 'No sources were cited.'}</p>}
                            {c.retrieval?.length > 0 && <p className="faint small" style={{ marginTop: 8 }}>{c.retrieval.filter((r) => r.passed).length} of {c.retrieval.length} retrieved passages passed the threshold.</p>}
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        </div>
        <div className="row pager">
          <button className="btn sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>← Newer</button>
          <span className="muted small">{rows.total ? `${offset + 1}–${offset + rows.items.length} of ${rows.total}` : 'No matches'}</span>
          <button className="btn sm" disabled={offset + PAGE >= rows.total} onClick={() => setOffset(offset + PAGE)}>Older →</button>
        </div>
      </div>
    </>
  );
}
