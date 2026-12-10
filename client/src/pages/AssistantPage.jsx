import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import { api } from '../api/client.js';
import { Icon, Spinner, timeAgo, useToast } from '../components/ui.jsx';
import SourceDrawer, { sourceLocation } from '../components/SourceDrawer.jsx';

// Turn "[2]" citations into clickable chips inside markdown.
const linkCitations = (text) => text.replace(/\[(\d{1,2})\](?!\()/g, '[$1](#cite-$1)');

function Answer({ m, onOpenSource, onFeedback }) {
  const byN = useMemo(() => new Map((m.sources || []).map((s) => [s.n, s])), [m.sources]);
  const components = useMemo(() => ({
    a: ({ href, children }) => {
      const n = /^#cite-(\d+)$/.exec(href || '')?.[1];
      if (n) {
        const s = byN.get(Number(n));
        if (!s || s.restricted) return <span className="cite" title="Source not available">{n}</span>;
        return <button type="button" className="cite" onClick={() => onOpenSource(s)} title={`${s.title}${sourceLocation(s) ? ` — ${sourceLocation(s)}` : ''}`}>{n}</button>;
      }
      return <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>;
    },
  }), [byN, onOpenSource]);

  if (m.error) {
    return <div className="alert error"><Icon name="alert" size={16} />{m.error}</div>;
  }
  if (m.streaming && !m.answer) {
    return <div className="thinking"><Spinner /> {m.sources?.length ? `Reading ${m.sources.length} authorized source${m.sources.length === 1 ? '' : 's'}…` : 'Searching documents you can access…'}</div>;
  }
  const ungrounded = !m.streaming && m.grounded === false;
  return (
    <>
      {ungrounded ? (
        <div className="ungrounded">
          <Icon name="alert" size={18} />
          <div>
            <b>Not enough evidence</b>
            <p style={{ marginTop: 2 }}>{m.answer}</p>
            <p className="small" style={{ marginTop: 6, color: 'var(--text-2)' }}>RAG 2.O only answers from documents you are allowed to read. Try rephrasing, or ask an administrator whether the right files are in the library.</p>
          </div>
        </div>
      ) : (
        <div className="answer">
          <ReactMarkdown components={components}>{linkCitations(m.answer)}</ReactMarkdown>
          {m.streaming && <span className="caret" aria-hidden />}
        </div>
      )}
      {!m.streaming && m.sources?.length > 0 && (
        <div className="sources-row" aria-label="Sources">
          {m.sources.map((s) =>
            s.restricted ? (
              <span key={s.n} className="source-chip restricted" title="You no longer have access to this source"><span className="n">[{s.n}]</span><Icon name="lock" size={13} /> Source not available</span>
            ) : (
              <button key={s.n} type="button" className="source-chip" onClick={() => onOpenSource(s)}>
                <span className="n">[{s.n}]</span>
                <span className="t">{s.title}</span>
                {sourceLocation(s) && <span className="faint">· {sourceLocation(s)}</span>}
              </button>
            )
          )}
        </div>
      )}
      {!m.streaming && m.id && (
        <div className="answer-meta">
          {m.grounded && <span className="badge ok"><Icon name="check" size={12} /> Grounded in your documents</span>}
          <span className="grow" />
          <button className={`btn ghost sm icon ${m.feedback === 'up' ? 'on' : ''}`} aria-pressed={m.feedback === 'up'} title="Helpful" onClick={() => onFeedback(m, m.feedback === 'up' ? null : 'up')} style={m.feedback === 'up' ? { color: 'var(--success)' } : undefined}><Icon name="up" size={15} /></button>
          <button className="btn ghost sm icon" aria-pressed={m.feedback === 'down'} title="Not helpful" onClick={() => onFeedback(m, m.feedback === 'down' ? null : 'down')} style={m.feedback === 'down' ? { color: 'var(--danger)' } : undefined}><Icon name="down" size={15} /></button>
        </div>
      )}
    </>
  );
}

export default function AssistantPage() {
  const { conversationId } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const [convos, setConvos] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [source, setSource] = useState(null);
  const [recentDocs, setRecentDocs] = useState([]);
  const [showList, setShowList] = useState(false);
  const scrollRef = useRef(null);
  const abortRef = useRef(null);
  const skipLoad = useRef(null); // conversation id created by the current stream
  const taRef = useRef(null);

  const loadConvos = useCallback(() => api.conversations().then((r) => setConvos(r.conversations)).catch(() => setConvos([])), []);
  useEffect(() => { loadConvos(); }, [loadConvos]);
  useEffect(() => {
    api.documents({ limit: 4, status: 'indexed', sort: 'updated' }).then((r) => setRecentDocs(r.items)).catch(() => {});
  }, []);

  useEffect(() => {
    if (!conversationId) {
      setMessages([]);
      return;
    }
    if (skipLoad.current === conversationId) return;
    setLoadingMsgs(true);
    api.conversation(conversationId)
      .then((r) => setMessages(r.messages))
      .catch(() => {
        toast('Conversation not found', 'error');
        navigate('/app/assistant', { replace: true });
      })
      .finally(() => setLoadingMsgs(false));
  }, [conversationId, navigate, toast]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 240) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const updateLast = (fn) => setMessages((ms) => ms.map((m, i) => (i === ms.length - 1 ? fn(m) : m)));

  const ask = async (text) => {
    const q = (text ?? question).trim();
    if (!q || busy) return;
    setQuestion('');
    setBusy(true);
    setMessages((ms) => [...ms, { key: Date.now(), question: q, answer: '', streaming: true, sources: [] }]);
    requestAnimationFrame(() => { if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight; });
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const done = await api.askStream({ question: q, conversationId }, {
        signal: ctrl.signal,
        onMeta: (meta) => {
          if (!conversationId) {
            skipLoad.current = String(meta.conversationId);
            navigate(`/app/assistant/${meta.conversationId}`, { replace: true });
          }
        },
        onSources: (sources) => updateLast((m) => ({ ...m, sources })),
        onToken: (t) => updateLast((m) => ({ ...m, answer: m.answer + t })),
      });
      updateLast(() => ({ ...done.message, key: done.message.id }));
      loadConvos();
    } catch (err) {
      if (err.name === 'AbortError') updateLast((m) => ({ ...m, streaming: false, error: 'Stopped.' }));
      else updateLast((m) => ({ ...m, streaming: false, error: err.message }));
    } finally {
      setBusy(false);
      abortRef.current = null;
      taRef.current?.focus();
    }
  };

  const newConversation = () => {
    abortRef.current?.abort();
    skipLoad.current = null;
    navigate('/app/assistant');
    setShowList(false);
    taRef.current?.focus();
  };

  const removeConversation = async (c) => {
    if (!window.confirm(`Delete "${c.title}"? This permanently removes its messages.`)) return;
    try {
      await api.deleteConversation(c.id);
      setConvos((cs) => cs.filter((x) => x.id !== c.id));
      if (c.id === conversationId) navigate('/app/assistant');
    } catch (e) {
      toast(e.message, 'error');
    }
  };

  const onFeedback = async (m, value) => {
    setMessages((ms) => ms.map((x) => (x.id === m.id ? { ...x, feedback: value } : x)));
    try {
      await api.feedback(m.id, value);
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const openSource = useCallback((s) => setSource(s), []);

  const suggestions = recentDocs.length
    ? recentDocs.map((d) => `Summarise the key points of “${d.title}”`)
    : [];

  return (
    <div className="assistant">
      <aside className={`convos ${showList ? 'open' : ''}`} aria-label="Conversations">
        <div className="convos-head">
          <button className="btn primary block" onClick={newConversation}><Icon name="plus" size={16} /> New conversation</button>
          <div className="panel-title">History</div>
        </div>
        <div className="convo-list">
          {convos === null && [0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 34, margin: '2px 4px' }} />)}
          {convos?.length === 0 && <p className="faint small" style={{ padding: '4px 10px' }}>Your conversations are private to you.</p>}
          {convos?.map((c) => (
            <div key={c.id} className={`convo ${c.id === conversationId ? 'on' : ''}`} onClick={() => { navigate(`/app/assistant/${c.id}`); setShowList(false); }} role="link" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && navigate(`/app/assistant/${c.id}`)} title={`${c.title} · ${timeAgo(c.lastMessageAt)}`}>
              <span className="title">{c.title}</span>
              <button className="btn ghost sm icon" aria-label={`Delete ${c.title}`} onClick={(e) => { e.stopPropagation(); removeConversation(c); }}><Icon name="trash" size={14} /></button>
            </div>
          ))}
        </div>
      </aside>

      <section className="chat">
        <div className="chat-scroll" ref={scrollRef}>
          <div className="chat-inner">
            <button className="btn sm ghost mobile-only" style={{ alignSelf: 'flex-start' }} onClick={() => setShowList((v) => !v)}><Icon name="chat" size={15} /> Conversations</button>
            {loadingMsgs && <div className="row muted"><Spinner /> Loading conversation…</div>}
            {!loadingMsgs && messages.length === 0 && (
              <div className="hero">
                <div className="hero-core" aria-hidden />
                <h2>Ask your company knowledge</h2>
                <p>Answers come only from documents you're authorized to read, with citations to the exact page, sheet or section.</p>
                {suggestions.length > 0 && (
                  <div className="suggestions">
                    {suggestions.map((s) => <button key={s} className="suggestion" onClick={() => ask(s)}>{s}</button>)}
                  </div>
                )}
              </div>
            )}
            {messages.map((m) => (
              <div key={m.id || m.key} className="stack" style={{ gap: 14 }}>
                <div className="msg-q">{m.question}</div>
                <div className="msg-a">
                  <span className="ai-mark" aria-hidden><Icon name="core" /></span>
                  <div className="grow"><Answer m={m} onOpenSource={openSource} onFeedback={onFeedback} /></div>
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="composer-wrap">
          <form className="composer" onSubmit={(e) => { e.preventDefault(); ask(); }}>
            <label htmlFor="ask" className="sr-only">Ask a question</label>
            <textarea
              id="ask" ref={taRef} rows={1} value={question} maxLength={2000}
              placeholder="Ask about policies, reports, contracts…"
              onChange={(e) => { setQuestion(e.target.value); e.target.style.height = 'auto'; e.target.style.height = `${Math.min(e.target.scrollHeight, 200)}px`; }}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } }}
            />
            {busy ? (
              <button type="button" className="btn icon" onClick={() => abortRef.current?.abort()} aria-label="Stop"><span style={{ width: 10, height: 10, background: 'currentColor', borderRadius: 2 }} /></button>
            ) : (
              <button className="btn primary icon" disabled={!question.trim()} aria-label="Send"><Icon name="send" /></button>
            )}
          </form>
          <p className="composer-note">Grounded answers from your authorized documents · Shift+Enter for a new line</p>
        </div>
      </section>
      {source && <SourceDrawer source={source} onClose={() => setSource(null)} />}
    </div>
  );
}
