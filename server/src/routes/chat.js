// Knowledge assistant: private conversations, grounded answers (optionally streamed), feedback.
import { Router } from 'express';
import Chat from '../models/Chat.js';
import Conversation from '../models/Conversation.js';
import Document from '../models/Document.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { answerQuestion } from '../rag/pipeline.js';
import { readableDocsFilter } from '../security/access.js';
import { audit } from '../services/audit.js';
import { badRequest, isId, notFound } from '../utils/http.js';

const router = Router();
router.use(authenticate, requirePermission('chat.use'));

const mine = (req) => ({ user: req.ctx.user._id, company: req.ctx.company._id });

async function ownConversation(req, id) {
  if (!isId(id)) throw notFound('Conversation not found');
  const c = await Conversation.findOne({ _id: id, ...mine(req) });
  if (!c) throw notFound('Conversation not found');
  return c;
}

/** Hide citations to documents the user can no longer read (revoked, deleted). */
async function redactSources(req, messages) {
  const ids = [...new Set(messages.flatMap((m) => (m.sources || []).map((s) => String(s.docId))).filter(isId))];
  const readable = new Set(
    ids.length ? (await Document.find({ $and: [readableDocsFilter(req.ctx), { _id: { $in: ids } }] }, '_id').lean()).map((d) => String(d._id)) : []
  );
  return messages.map((m) => {
    const sources = (m.sources || []).map((s) => (readable.has(String(s.docId)) ? s : { n: s.n, restricted: true }));
    return { ...m, sources };
  });
}

const messageDTO = (m) => ({
  id: m._id, conversationId: m.conversation, question: m.question, answer: m.answer,
  grounded: m.grounded, status: m.status, sources: m.sources, feedback: m.feedback, createdAt: m.createdAt,
});

router.get('/conversations', async (req, res) => {
  const list = await Conversation.find(mine(req)).sort({ lastMessageAt: -1 }).limit(100).lean();
  res.json({ conversations: list.map((c) => ({ id: c._id, title: c.title, lastMessageAt: c.lastMessageAt })) });
});

router.post('/conversations', async (req, res) => {
  const c = await Conversation.create({ ...mine(req), title: 'New conversation' });
  res.status(201).json({ conversation: { id: c._id, title: c.title, lastMessageAt: c.lastMessageAt } });
});

router.get('/conversations/:id', async (req, res) => {
  const c = await ownConversation(req, req.params.id);
  const msgs = await Chat.find({ conversation: c._id, ...mine(req) }).sort({ createdAt: 1 }).limit(500).lean();
  res.json({ conversation: { id: c._id, title: c.title }, messages: (await redactSources(req, msgs)).map(messageDTO) });
});

router.patch('/conversations/:id', async (req, res) => {
  const c = await ownConversation(req, req.params.id);
  const title = String(req.body?.title || '').trim().slice(0, 120);
  if (!title) throw badRequest('Title is required');
  c.title = title;
  await c.save();
  res.json({ ok: true });
});

router.delete('/conversations/:id', async (req, res) => {
  const c = await ownConversation(req, req.params.id);
  await Chat.deleteMany({ conversation: c._id, ...mine(req) });
  await c.deleteOne();
  res.json({ ok: true });
});

router.post('/messages/:id/feedback', async (req, res) => {
  if (!isId(req.params.id)) throw notFound('Message not found');
  const value = req.body?.value ?? null;
  if (![null, 'up', 'down'].includes(value)) throw badRequest('Invalid feedback');
  const r = await Chat.updateOne({ _id: req.params.id, ...mine(req) }, { feedback: value });
  if (!r.matchedCount) throw notFound('Message not found');
  res.json({ ok: true });
});

/**
 * Ask a question. Body: { question, conversationId? }.
 * With "Accept: text/event-stream" the answer streams as SSE events:
 *   meta {conversationId} · sources [...] · token "text" · done {message} · error {error}
 */
router.post('/ask', async (req, res) => {
  const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
  if (!question) throw badRequest('Question is required');
  if (question.length > 2000) throw badRequest('Question is too long (2,000 characters max)');

  let conversation;
  if (req.body?.conversationId) conversation = await ownConversation(req, req.body.conversationId);
  else conversation = await Conversation.create({ ...mine(req), title: question.slice(0, 80) });
  if (conversation.title === 'New conversation') conversation.title = question.slice(0, 80);

  const prior = (await Chat.find({ conversation: conversation._id, ...mine(req) }).sort({ createdAt: -1 }).limit(3).lean()).reverse();
  const history = prior.map((m) => ({ question: m.question, answer: m.answer, sourceDocIds: (m.sources || []).map((s) => s.docId) }));

  const streaming = (req.get('accept') || '').includes('text/event-stream');
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  if (streaming) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    send('meta', { conversationId: conversation._id, title: conversation.title });
  }

  let result;
  try {
    result = await answerQuestion(req.ctx, { question, history }, streaming ? {
      onSources: (sources) => send('sources', sources),
      onToken: (t) => send('token', t),
    } : {});
  } catch (err) {
    const code = err.code && /^provider_/.test(err.code) ? err.code : 'internal';
    console.error(`[chat] [${req.id}] answer failed (${code}):`, err.status || '', err.message);
    // Record the failure for operational insights (no question text or document content).
    await audit(req, 'chat.failed', { type: 'conversation', id: conversation._id }, { outcome: 'failure', meta: { reason: err.userMessage ? 'provider' : 'internal', code, requestId: req.id } });
    const msg = err.userMessage || 'The assistant could not answer right now because of a server error. Please try again.';
    const status = code === 'provider_busy' ? 429 : code === 'internal' ? 500 : 502;
    if (streaming) {
      send('error', { error: msg, code, requestId: req.id });
      return res.end();
    }
    return res.status(status).json({ error: msg, code, requestId: req.id });
  }

  const { diagnostics, ...answer } = result;
  const chat = await Chat.create({ ...mine(req), conversation: conversation._id, question, ...answer, ...diagnostics });
  conversation.lastMessageAt = new Date();
  await conversation.save();
  const message = messageDTO(chat.toObject());

  if (streaming) {
    send('done', { message, conversation: { id: conversation._id, title: conversation.title } });
    return res.end();
  }
  res.json({ message, conversation: { id: conversation._id, title: conversation.title } });
});

export default router;
