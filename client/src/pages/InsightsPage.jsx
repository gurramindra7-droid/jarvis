import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client.js';
import QuestionLog from '../components/QuestionLog.jsx';
import { Empty, Icon, Spinner, timeAgo } from '../components/ui.jsx';

const WINDOWS = [{ id: '7d', label: '7 days' }, { id: '30d', label: '30 days' }, { id: '90d', label: '90 days' }, { id: 'all', label: 'All time' }];
const pct = (n, d) => (d ? `${Math.round((n / d) * 100)}%` : '–');
const ms = (x) => (x == null ? '–' : x >= 1000 ? `${(x / 1000).toFixed(1)} s` : `${Math.round(x)} ms`);
const ACTION_LABEL = {
  'authz.denied': 'Missing permission',
  'doc.access_denied': 'Document not shared with them',
  'doc.manage_denied': 'Tried to manage someone else\'s document',
  'invite.escalation_denied': 'Tried to invite an administrator',
  'invite.self_approval_denied': 'Tried to approve own invite',
};

function Tile({ label, value, sub, tone }) {
  return (
    <div className={`stat ${tone ? `tone-${tone}` : ''}`}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub && <div className="muted small">{sub}</div>}
    </div>
  );
}

// Questions per day: answered (blue) stacked on not answered (gray). One axis, hover tooltip per day.
function Volume({ daily }) {
  const [hover, setHover] = useState(null);
  if (!daily.length) return <p className="faint small">No questions in this period.</p>;
  const W = 640, H = 170, L = 28, B = 22, T = 8;
  const max = Math.max(1, ...daily.map((d) => d.total));
  const bw = (W - L) / daily.length;
  const y = (v) => H - B - (v / max) * (H - B - T);
  return (
    <div className="map-wrap">
      <div className="legend">
        <span className="legend-item"><span className="swatch sq" style={{ background: 'var(--series-1)' }} />Answered</span>
        <span className="legend-item"><span className="swatch sq" style={{ background: 'var(--series-other)' }} />Not answered</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="map" role="img" aria-label="Questions per day">
        {[0, max].map((t) => <g key={t}><line x1={L} x2={W} y1={y(t)} y2={y(t)} className="grid" /><text x={L - 6} y={y(t) + 4} textAnchor="end" className="axis">{t}</text></g>)}
        {daily.map((d, i) => {
          const x = L + i * bw + Math.max(1, bw * 0.15);
          const w = Math.max(2, bw * 0.7);
          const not = d.total - d.answered;
          return (
            <g key={d.day} onMouseEnter={() => setHover({ d, x: x + w / 2 })} onMouseLeave={() => setHover(null)}>
              <rect x={L + i * bw} y={T} width={bw} height={H - B - T} fill="transparent" />
              {d.answered > 0 && <rect x={x} y={y(d.answered)} width={w} height={H - B - y(d.answered)} rx={Math.min(3, w / 2)} fill="var(--series-1)" />}
              {not > 0 && <rect x={x} y={y(d.total)} width={w} height={Math.max(0, y(d.answered) - y(d.total) - 2)} rx={Math.min(3, w / 2)} fill="var(--series-other)" />}
            </g>
          );
        })}
        <line x1={L} x2={W} y1={H - B} y2={H - B} className="baseline" />
        {daily.length > 0 && <text x={L} y={H - 6} className="axis">{daily[0].day.slice(5)}</text>}
        {daily.length > 1 && <text x={W} y={H - 6} textAnchor="end" className="axis">{daily[daily.length - 1].day.slice(5)}</text>}
      </svg>
      {hover && (
        <div className="tooltip" style={{ left: `${Math.min(85, Math.max(15, (hover.x / W) * 100))}%`, top: '30%' }}>
          <div className="tt-title">{hover.d.day}</div>
          <div>{hover.d.total} question{hover.d.total === 1 ? '' : 's'} · {hover.d.answered} answered</div>
        </div>
      )}
    </div>
  );
}

function Bars({ rows, value, label, empty }) {
  if (!rows.length) return <p className="faint small">{empty}</p>;
  const max = Math.max(...rows.map(value));
  return (
    <ul className="hbars">
      {rows.map((r, i) => (
        <li key={i}>
          <div className="hbar-label" title={label(r)}>{label(r)}</div>
          <div className="hbar-track"><div style={{ width: `${(value(r) / max) * 100}%` }} /></div>
          <div className="hbar-val">{value(r)}</div>
        </li>
      ))}
    </ul>
  );
}

// Company administrators only (enforced by the API). Operational view of the assistant: what people
// ask, how often it answers, what it cites, what fails, and who is denied access. Real data only.
export default function InsightsPage() {
  const [win, setWin] = useState('30d');
  const [stats, setStats] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setStats(null);
    api.queryStats({ window: win }).then(setStats).catch((e) => setError(e.message));
  }, [win]);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Administration</div>
          <h1>Retrieval Insights</h1>
          <p>How the assistant is used and how well it answers from your documents. Individual questions are visible to company administrators only.</p>
        </div>
        <div className="segmented" role="radiogroup" aria-label="Time window">
          {WINDOWS.map((w) => <button key={w.id} role="radio" aria-checked={win === w.id} className={win === w.id ? 'on' : ''} onClick={() => setWin(w.id)}>{w.label}</button>)}
        </div>
      </div>
      {error && <div className="alert error">{error}</div>}
      {!stats ? <div className="row muted"><Spinner /> Loading insights…</div> : (
        <>
          <div className="stats">
            <Tile label="Questions" value={stats.total} sub={`${stats.users.length} user${stats.users.length === 1 ? '' : 's'}`} />
            <Tile label="Answered" value={pct(stats.answered, stats.total)} sub={`${stats.answered} with cited sources`} tone="ok" />
            <Tile label="Not found in documents" value={stats.noMatch + stats.llmDeclined} sub={`${stats.noMatch} no match · ${stats.llmDeclined} declined`} />
            <Tile label="Failed answers" value={stats.answerFailures} sub="provider or server errors" tone={stats.answerFailures ? 'warn' : undefined} />
            <Tile label="Feedback" value={<>{stats.feedback.up} <Icon name="up" size={16} /> · {stats.feedback.down} <Icon name="down" size={16} /></>} sub="helpful · not helpful" />
            <Tile label="Response time" value={ms(stats.latency.p50Ms)} sub={`median · p95 ${ms(stats.latency.p95Ms)}`} />
          </div>

          <div className="grid-2">
            <div className="card">
              <h3>Questions per day</h3>
              <Volume daily={stats.daily} />
            </div>
            <div className="card">
              <h3>Latency breakdown</h3>
              <dl className="kv" style={{ marginTop: 12 }}>
                <dt>Search (avg)</dt><dd>{ms(stats.latency.avgRetrievalMs)}</dd>
                <dt>Answer generation (avg)</dt><dd>{ms(stats.latency.avgLlmMs)}</dd>
                <dt>End to end (p50)</dt><dd>{ms(stats.latency.p50Ms)}</dd>
                <dt>End to end (p95)</dt><dd>{ms(stats.latency.p95Ms)}</dd>
              </dl>
              <h3 className="mt">Citations</h3>
              <dl className="kv" style={{ marginTop: 12 }}>
                <dt>Per answer (avg)</dt><dd>{stats.citations.avgPerAnswer == null ? '–' : stats.citations.avgPerAnswer.toFixed(1)}</dd>
                <dt>Answers with citations</dt><dd>{pct(stats.citations.answersWithCitations, stats.answered)}</dd>
              </dl>
            </div>
          </div>

          <div className="grid-3">
            <div className="card">
              <h3>Most cited documents</h3>
              <Bars rows={stats.citations.topDocuments} value={(r) => r.citations} label={(r) => r.path} empty="No answers with citations in this period." />
            </div>
            <div className="card">
              <div className="card-head"><h3>Access denials</h3><span className="badge">{stats.accessDenials.total}</span></div>
              <Bars rows={stats.accessDenials.byAction} value={(r) => r.count} label={(r) => ACTION_LABEL[r.action] || r.action} empty="No denied requests in this period." />
              {stats.accessDenials.recent.length > 0 && (
                <ul className="mini-list">
                  {stats.accessDenials.recent.slice(0, 4).map((d, i) => <li key={i}><span className="grow" style={{ overflowWrap: 'anywhere' }}>{d.actorEmail || 'Unknown'}</span><span className="faint small nowrap">{timeAgo(d.at)}</span></li>)}
                </ul>
              )}
              <Link className="link-btn small" to="/app/audit?outcome=denied">Open audit log →</Link>
            </div>
            <div className="card">
              <div className="card-head"><h3>Processing failures</h3><span className={`badge ${stats.ingestion.failed ? 'warn' : ''}`}>{stats.ingestion.failed}</span></div>
              {stats.ingestion.recentFailures.length === 0 ? <p className="faint small">No documents are failing to process.</p> : (
                <ul className="mini-list">
                  {stats.ingestion.recentFailures.map((f) => (
                    <li key={f.id}><Link to={`/app/library?doc=${f.id}`} className="grow"><span className="mono small" style={{ overflowWrap: 'anywhere' }}>{f.path}</span><span className="faint small" style={{ display: 'block' }}>{f.error}</span></Link></li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {stats.total === 0 ? (
            <div className="card"><Empty icon="chat" title="No questions in this period">Once people ask the Assistant questions, outcomes, feedback and sources appear here.</Empty></div>
          ) : <QuestionLog stats={stats} window={win} />}
        </>
      )}
    </div>
  );
}
