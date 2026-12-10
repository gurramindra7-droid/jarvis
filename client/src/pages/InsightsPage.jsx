import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client.js';
import QuestionLog from '../components/QuestionLog.jsx';
import { Empty, Icon, timeAgo } from '../components/ui.jsx';
import {
  Confidence, Kpi, Outcomes, People, RankedBars, RankedDocs, Sparkline, Speed, VolumeChart,
  fillDays, fmtInt, fmtMs, fmtPct, useReducedMotion,
} from '../components/InsightsCharts.jsx';

const WINDOWS = [{ id: '7d', label: '7 days' }, { id: '30d', label: '30 days' }, { id: '90d', label: '90 days' }, { id: 'all', label: 'All time' }];
const ACTION_LABEL = {
  'authz.denied': 'Missing permission',
  'doc.access_denied': 'Document not shared with them',
  'doc.manage_denied': 'Tried to manage someone else\'s document',
  'invite.escalation_denied': 'Tried to invite an administrator',
  'invite.self_approval_denied': 'Tried to approve own invite',
};
const pctFmt = (v) => `${String(Math.round(v * 10) / 10).replace(/\.0$/, '')}%`;

function Card({ title, sub, side, className = '', children, tone }) {
  return (
    <section className={`card ins-card ${className} ${tone ? `tone-${tone}` : ''}`}>
      <div className="ins-card-head">
        <div><h3>{title}</h3>{sub && <p className="ins-sub">{sub}</p>}</div>
        {side}
      </div>
      {children}
    </section>
  );
}

function Legend({ items }) {
  return (
    <div className="legend">
      {items.map(([label, color]) => <span key={label} className="legend-item"><i className="sw" style={{ background: color }} />{label}</span>)}
    </div>
  );
}

function Skeleton() {
  return (
    <div className="ins-grid" aria-hidden>
      {Array.from({ length: 6 }, (_, i) => <div key={i} className="kpi c2 skeleton" style={{ height: 112 }} />)}
      <div className="card c8 skeleton" style={{ height: 340 }} />
      <div className="card c4 skeleton" style={{ height: 340 }} />
      <div className="card c7 skeleton" style={{ height: 330 }} />
      <div className="card c5 skeleton" style={{ height: 330 }} />
    </div>
  );
}

// Company administrators only (enforced by the API). Operational view of the assistant: what people
// ask, how often it answers, what it cites, what fails, and who is denied access. Real data only.
export default function InsightsPage() {
  const [win, setWin] = useState('30d');
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [fetchedAt, setFetchedAt] = useState(null);
  const [, setNow] = useState(0);
  const reduced = useReducedMotion();

  const load = useCallback(() => {
    setLoading(true);
    setError('');
    api.queryStats({ window: win })
      .then((s) => { setStats(s); setFetchedAt(new Date()); })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [win]);
  useEffect(load, [load]);
  useEffect(() => { const t = setInterval(() => setNow((n) => n + 1), 30000); return () => clearInterval(t); }, []);

  const days = useMemo(() => (stats ? fillDays(stats.daily, stats.window || win) : []), [stats, win]);
  const sparkDays = days.length > 1 ? days : null;
  const key = `${win}-${fetchedAt?.getTime() || 0}`; // remount charts so bars grow in again after a change

  return (
    <div className="page ins">
      <div className="page-head">
        <div>
          <div className="eyebrow">Administration</div>
          <h1>Retrieval Insights</h1>
          <p>How the assistant is used and how well it answers from your documents. Individual questions are visible to company administrators only.</p>
        </div>
        <div className="ins-tools">
          <span className="ins-updated" aria-live="polite">{loading && stats ? 'Updating…' : fetchedAt ? `Updated ${timeAgo(fetchedAt)}` : ''}</span>
          <button className="btn sm icon" onClick={load} disabled={loading} aria-label="Refresh" title="Refresh"><Icon name="refresh" size={15} /></button>
          <div className="segmented" role="radiogroup" aria-label="Time window">
            {WINDOWS.map((w) => <button key={w.id} role="radio" aria-checked={win === w.id} className={win === w.id ? 'on' : ''} onClick={() => setWin(w.id)}>{w.label}</button>)}
          </div>
        </div>
      </div>

      {error && (
        <div className="alert error" role="alert">
          <Icon name="alert" size={16} /><span className="grow">{error}</span>
          <button className="btn sm" onClick={load}>Try again</button>
        </div>
      )}

      {!stats ? (!error && <Skeleton />) : (
        <div className={`ins-grid ${loading ? 'is-loading' : ''}`}>
          {/* how much is it used */}
          <Kpi label="Questions" value={stats.total} reduced={reduced}
            sub={`${stats.users.length} user${stats.users.length === 1 ? '' : 's'}`}
            spark={sparkDays && stats.total > 0 && <Sparkline values={sparkDays.map((d) => d.total)} label="Questions per day trend" />} />
          <Kpi label="Answered" value={stats.total ? (stats.answered / stats.total) * 100 : null} format={pctFmt} reduced={reduced}
            sub={`${fmtInt(stats.answered)} with cited sources`}
            spark={sparkDays && stats.total > 0 && <Sparkline color="var(--o-answered)" values={sparkDays.filter((d) => d.total).map((d) => d.answered / d.total)} label="Answer rate per day trend" />} />
          <Kpi label="Not found in documents" value={stats.noMatch + stats.llmDeclined} reduced={reduced} sub={`${fmtInt(stats.noMatch)} no match · ${fmtInt(stats.llmDeclined)} declined`} />
          <Kpi label="Failed answers" value={stats.answerFailures} reduced={reduced} sub="provider or server errors" tone={stats.answerFailures ? 'warn' : undefined} />
          <Kpi label="Feedback" value={stats.feedback.up + stats.feedback.down ? (stats.feedback.up / (stats.feedback.up + stats.feedback.down)) * 100 : null} format={pctFmt} reduced={reduced}
            sub={<><span className="fb-inline"><Icon name="up" size={13} /> {fmtInt(stats.feedback.up)} helpful</span> · <span className="fb-inline"><Icon name="down" size={13} /> {fmtInt(stats.feedback.down)} not helpful</span></>}
            title="Share of rated answers marked helpful" />
          <Kpi label="Response time" value={stats.latency.p50Ms} format={fmtMs} reduced={reduced} sub={`median · p95 ${fmtMs(stats.latency.p95Ms)}`} />

          {/* how well does it answer */}
          <Card className="c8" title="Questions per day" sub="Answered with cited sources vs. not answered"
            side={<Legend items={[['Answered', 'var(--o-answered)'], ['Not answered', 'var(--o-nomatch)']]} />}>
            <VolumeChart key={key} days={days} />
          </Card>
          <Card className="c4" title="Answer outcomes" sub="Share of all attempts">
            <Outcomes key={key} stats={stats} reduced={reduced} />
          </Card>

          {/* how fast, and on what evidence */}
          <Card className="c7" title="How well do questions match the documents?"
            sub="Best match score of each question. Below the minimum there is not enough evidence, so the AI is not called."
            side={<Legend items={[['Enough evidence', 'var(--o-answered)'], ['Below minimum', 'var(--o-below)']]} />}>
            <Confidence key={key} bins={stats.histogram} threshold={stats.threshold} avg={stats.avgTopScore} />
            <p className="muted small">
              For every question, the similarity of its <b>best</b> matching chunk. Many questions just left of the threshold
              means it may be too strict. Many near 0% means users ask about things that are not in the documents.
            </p>
          </Card>
          <Card className="c5" title="Latency breakdown" sub="Where the time goes, on average">
            <Speed key={key} latency={stats.latency} />
          </Card>

          {/* what answers rely on, and who asks */}
          <Card className="c6" title="Most cited documents" sub="What answers rely on">
            <RankedDocs key={key} rows={stats.citations.topDocuments} empty="No answers with citations in this period." />
            <div className="ins-ministats">
              <div><b>{stats.citations.avgPerAnswer == null ? '–' : stats.citations.avgPerAnswer.toFixed(1)}</b><span>Citations per answer (avg)</span></div>
              <div><b>{fmtPct(stats.citations.answersWithCitations, stats.answered)}</b><span>Answers with citations</span></div>
            </div>
          </Card>
          <Card className="c6" title="Questions by user" sub="Most active people · email on hover or focus">
            <People users={stats.users} />
          </Card>

          {/* is anything wrong */}
          <Card className="c6" title="Access denials" sub="Requests blocked by permissions" tone={stats.accessDenials.total ? 'alert' : undefined}
            side={<span className={`ins-state ${stats.accessDenials.total ? 'bad' : 'ok'}`}>{stats.accessDenials.total ? <Icon name="alert" size={13} /> : <Icon name="check" size={13} />}{fmtInt(stats.accessDenials.total)}</span>}>
            <RankedBars rows={stats.accessDenials.byAction.map((r) => ({ label: ACTION_LABEL[r.action] || r.action, value: r.count }))} empty="No denied requests in this period." />
            {stats.accessDenials.recent.length > 0 && (
              <ul className="ins-list">
                {stats.accessDenials.recent.slice(0, 4).map((d, i) => <li key={i}><span className="grow" style={{ overflowWrap: 'anywhere' }}>{d.actorEmail || 'Unknown'}</span><span className="faint small nowrap">{timeAgo(d.at)}</span></li>)}
              </ul>
            )}
            <Link className="link-btn small" to="/app/audit?outcome=denied">Open audit log →</Link>
          </Card>
          <Card className="c6" title="Processing failures" sub="Documents that could not be indexed" tone={stats.ingestion.failed ? 'alert' : undefined}
            side={<span className={`ins-state ${stats.ingestion.failed ? 'bad' : 'ok'}`}>{stats.ingestion.failed ? <Icon name="alert" size={13} /> : <Icon name="check" size={13} />}{fmtInt(stats.ingestion.failed)}</span>}>
            {stats.ingestion.recentFailures.length === 0 ? <p className="ins-none">No documents are failing to process.</p> : (
              <ul className="ins-list">
                {stats.ingestion.recentFailures.map((f) => (
                  <li key={f.id}><Link to={`/app/library?doc=${f.id}`} className="grow"><span className="mono small" style={{ overflowWrap: 'anywhere' }}>{f.path}</span><span className="ins-err">{f.error}</span></Link><span className="faint small nowrap">{timeAgo(f.at)}</span></li>
                ))}
              </ul>
            )}
          </Card>

          <div className="c12">
            {stats.total === 0 ? (
              <div className="card"><Empty icon="chat" title="No questions in this period">Once people ask the Assistant questions, outcomes, feedback and sources appear here.</Empty></div>
            ) : <QuestionLog stats={stats} window={win} />}
          </div>
        </div>
      )}
    </div>
  );
}
