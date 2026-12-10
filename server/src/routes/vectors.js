// Admin "Vector Explorer": browse ChromaDB chunks, see a 2D map of the embeddings,
// and test what retrieval returns for a query (with similarity scores).
import { Router } from 'express';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { retrievalScope } from '../security/access.js';
import { getChunks, countChunks, search, docScopeWhere } from '../rag/vectorStore.js';
import { providers } from '../rag/providers.js';
import { fitPCA } from '../rag/pca.js';
import { config } from '../config.js';
import Chat from '../models/Chat.js';
import AuditEvent from '../models/AuditEvent.js';
import Document from '../models/Document.js';
import { escapeRegex, isId } from '../utils/http.js';

const router = Router();
// Company administrators only (they may read every document of their company).
router.use(authenticate, requirePermission('insights.read'));

const MAP_LIMIT = 3000;
const mapCache = new Map(); // collection -> { count, pca, points }

async function getMap(collectionName) {
  const count = await countChunks(collectionName);
  const cached = mapCache.get(collectionName);
  if (cached && cached.count === count) return cached;

  const chunks = await getChunks(collectionName, { limit: MAP_LIMIT, embeddings: true });
  if (chunks.length < 2) {
    const empty = { count, pca: null, points: [], dims: chunks[0]?.embedding?.length || 0 };
    mapCache.set(collectionName, empty);
    return empty;
  }
  const pca = fitPCA(chunks.map((c) => c.embedding));
  const points = chunks.map((c) => {
    const [x, y] = pca.project(c.embedding);
    return { id: c.id, x, y, path: c.metadata.path, chunkIndex: c.metadata.chunkIndex, preview: c.text.slice(0, 160) };
  });
  const entry = { count, pca, points, dims: chunks[0].embedding.length };
  mapCache.set(collectionName, entry);
  return entry;
}

// Overview: collection name, chunk count, per-file chunk counts, vector size
router.get('/stats', async (req, res) => {
  const name = req.ctx.company.collectionName;
  const total = await countChunks(name);
  const chunks = await getChunks(name, { limit: Math.max(total, 1) });
  const files = {};
  for (const c of chunks) files[c.metadata.path] = (files[c.metadata.path] || 0) + 1;
  const sample = total ? (await getChunks(name, { limit: 1, embeddings: true }))[0] : null;
  res.json({
    collection: name,
    totalChunks: total,
    dimensions: sample?.embedding?.length || 0,
    embeddingModel: config.embeddingModel,
    files: Object.entries(files).map(([path, chunks]) => ({ path, chunks })).sort((a, b) => b.chunks - a.chunks),
  });
});

// Paged raw chunks, optionally for one file
router.get('/chunks', async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 20, 100);
  const offset = Number(req.query.offset) || 0;
  const where = req.query.file ? { path: req.query.file } : undefined;
  const chunks = await getChunks(req.ctx.company.collectionName, { where, limit, offset, embeddings: true });
  res.json({
    chunks: chunks.map((c) => ({
      id: c.id,
      path: c.metadata.path,
      chunkIndex: c.metadata.chunkIndex,
      text: c.text,
      vectorPreview: c.embedding.slice(0, 8).map((x) => Number(x.toFixed(4))),
    })),
  });
});

// 2D projection of every chunk embedding
router.get('/map', async (req, res) => {
  const { points, dims, count } = await getMap(req.ctx.company.collectionName);
  res.json({ points, dims, total: count, truncated: count > MAP_LIMIT });
});

// Test retrieval: what would the RAG pipeline pull for this query?
router.post('/search', async (req, res) => {
  const query = (req.body?.query || '').trim();
  if (!query) return res.status(400).json({ error: 'query is required' });
  const name = req.ctx.company.collectionName;
  const qEmb = await providers.embedOne(query);
  const scope = await retrievalScope(req.ctx);
  if (!scope.size) return res.json({ minSimilarity: config.rag.minSimilarity, queryPoint: null, results: [] });
  const hits = (await search(name, qEmb, Math.min(Number(req.body.k) || 10, 30), docScopeWhere([...scope.keys()])))
    .filter((h) => (h.metadata.version ?? 1) === (scope.get(String(h.metadata.docId))?.indexedVersion ?? -1));
  const { pca } = await getMap(name);
  res.json({
    minSimilarity: config.rag.minSimilarity,
    queryPoint: pca ? pca.project(qEmb) : null,
    results: hits.map((h) => ({
      path: h.metadata.path,
      chunkIndex: h.metadata.chunkIndex,
      id: `${h.metadata.docId}_${h.metadata.chunkIndex}`,
      score: Number(h.score.toFixed(4)),
      passes: h.score >= config.rag.minSimilarity,
      text: h.text,
    })),
  });
});

// ---------- Operational insights: questions, outcomes, feedback, citations, failures, denials ----------
// Company administrators only (insights.read). Every query is scoped to req.ctx.company.

const WINDOWS = { '7d': 7, '30d': 30, '90d': 90 };
function since(req) {
  const days = WINDOWS[req.query.window];
  return days ? new Date(Date.now() - days * 86400000) : null;
}
const CHAT_STATUSES = ['answered', 'no_match', 'llm_declined', 'error'];

router.get('/queries', async (req, res) => {
  const filter = { company: req.ctx.company._id };
  const from = since(req);
  if (from) filter.createdAt = { $gte: from };
  if (CHAT_STATUSES.includes(req.query.status)) filter.status = req.query.status;
  if (['up', 'down'].includes(req.query.feedback)) filter.feedback = req.query.feedback;
  if (isId(req.query.user)) filter.user = req.query.user;
  if (typeof req.query.q === 'string' && req.query.q.trim()) filter.question = { $regex: escapeRegex(req.query.q.trim().slice(0, 100)), $options: 'i' };
  const limit = Math.min(Number(req.query.limit) || 25, 100);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const [items, total] = await Promise.all([
    Chat.find(filter, 'user question answer status grounded feedback sources.n sources.title sources.path sources.page sources.sheet sources.slide sources.score retrieval retrievalMode scopeSize topScore threshold model timings createdAt')
      .sort({ createdAt: -1 }).skip(offset).limit(limit).populate('user', 'name email').lean(),
    Chat.countDocuments(filter),
  ]);
  res.json({ total, items });
});

const pctile = (arr, p) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

router.get('/query-stats', async (req, res) => {
  const company = req.ctx.company._id;
  const from = since(req);
  const timeFilter = from ? { createdAt: { $gte: from } } : {};
  const chats = await Chat.find({ company, ...timeFilter }, 'status topScore retrieval timings user createdAt grounded feedback sources.docId sources.path question')
    .populate('user', 'name email')
    .lean();

  const withScore = chats.filter((c) => typeof c.topScore === 'number');
  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
  const status = (c) => c.status || (c.grounded ? 'answered' : 'no_match'); // older chats have no status

  // histogram of each question's best similarity, 0.05-wide bins
  const bins = Array.from({ length: 20 }, (_, i) => ({ from: i * 0.05, to: (i + 1) * 0.05, count: 0 }));
  for (const c of withScore) bins[Math.min(19, Math.max(0, Math.floor(c.topScore / 0.05)))].count++;

  // documents actually cited in answers
  const cited = {};
  let citationTotal = 0;
  const answered = chats.filter((c) => status(c) === 'answered');
  for (const c of answered) {
    citationTotal += (c.sources || []).length;
    for (const src of c.sources || []) cited[src.path] = (cited[src.path] || 0) + 1;
  }

  const users = {};
  for (const c of chats) {
    const id = c.user?._id?.toString() || 'deleted';
    users[id] ||= { id, name: c.user?.name || 'Deleted user', email: c.user?.email || '', questions: 0, answered: 0 };
    users[id].questions++;
    if (status(c) === 'answered') users[id].answered++;
  }

  // questions per day (UTC) for the volume chart
  const days = {};
  for (const c of chats) {
    const d = new Date(c.createdAt).toISOString().slice(0, 10);
    days[d] ||= { day: d, total: 0, answered: 0 };
    days[d].total++;
    if (status(c) === 'answered') days[d].answered++;
  }

  const totals = chats.filter((c) => c.timings?.retrievalMs != null).map((c) => (c.timings.retrievalMs || 0) + (c.timings.llmMs || 0));

  // failures and access denials from the audit log; ingestion failures from the documents themselves
  const [answerFailures, denials, deniedByAction, failedDocs, failedDocCount] = await Promise.all([
    AuditEvent.countDocuments({ company, action: 'chat.failed', ...timeFilter }),
    AuditEvent.find({ company, outcome: 'denied', ...timeFilter }, 'action actorEmail targetType targetLabel createdAt').sort({ createdAt: -1 }).limit(10).lean(),
    AuditEvent.aggregate([{ $match: { company, outcome: 'denied', ...timeFilter } }, { $group: { _id: '$action', n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
    Document.find({ company, status: 'failed' }, 'path error updatedAt').sort({ updatedAt: -1 }).limit(8).lean(),
    Document.countDocuments({ company, status: 'failed' }),
  ]);

  res.json({
    window: WINDOWS[req.query.window] ? req.query.window : 'all',
    threshold: config.rag.minSimilarity,
    total: chats.length,
    answered: answered.length,
    noMatch: chats.filter((c) => status(c) === 'no_match').length,
    llmDeclined: chats.filter((c) => status(c) === 'llm_declined').length,
    answerFailures,
    feedback: {
      up: chats.filter((c) => c.feedback === 'up').length,
      down: chats.filter((c) => c.feedback === 'down').length,
    },
    citations: {
      avgPerAnswer: answered.length ? citationTotal / answered.length : null,
      answersWithCitations: answered.filter((c) => (c.sources || []).length).length,
      topDocuments: Object.entries(cited).map(([path, n]) => ({ path, citations: n })).sort((a, b) => b.citations - a.citations).slice(0, 10),
    },
    avgTopScore: avg(withScore.map((c) => c.topScore)),
    latency: {
      avgRetrievalMs: avg(chats.filter((c) => c.timings?.retrievalMs != null).map((c) => c.timings.retrievalMs)),
      avgLlmMs: avg(chats.filter((c) => c.timings?.llmMs).map((c) => c.timings.llmMs)),
      p50Ms: pctile(totals, 50),
      p95Ms: pctile(totals, 95),
    },
    histogram: bins,
    daily: Object.values(days).sort((a, b) => a.day.localeCompare(b.day)),
    users: Object.values(users).sort((a, b) => b.questions - a.questions),
    accessDenials: {
      total: deniedByAction.reduce((n, d) => n + d.n, 0),
      byAction: deniedByAction.map((d) => ({ action: d._id, count: d.n })),
      recent: denials.map((d) => ({ action: d.action, actorEmail: d.actorEmail, targetType: d.targetType, targetLabel: d.targetLabel, at: d.createdAt })),
    },
    ingestion: {
      failed: failedDocCount,
      recentFailures: failedDocs.map((d) => ({ id: d._id, path: d.path, error: d.error, at: d.updatedAt })),
    },
  });
});

export default router;
