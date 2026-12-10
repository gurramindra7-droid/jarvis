// Hand-built SVG charts and tiles for Retrieval Insights. Every value shown comes straight from
// GET /api/vectors/query-stats; nothing here invents deltas, targets or benchmarks.
import { useEffect, useRef, useState } from 'react';
import { onAppearanceChange, prefersReducedMotion } from '../lib/appearance.js';
import { FileIcon, initials } from './ui.jsx';

// ---------------------------------------------------------------- formatting
export const fmtInt = (n) => (n == null ? '–' : Math.round(n).toLocaleString());
export const fmtPct = (n, d) => (d ? `${String(Math.round((n / d) * 1000) / 10).replace(/\.0$/, '')}%` : '–');
export const fmtMs = (x) => (x == null ? '–' : x >= 1000 ? `${(x / 1000).toFixed(1)} s` : `${Math.round(x)} ms`);
const dayLabel = (iso, opts = { day: 'numeric', month: 'short' }) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { ...opts, timeZone: 'UTC' });

// ---------------------------------------------------------------- motion helpers
export function useReducedMotion() {
  const [reduced, setReduced] = useState(prefersReducedMotion());
  useEffect(() => onAppearanceChange(() => setReduced(prefersReducedMotion())), []);
  return reduced;
}

/** Animates a number towards `value` (≤ 600 ms, ease-out). Instant when motion is reduced. */
export function useCountUp(value, reduced) {
  const [shown, setShown] = useState(reduced ? value : 0);
  const from = useRef(0);
  useEffect(() => {
    if (value == null || reduced) { setShown(value); from.current = value ?? 0; return undefined; }
    const start = performance.now(), a = from.current ?? 0, dur = 550;
    let raf = 0;
    const tick = (now) => {
      const t = Math.min(1, (now - start) / dur);
      const v = a + (value - a) * (1 - (1 - t) ** 3);
      setShown(v);
      from.current = v;
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, reduced]);
  return shown;
}

/** Shared pointer + arrow-key cursor for charts with one tooltip. */
function useCursor(count) {
  const [i, setI] = useState(null);
  const onKeyDown = (e) => {
    if (!count) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      setI((cur) => Math.max(0, Math.min(count - 1, (cur ?? -1) + (e.key === 'ArrowRight' ? 1 : -1))));
    } else if (e.key === 'Home') setI(0);
    else if (e.key === 'End') setI(count - 1);
    else if (e.key === 'Escape') setI(null);
  };
  return { i, setI, bind: { tabIndex: 0, onKeyDown, onBlur: () => setI(null), onPointerLeave: () => setI(null) } };
}

function Tip({ x, y, W, H, children, below }) {
  return (
    <div className={`ins-tip ${below ? 'below' : ''}`} style={{ left: `${Math.min(88, Math.max(12, (x / W) * 100))}%`, top: `${(y / H) * 100}%` }} role="status">
      {children}
    </div>
  );
}

// ---------------------------------------------------------------- KPI tile
export function Kpi({ label, value, format = fmtInt, sub, tone, spark, reduced, title }) {
  const n = useCountUp(value, reduced);
  const ref = useRef(null);
  const tilt = (e) => {
    if (reduced || !ref.current || e.pointerType === 'touch') return;
    const r = ref.current.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
    ref.current.style.transform = `perspective(700px) rotateX(${(-y * 4).toFixed(2)}deg) rotateY(${(x * 4).toFixed(2)}deg)`;
  };
  return (
    <div ref={ref} className={`kpi ${tone ? `tone-${tone}` : ''}`} onPointerMove={tilt} onPointerLeave={() => ref.current && (ref.current.style.transform = '')} title={title}>
      <span className="kpi-label">{label}</span>
      <span className="kpi-value">{value == null ? '–' : format(n)}</span>
      <span className="kpi-meta"><span>{sub}</span>{spark}</span>
    </div>
  );
}

export function Sparkline({ values, color = 'var(--text-3)', label }) {
  if (!values || values.length < 2) return null;
  const W = 72, H = 26, max = Math.max(...values), min = Math.min(...values);
  const pts = values.map((v, i) => [(i / (values.length - 1)) * W, H - 3 - ((v - min) / (max - min || 1)) * (H - 6)]);
  const [lx, ly] = pts[pts.length - 1];
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      <polyline className="ins-draw" points={pts.map((p) => p.join(',')).join(' ')} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" pathLength="1" />
      <circle cx={lx} cy={ly} r="2.5" fill={color} />
    </svg>
  );
}

// ---------------------------------------------------------------- questions per day
/** Fills days without questions with zeros so every period has a continuous axis. */
export function fillDays(daily, win) {
  const span = { '7d': 7, '30d': 30, '90d': 90 }[win];
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  let start;
  if (span) start = new Date(today.getTime() - (span - 1) * 864e5);
  else if (daily.length) start = new Date(`${daily[0].day}T00:00:00Z`);
  else return [];
  const map = new Map(daily.map((d) => [d.day, d]));
  const out = [];
  for (let t = start.getTime(); t <= today.getTime(); t += 864e5) {
    const day = new Date(t).toISOString().slice(0, 10);
    out.push(map.get(day) || { day, total: 0, answered: 0 });
  }
  return out;
}

export function VolumeChart({ days }) {
  const W = 760, H = 240, L = 36, R = 8, T = 12, B = 26;
  const { i, setI, bind } = useCursor(days.length);
  const total = days.reduce((a, d) => a + d.total, 0);
  if (!total) return <div className="ins-empty" style={{ aspectRatio: `${W} / ${H}` }}>No questions in this period.</div>;
  const peak = Math.max(...days.map((d) => d.total));
  const step = peak <= 4 ? 1 : Math.ceil(peak / 4 / 5) * 5 || 1;
  const max = Math.max(step, Math.ceil(peak / step) * step);
  const y = (v) => H - B - (v / max) * (H - B - T);
  const bw = (W - L - R) / days.length;
  const every = Math.max(1, Math.ceil(days.length / 6));
  const answered = days.reduce((a, d) => a + d.answered, 0);
  const cur = i == null ? null : days[i];
  const stagger = Math.min(40, 600 / days.length);
  return (
    <div className="ins-chart">
      <svg viewBox={`0 0 ${W} ${H}`} className="ins-plot" role="img" {...bind}
        aria-label={`Questions per day from ${dayLabel(days[0].day)} to ${dayLabel(days[days.length - 1].day)}: ${total} questions, ${answered} answered. Use the arrow keys to read each day.`}
        onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setI(Math.max(0, Math.min(days.length - 1, Math.floor((((e.clientX - r.left) / r.width) * W - L) / bw)))); }}>
        {Array.from({ length: max / step + 1 }, (_, k) => k * step).map((t) => (
          <g key={t}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className="ins-gridline" /><text x={L - 8} y={y(t) + 4} textAnchor="end" className="ins-axis">{t}</text></g>
        ))}
        {cur && <rect x={L + i * bw} y={T} width={bw} height={H - B - T} className="ins-hover-band" />}
        {days.map((d, k) => {
          const x = L + k * bw + Math.max(0.5, bw * 0.16), w = Math.max(1.5, bw * 0.68), not = d.total - d.answered, rx = Math.min(3, w / 2);
          const dim = cur && cur !== d ? 0.45 : 1;
          return (
            <g key={d.day} opacity={dim} className="ins-grow" style={{ animationDelay: `${k * stagger}ms` }}>
              {d.answered > 0 && <rect x={x} y={y(d.answered)} width={w} height={H - B - y(d.answered)} rx={rx} fill="var(--o-answered)" />}
              {not > 0 && <rect x={x} y={y(d.total)} width={w} height={Math.max(1, y(d.answered) - y(d.total) - (d.answered ? 2 : 0))} rx={rx} fill="var(--o-nomatch)" />}
            </g>
          );
        })}
        <line x1={L} x2={W - R} y1={H - B} y2={H - B} className="ins-base" />
        {days.map((d, k) => ((days.length - 1 - k) % every === 0 ? <text key={d.day} x={L + k * bw + bw / 2} y={H - 8} textAnchor="middle" className="ins-axis">{dayLabel(d.day)}</text> : null))}
      </svg>
      {cur && (
        <Tip x={L + i * bw + bw / 2} y={y(cur.total)} W={W} H={H}>
          <b>{dayLabel(cur.day, { weekday: 'short', day: 'numeric', month: 'short' })}</b>
          <span><i style={{ background: 'var(--o-answered)' }} />{cur.answered} answered</span>
          <span><i style={{ background: 'var(--o-nomatch)' }} />{cur.total - cur.answered} not answered</span>
        </Tip>
      )}
      <table className="sr-only">
        <caption>Questions per day</caption>
        <thead><tr><th>Day</th><th>Questions</th><th>Answered</th></tr></thead>
        <tbody>{days.filter((d) => d.total).map((d) => <tr key={d.day}><td>{d.day}</td><td>{d.total}</td><td>{d.answered}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- answer outcomes
export function outcomeRows(s) {
  const other = Math.max(0, s.total - s.answered - s.noMatch - s.llmDeclined);
  return [
    { key: 'answered', label: 'Answered', n: s.answered },
    { key: 'nomatch', label: 'No match', n: s.noMatch },
    { key: 'declined', label: 'Not in docs', n: s.llmDeclined },
    { key: 'failed', label: 'Failed', n: s.answerFailures },
    ...(other ? [{ key: 'other', label: 'Other', n: other }] : []),
  ];
}

export function Outcomes({ stats, reduced }) {
  const rows = outcomeRows(stats);
  const attempts = rows.reduce((a, r) => a + r.n, 0);
  const shown = useCountUp(stats.total, reduced);
  return (
    <>
      <div><div className="ins-big">{fmtInt(shown)}</div><div className="faint small">questions in this period</div></div>
      {attempts ? (
        <div className="ins-obar" role="img" aria-label={rows.map((r) => `${r.label} ${r.n} (${fmtPct(r.n, attempts)})`).join(', ')}>
          {rows.filter((r) => r.n).map((r, k) => <div key={r.key} className="ins-growx" style={{ flexGrow: r.n, background: `var(--o-${r.key})`, animationDelay: `${k * 40}ms` }} />)}
        </div>
      ) : <div className="ins-obar empty" />}
      <ul className="ins-olist">
        {rows.map((r) => (
          <li key={r.key}><i className="sw" style={{ background: `var(--o-${r.key})` }} /><span>{r.label}</span><span className="n">{fmtInt(r.n)}</span><span className="p">{fmtPct(r.n, attempts)}</span></li>
        ))}
      </ul>
      {stats.answerFailures > 0 && <p className="faint small">Failed answers are not saved as questions, so shares are of {fmtInt(attempts)} attempts.</p>}
    </>
  );
}

// ---------------------------------------------------------------- retrieval confidence (histogram)
export function Confidence({ bins, threshold, avg }) {
  const W = 640, H = 236, L = 34, R = 12, T = 30, B = 28;
  const { i, setI, bind } = useCursor(bins.length);
  const count = bins.reduce((a, b) => a + b.count, 0);
  if (!count) return <div className="ins-empty" style={{ aspectRatio: `${W} / ${H}` }}>No questions in this period.</div>;
  const peak = Math.max(...bins.map((b) => b.count));
  const step = peak <= 4 ? 1 : Math.ceil(peak / 2 / 5) * 5;
  const max = Math.ceil(peak / step) * step;
  const PW = W - L - R, bw = PW / bins.length;
  const x = (s) => L + s * PW;
  const y = (v) => H - B - (v / max) * (H - B - T);
  const below = bins.filter((b) => b.from < threshold - 1e-9).reduce((a, b) => a + b.count, 0);
  const cur = i == null ? null : bins[i];
  const tx = x(threshold), ax = avg == null ? null : x(avg);
  const avgRight = ax != null && ax > W - 140;
  return (
    <div className="ins-chart">
      <svg viewBox={`0 0 ${W} ${H}`} className="ins-plot" role="img" {...bind}
        aria-label={`Best match score of each question. Minimum evidence ${threshold}. ${below} of ${count} questions scored below it and were not sent to the AI.${avg != null ? ` Average best score ${avg.toFixed(2)}.` : ''} Use the arrow keys to read each range.`}
        onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setI(Math.max(0, Math.min(bins.length - 1, Math.floor((((e.clientX - r.left) / r.width) * W - L) / bw)))); }}>
        <rect x={L} y={T - 8} width={Math.max(0, tx - L)} height={H - B - T + 8} className="ins-zone" />
        {Array.from({ length: max / step + 1 }, (_, k) => k * step).map((t) => (
          <g key={t}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className="ins-gridline" /><text x={L - 8} y={y(t) + 4} textAnchor="end" className="ins-axis">{t}</text></g>
        ))}
        {bins.map((b, k) => {
          if (!b.count) return null;
          const ok = b.from >= threshold - 1e-9;
          return <rect key={k} className="ins-grow" style={{ animationDelay: `${k * 30}ms` }} x={L + k * bw + 1.5} y={y(b.count)} width={bw - 3} height={H - B - y(b.count)} rx="3"
            fill={ok ? 'var(--o-answered)' : 'var(--o-below)'} opacity={cur && cur !== b ? 0.45 : 1} />;
        })}
        <line x1={L} x2={W - R} y1={H - B} y2={H - B} className="ins-base" />
        {[0, 0.25, 0.5, 0.75, 1].map((t) => <text key={t} x={x(t)} y={H - 8} textAnchor={t === 0 ? 'start' : t === 1 ? 'end' : 'middle'} className="ins-axis">{t.toFixed(2)}</text>)}
        <line x1={tx} x2={tx} y1={T - 16} y2={H - B} className="ins-threshold" />
        <text x={tx + 6} y={T - 6} className="ins-axis strong">minimum evidence {threshold}</text>
        {ax != null && (
          <g>
            <path d={`M${ax - 6},${H - B + 1} l6,-8 l6,8 z`} fill="var(--text)" />
            <text x={avgRight ? ax - 9 : ax + 9} y={H - B - 6} textAnchor={avgRight ? 'end' : 'start'} className="ins-axis mid">average {avg.toFixed(2)}</text>
          </g>
        )}
      </svg>
      {cur && (
        <Tip x={L + i * bw + bw / 2} y={y(cur.count)} W={W} H={H}>
          <b>{cur.from.toFixed(2)} – {cur.to.toFixed(2)}</b>
          <span>{cur.count} question{cur.count === 1 ? '' : 's'} had their best match here</span>
          {cur.from < threshold - 1e-9 && <span className="tip-faint">Not enough evidence, so the AI was not called</span>}
        </Tip>
      )}
      <table className="sr-only">
        <caption>Best match score distribution</caption>
        <thead><tr><th>Score range</th><th>Questions</th></tr></thead>
        <tbody>{bins.map((b) => <tr key={b.from}><td>{b.from.toFixed(2)}–{b.to.toFixed(2)}</td><td>{b.count}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- speed
export function Speed({ latency }) {
  const { avgRetrievalMs: a, avgLlmMs: b, p50Ms, p95Ms } = latency;
  const W = 460, H = 62, L = 6, R = 16;
  const top = Math.max(p95Ms || 0, p50Ms || 0, 1000);
  const unit = top > 8000 ? 2000 : 1000;
  const max = Math.ceil(top / unit) * unit;
  const x = (v) => L + (v / max) * (W - L - R);
  const has = a != null || b != null;
  return (
    <>
      {has ? (
        <div className="ins-split" role="img" aria-label={`Average search ${fmtMs(a)}, average answer generation ${fmtMs(b)}`}>
          {a != null && <div className="ins-growx" style={{ flexGrow: Math.max(a, 1), background: 'var(--o-nomatch)' }} />}
          {b != null && <div className="ins-growx" style={{ flexGrow: Math.max(b, 1), background: 'var(--o-answered)', animationDelay: '60ms' }} />}
        </div>
      ) : <div className="ins-split empty" />}
      <div className="legend"><span className="legend-item"><i className="sw" style={{ background: 'var(--o-nomatch)' }} />Search</span><span className="legend-item"><i className="sw" style={{ background: 'var(--o-answered)' }} />Answer generation</span></div>
      {p50Ms != null && (
        <svg viewBox={`0 0 ${W} ${H}`} className="ins-plot" role="img" aria-label={`End to end: median ${fmtMs(p50Ms)}, 95th percentile ${fmtMs(p95Ms)}`}>
          <line x1={L} x2={W - R} y1="30" y2="30" stroke="var(--surface-3)" strokeWidth="8" strokeLinecap="round" />
          {p95Ms != null && <line x1={x(p50Ms)} x2={x(p95Ms)} y1="30" y2="30" stroke="var(--border-strong)" strokeWidth="8" />}
          {Array.from({ length: max / unit + 1 }, (_, k) => k * unit).map((t) => <text key={t} x={x(t)} y="58" textAnchor={t === 0 ? 'start' : t === max ? 'end' : 'middle'} className="ins-axis">{t ? `${t / 1000} s` : '0'}</text>)}
          {[[p50Ms, 'p50', 'middle'], [p95Ms, 'p95', 'middle']].filter(([v]) => v != null).map(([v, l]) => (
            <g key={l}><circle cx={x(v)} cy="30" r="6" fill="var(--text)" stroke="var(--surface)" strokeWidth="2" />
              <text x={Math.min(W - 40, Math.max(30, x(v)))} y="13" textAnchor="middle" className="ins-axis strong">{l} {fmtMs(v)}</text></g>
          ))}
        </svg>
      )}
      <dl className="ins-kv">
        <dt>Search (avg)</dt><dd>{fmtMs(a)}</dd>
        <dt>Answer generation (avg)</dt><dd>{fmtMs(b)}</dd>
        <dt>End to end (p50)</dt><dd>{fmtMs(p50Ms)}</dd>
        <dt>End to end (p95)</dt><dd>{fmtMs(p95Ms)}</dd>
      </dl>
    </>
  );
}

// ---------------------------------------------------------------- ranked bars
const extOf = (p = '') => (p.includes('.') ? p.split('.').pop().toLowerCase() : '');
export function RankedDocs({ rows, empty }) {
  if (!rows.length) return <p className="ins-none">{empty}</p>;
  const max = Math.max(...rows.map((r) => r.citations));
  return (
    <ol className="ins-rank">
      {rows.map((r, k) => {
        const cut = r.path.lastIndexOf('/');
        return (
          <li key={r.path} title={r.path} tabIndex={0} aria-label={`${r.path}: ${r.citations} citations`}>
            <FileIcon ext={extOf(r.path)} />
            <div className="ins-rank-body">
              <div className="ins-rank-name">{cut > 0 && <span className="dir">{r.path.slice(0, cut + 1)}</span>}{r.path.slice(cut + 1)}</div>
              <div className="ins-track"><div className="ins-growx" style={{ width: `${(r.citations / max) * 100}%`, animationDelay: `${k * 40}ms` }} /></div>
            </div>
            <span className="ins-rank-v">{fmtInt(r.citations)}</span>
          </li>
        );
      })}
    </ol>
  );
}

export function RankedBars({ rows, empty, tone = 'warning' }) {
  if (!rows.length) return <p className="ins-none">{empty}</p>;
  const max = Math.max(...rows.map((r) => r.value));
  return (
    <ol className="ins-rank plain">
      {rows.map((r, k) => (
        <li key={r.label}>
          <div className="ins-rank-body">
            <div className="ins-rank-name">{r.label}</div>
            <div className="ins-track"><div className="ins-growx" style={{ width: `${(r.value / max) * 100}%`, background: `var(--${tone})`, animationDelay: `${k * 40}ms` }} /></div>
          </div>
          <span className="ins-rank-v">{fmtInt(r.value)}</span>
        </li>
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------- people
export function People({ users }) {
  if (!users.length) return <p className="ins-none">No questions in this period.</p>;
  return (
    <div className="ins-people-wrap">
      <table className="ins-people">
        <thead><tr><th>Person</th><th className="num">Questions</th><th className="num">Answer rate</th></tr></thead>
        <tbody>
          {users.slice(0, 8).map((u) => (
            <tr key={u.id} tabIndex={0}>
              <td><div className="who"><span className="ins-av" aria-hidden>{initials(u.name)}</span><span className="who-t">{u.name}{u.email && <span className="em">{u.email}</span>}</span></div></td>
              <td className="num">{fmtInt(u.questions)}</td>
              <td className="num"><span className="ins-rate"><span>{fmtPct(u.answered, u.questions)}</span><span className="ins-track"><div style={{ width: `${(u.answered / u.questions) * 100}%` }} /></span></span></td>
            </tr>
          ))}
        </tbody>
      </table>
      {users.length > 8 && <p className="faint small">and {users.length - 8} more. Filter the question log by person to see them.</p>}
    </div>
  );
}
