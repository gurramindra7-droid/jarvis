// The RAG pipeline.
//  index:  stored file -> extract segments -> chunk -> embed -> vector store (docId + version metadata)
//          -> verify count -> wait until searchable -> mark indexed
//  answer: trusted scope (Mongo) -> embed question -> vector search filtered to scope
//          -> re-check every hit against scope + current version -> threshold -> LLM -> citations
//          (or, when the question names a readable document: that document's chunks, same checks)
import { config } from '../config.js';
import Company from '../models/Company.js';
import Document from '../models/Document.js';
import { readFile, StorageMissingError } from '../services/storage.js';
import { extractSegments } from './loader.js';
import { chunkSegments, locationLabel } from './chunker.js';
import {
  addChunks, deleteWhere, deleteLegacy, docScopeWhere, search, countChunks, getChunks, waitUntilSearchable,
} from './vectorStore.js';
import { buildMessages, classifyProviderError, NOT_FOUND } from './llm.js';
import { providers } from './providers.js';
import { retrievalScope } from '../security/access.js';
import { findTargetedDocs, spread } from './targeting.js';

/** Ingest failure whose message is safe to show to users. `code` is the failure class. */
export class IngestError extends Error {
  constructor(message, code = 'ingest_failed') {
    super(message);
    this.code = code;
  }
}

const metaClean = (m) => Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined && v !== null && v !== ''));
const STORE_BATCH = 64; // chunks embedded + written per round (bounds peak memory and reports progress)

/** Index the current version of a document. Old versions' vectors are removed only after success. */
export async function indexDocument(docId) {
  const doc = await Document.findById(docId).select('+storageKey');
  if (!doc) return { skipped: 'deleted' };
  if (!doc.storageKey) throw new IngestError('The original file is not stored. Upload it again.', 'file_missing');
  const company = await Company.findById(doc.company);
  if (!company) return { skipped: 'company deleted' };
  const collection = company.collectionName;
  const version = doc.version;

  await Document.updateOne({ _id: docId, version }, { stage: 'extracting', progress: 0, chunkCount: 0, chunkTotal: null });
  let buffer;
  try {
    buffer = await readFile(doc.storageKey);
  } catch (e) {
    if (e instanceof StorageMissingError || e.code === 'ENOENT') {
      throw new IngestError('The original file is no longer in storage (the server restarted before it was processed). Upload it again.', 'file_missing');
    }
    console.error(`[ingest] storage read failed for ${doc._id}:`, e.message);
    throw new IngestError('The stored file could not be read. Try again in a minute.', 'storage_error');
  }

  let extracted;
  try {
    extracted = await extractSegments(buffer, doc.ext, { chunkSize: config.rag.chunkSize });
  } catch (e) {
    console.error(`[ingest] parse failed for ${doc._id}:`, e.message);
    throw new IngestError(`The file could not be read as .${doc.ext}. It may be corrupted, encrypted or password-protected.`, 'parse_failed');
  } finally {
    buffer = null; // the original can be large; release it before embedding
  }
  let chunks = chunkSegments(extracted.segments, config.rag);
  const stats = extracted.stats;
  extracted = null;
  if (!chunks.length) {
    throw new IngestError(doc.ext === 'pdf'
      ? 'No text found. This PDF looks scanned (pages are images), so its text could not be read. OCR is not supported yet.'
      : 'No extractable text found in this file.', 'no_text');
  }

  const title = doc.title || doc.path;
  const id = String(doc._id);
  const total = chunks.length;
  const stillCurrent = async () => {
    const fresh = await Document.findById(docId, 'version');
    return fresh && fresh.version === version;
  };
  if (!(await stillCurrent())) return { skipped: 'superseded' };
  await Document.updateOne({ _id: docId, version }, { stage: 'embedding', chunkTotal: total });

  // Embed + store in small rounds: large spreadsheets/CSVs can produce tens of thousands of chunks,
  // so we never hold all vectors in memory, and we report progress as we go.
  let lastReport = 0;
  for (let start = 0; start < total; start += STORE_BATCH) {
    const batch = chunks.slice(start, start + STORE_BATCH);
    const embeddings = await providers.embed(
      batch.map((c) => `${title}${locationLabel(c.meta) ? ` · ${locationLabel(c.meta)}` : ''}\n${c.text}`)
    );
    await addChunks(collection, {
      ids: batch.map((_, i) => `${id}_v${version}_${start + i}`),
      embeddings,
      documents: batch.map((c) => c.text),
      metadatas: batch.map((c, i) => metaClean({ docId: id, version, path: doc.path, title, chunkIndex: start + i, ...c.meta })),
    });
    const done = Math.min(start + STORE_BATCH, total);
    if (start === 0 || Date.now() - lastReport > 1500 || done === total) {
      lastReport = Date.now();
      // The document may have been replaced or deleted while we were working.
      if (!(await stillCurrent())) {
        await deleteWhere(collection, { $and: [{ docId: id }, { version }] }).catch(() => {});
        return { skipped: 'superseded' };
      }
      await Document.updateOne({ _id: docId, version }, { progress: Math.round((done / total) * 100), chunkCount: done });
    }
  }
  chunks = null;

  // Verify before marking as indexed: every chunk stored ...
  await Document.updateOne({ _id: docId, version }, { stage: 'finalizing' });
  const stored = await countChunks(collection, { $and: [{ docId: id }, { version }] });
  if (stored !== total) throw new IngestError('Indexing could not be verified. Please retry.', 'verify_failed');
  // ... and actually returned by the vector search (Atlas indexes asynchronously).
  await Document.updateOne({ _id: docId, version }, { stage: 'verifying' });
  const searchable = await waitUntilSearchable(collection, id, version, total, { timeoutMs: config.ingest.searchableTimeoutMs });
  if (!searchable) {
    throw new IngestError('Saved, but the search index has not picked this document up yet. Retry in a minute; if it keeps happening, check that the vector index is ready (Settings → Integrations).', 'not_searchable');
  }
  await deleteWhere(collection, { $and: [{ docId: id }, { version: { $ne: version } }] });
  await deleteLegacy(collection, id); // v1 chunks had no version field

  const updated = await Document.updateOne(
    { _id: docId, version },
    { status: 'indexed', chunkCount: total, progress: 100, stage: null, indexedVersion: version, indexedAt: new Date(), stats, ingestAttempts: 0, $unset: { error: 1, errorCode: 1 } }
  );
  return { chunks: total, updated: updated.modifiedCount };
}

export async function removeDocumentVectors(companyId, docId) {
  const company = await Company.findById(companyId);
  if (company) await deleteWhere(company.collectionName, { docId: String(docId) });
}

const MAX_DOC_CONTEXT = 10; // passages sent for a document-targeted question

/**
 * Answer a question for the user in ctx using only documents they are authorized to read.
 * history: prior [{question, answer, sourceDocIds}] in this conversation.
 */
export async function answerQuestion(ctx, { question, history = [] }, { onToken, onSources } = {}) {
  const t0 = Date.now();
  const scope = await retrievalScope(ctx); // Map docId -> doc, from MongoDB, on every question
  const diagnostics = {
    retrieval: [],
    retrievalMode: 'search',
    scopeSize: scope.size,
    topScore: null,
    threshold: config.rag.minSimilarity,
    model: config.groq.model,
    embeddingModel: config.embeddingModel,
    timings: { retrievalMs: 0, llmMs: 0 },
  };
  const none = (status = 'no_match') => ({ answer: NOT_FOUND, grounded: false, status, sources: [], diagnostics });
  if (!scope.size) return none();

  // Defence in depth: every hit must belong to a document in the trusted scope, at its indexed version.
  const isAuthorized = (h) => {
    const d = scope.get(String(h.metadata.docId));
    return Boolean(d) && (h.metadata.version ?? 1) === (d.indexedVersion ?? 1);
  };

  const qEmbedding = await providers.embedOne(question);
  const collection = ctx.company.collectionName;
  // A question that names a readable document is answered from that document. findTargetedDocs only
  // sees scope documents, so unreadable files can never be targeted.
  const target = findTargetedDocs(question, [...scope.values()]);

  let relevant;
  if (target.docs.length) {
    diagnostics.retrievalMode = 'document';
    const ids = target.docs.map((d) => String(d._id));
    // 1) best-matching passages inside the named document(s), filtered inside the vector DB
    const hits = (await search(collection, qEmbedding, config.rag.topK, docScopeWhere(ids))).filter(isAuthorized);
    // 2) passages spread across each document (start, middle, end) so summaries cover the whole file
    const perDoc = Math.max(2, Math.floor(MAX_DOC_CONTEXT / ids.length));
    const coverage = [];
    for (const d of target.docs) {
      const rows = await getChunks(collection, { where: { $and: [{ docId: String(d._id) }, { version: d.indexedVersion }] }, limit: 400 });
      rows.sort((a, b) => (a.metadata.chunkIndex ?? 0) - (b.metadata.chunkIndex ?? 0));
      coverage.push(...spread(rows.filter(isAuthorized), perDoc));
    }
    const seen = new Set();
    const ordered = target.summary ? [...coverage, ...hits] : [...hits, ...coverage];
    relevant = ordered.filter((h) => (seen.has(h.id) ? false : seen.add(h.id))).slice(0, MAX_DOC_CONTEXT);
    if (target.summary) relevant.sort((a, b) => String(a.metadata.docId).localeCompare(String(b.metadata.docId)) || (a.metadata.chunkIndex ?? 0) - (b.metadata.chunkIndex ?? 0));
    diagnostics.topScore = hits.length ? Number(hits[0].score.toFixed(4)) : null;
    diagnostics.retrieval = relevant.map((h) => metaClean({
      docId: String(h.metadata.docId), path: h.metadata.path, chunkIndex: h.metadata.chunkIndex,
      score: typeof h.score === 'number' ? Number(h.score.toFixed(4)) : undefined, passed: true, mode: 'document',
    }));
  } else {
    // 1) filter inside the vector DB, before ranking  2) re-check against scope + version
    const authorized = (await search(collection, qEmbedding, config.rag.topK, docScopeWhere([...scope.keys()]))).filter(isAuthorized);
    diagnostics.retrieval = authorized.map((h) => ({
      docId: String(h.metadata.docId), path: h.metadata.path, chunkIndex: h.metadata.chunkIndex,
      score: Number(h.score.toFixed(4)), passed: h.score >= config.rag.minSimilarity, mode: 'search',
    }));
    diagnostics.topScore = authorized.length ? Number(authorized[0].score.toFixed(4)) : null;
    relevant = authorized.filter((h) => h.score >= config.rag.minSimilarity);
  }
  diagnostics.timings.retrievalMs = Date.now() - t0;

  // Hard guard: nothing relevant and authorized -> the LLM is never called.
  if (!relevant.length) return none();

  const sources = relevant.map((h, i) => {
    const d = scope.get(String(h.metadata.docId));
    const m = h.metadata;
    return metaClean({
      n: i + 1, docId: String(d._id), title: d.title || d.path, path: d.path, version: m.version ?? 1,
      chunkIndex: m.chunkIndex, page: m.page, sheet: m.sheet, rowStart: m.rowStart, rowEnd: m.rowEnd,
      slide: m.slide, section: m.section, score: typeof h.score === 'number' ? Number(h.score.toFixed(3)) : undefined,
      excerpt: h.text.slice(0, 500),
    });
  });
  onSources?.(sources);

  // Prior turns are only sent to the LLM if every document they cited is still authorized.
  const safeHistory = history.map((h) => ({
    question: h.question,
    answer: (h.sourceDocIds || []).every((id) => scope.has(String(id))) ? h.answer : null,
  }));

  const contexts = relevant.map((h) => {
    const d = scope.get(String(h.metadata.docId));
    const loc = locationLabel(h.metadata);
    return { text: h.text, label: `${d.title || d.path}${loc ? ` — ${loc}` : ''}` };
  });
  const t1 = Date.now();
  let answer;
  try {
    answer = await providers.generate(buildMessages(question, contexts, safeHistory), { onToken });
  } catch (e) {
    throw classifyProviderError(e); // any provider: rate limits, bad keys and outages get specific messages
  }
  diagnostics.timings.llmMs = Date.now() - t1;

  const grounded = !answer.startsWith(NOT_FOUND.slice(0, 40));
  // Keep only the citations the answer actually uses (falls back to all retrieved sources).
  const used = new Set([...answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
  const cited = grounded ? (used.size ? sources.filter((s) => used.has(s.n)) : sources) : [];
  return { answer, grounded, status: grounded ? 'answered' : 'llm_declined', sources: cited, diagnostics };
}
