import { Fragment, useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { api } from '../api/client.js';
import { Icon } from './ui.jsx';

const STATUS = {
  answered: { label: 'Answered', cls: 'answered' },
  no_match: { label: 'No match', cls: 'nomatch', hint: 'No chunk reached the similarity threshold, so the LLM was not called' },
  llm_declined: { label: 'Not in docs', cls: 'declined', hint: 'Passages were retrieved, but the model found no answer in them' },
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
      <div className="card ins-log">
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
        <div className="table-scroll ins-log-scroll">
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
                    <td className="nowrap small" data-label="When">{when(c.createdAt)}</td>
                    <td className="small" data-label="User">{c.user?.name || 'Deleted user'}</td>
                    <td className="question">{c.question}</td>
                    <td data-label="Outcome"><span className={`ins-pill ${st.cls}`} title={st.hint || ''}>{st.label}</span></td>
                    <td data-label="Best match">{c.topScore == null ? <span className="faint">–</span> : <span className={`ins-score ${c.topScore >= (c.threshold ?? threshold) ? '' : 'below'}`}>{pct(c.topScore)}</span>}</td>
                    <td className="num" data-label="Sources">{(c.sources || []).length}</td>
                    <td data-label="Feedback">{c.feedback === 'up' ? <span className="fb up" title="Helpful"><Icon name="up" size={14} /></span> : c.feedback === 'down' ? <span className="fb down" title="Not helpful"><Icon name="down" size={14} /></span> : <span className="faint">–</span>}</td>
                    <td className="nowrap small" data-label="Time">{c.timings ? ms((c.timings.retrievalMs || 0) + (c.timings.llmMs || 0)) : '–'}</td>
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
                            {c.retrievalMode === 'document'
                              ? <p className="faint small" style={{ marginTop: 8 }}>The question named this file, so {c.retrieval?.length || 0} passages were read from it directly (still limited to documents this person can read).</p>
                              : c.retrieval?.length > 0
                                ? <p className="faint small" style={{ marginTop: 8 }}>{c.retrieval.filter((r) => r.passed).length} of {c.retrieval.length} retrieved passages passed the threshold.</p>
                                : <p className="faint small" style={{ marginTop: 8 }}>The search returned no passages{c.scopeSize ? ` from the ${c.scopeSize} document${c.scopeSize === 1 ? '' : 's'} this person can read` : ''}. If the documents should match, check that they are searchable (Settings → Integrations).</p>}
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
