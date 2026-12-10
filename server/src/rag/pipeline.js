// The RAG pipeline.
//  index:  stored file -> extract segments -> chunk -> embed -> ChromaDB (docId + version metadata)
//  answer: trusted scope (Mongo) -> embed question -> ChromaDB search filtered to scope
//          -> re-check every hit against scope + current version -> threshold -> LLM -> citations
import { config } from '../config.js';
import Company from '../models/Company.js';
import Document from '../models/Document.js';
import { readFile } from '../services/storage.js';
import { extractSegments } from './loader.js';
import { chunkSegments, locationLabel } from './chunker.js';
import { addChunks, deleteWhere, docScopeWhere, search, countChunks, getChunks, getCollection } from './vectorStore.js';
import { buildMessages, NOT_FOUND } from './llm.js';
import { providers } from './providers.js';
import { retrievalScope } from '../security/access.js';

export class IngestError extends Error {} // message is safe to show to users

const metaClean = (m) => Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined && v !== null && v !== ''));

/** Index the current version of a document. Old versions' vectors are removed only after success. */
export async function indexDocument(docId) {
  const doc = await Document.findById(docId).select('+storageKey');
  if (!doc) return { skipped: 'deleted' };
  if (!doc.storageKey) throw new IngestError('The original file is not stored. Upload it again.');
  const company = await Company.findById(doc.company);
  if (!company) return { skipped: 'company deleted' };
  const collection = company.collectionName;
  const version = doc.version;

  await Document.updateOne({ _id: docId, version }, { stage: 'extracting', progress: 0, chunkCount: 0, chunkTotal: null });
  let buffer;
  try {
    buffer = await readFile(doc.storageKey);
  } catch {
    throw new IngestError('The stored file could not be read. Upload it again.');
  }

  let extracted;
  try {
    extracted = await extractSegments(buffer, doc.ext, { chunkSize: config.rag.chunkSize });
  } catch (e) {
    console.error(`[ingest] parse failed for ${doc._id}:`, e.message);
    throw new IngestError(`The file could not be read as .${doc.ext}. It may be corrupted, encrypted or password-protected.`);
  }
  const chunks = chunkSegments(extracted.segments, config.rag);
  if (!chunks.length) {
    throw new IngestError(doc.ext === 'pdf'
      ? 'No text found. This PDF may be scanned images; OCR is not supported yet.'
      : 'No extractable text found in this file.');
  }

  const title = doc.title || doc.path;
  const id = String(doc._id);
  const stillCurrent = async () => {
    const fresh = await Document.findById(docId, 'version');
    return fresh && fresh.version === version;
  };
  if (!(await stillCurrent())) return { skipped: 'superseded' };
  await Document.updateOne({ _id: docId, version }, { stage: 'embedding', chunkTotal: chunks.length });

  // Embed + store in streaming batches: large spreadsheets/CSVs can produce tens of thousands of
  // chunks, so we never hold all vectors in memory, and we report progress as we go.
  const BATCH = 256;
  let lastReport = 0;
  for (let start = 0; start < chunks.length; start += BATCH) {
    const batch = chunks.slice(start, start + BATCH);
    const embeddings = await providers.embed(
      batch.map((c) => `${title}${locationLabel(c.meta) ? ` · ${locationLabel(c.meta)}` : ''}\n${c.text}`)
    );
    await addChunks(collection, {
      ids: batch.map((_, i) => `${id}_v${version}_${start + i}`),
      embeddings,
      documents: batch.map((c) => c.text),
      metadatas: batch.map((c, i) => metaClean({ docId: id, version, path: doc.path, title, chunkIndex: start + i, ...c.meta })),
    });
    const done = Math.min(start + BATCH, chunks.length);
    if (start === 0 || Date.now() - lastReport > 1500 || done === chunks.length) {
      lastReport = Date.now();
      // The document may have been replaced or deleted while we were working.
      if (!(await stillCurrent())) {
        await deleteWhere(collection, { $and: [{ docId: id }, { version }] }).catch(() => {});
        return { skipped: 'superseded' };
      }
      await Document.updateOne({ _id: docId, version }, { progress: Math.round((done / chunks.length) * 100), chunkCount: done });
    }
  }

  // Verify before marking as indexed.
  await Document.updateOne({ _id: docId, version }, { stage: 'finalizing' });
  const stored = await countChunks(collection, { $and: [{ docId: id }, { version }] });
  if (stored !== chunks.length) throw new IngestError('Indexing could not be verified. Please retry.');
  await deleteWhere(collection, { $and: [{ docId: id }, { version: { $ne: version } }] });
  // Legacy v1 chunks have no version field; remove them too.
  const all = await getChunks(collection, { where: { docId: id }, limit: 100000 });
  const legacy = all.filter((c) => c.metadata.version === undefined).map((c) => c.id);
  if (legacy.length) await (await getCollection(collection)).delete({ ids: legacy });

  const updated = await Document.updateOne(
    { _id: docId, version },
    { status: 'indexed', chunkCount: chunks.length, progress: 100, stage: null, indexedVersion: version, indexedAt: new Date(), stats: extracted.stats, $unset: { error: 1 } }
  );
  return { chunks: chunks.length, updated: updated.modifiedCount };
}

export async function removeDocumentVectors(companyId, docId) {
  const company = await Company.findById(companyId);
  if (company) await deleteWhere(company.collectionName, { docId: String(docId) });
}

/**
 * Answer a question for the user in ctx using only documents they are authorized to read.
 * history: prior [{question, answer, sourceDocIds}] in this conversation.
 */
export async function answerQuestion(ctx, { question, history = [] }, { onToken, onSources } = {}) {
  const t0 = Date.now();
  const scope = await retrievalScope(ctx); // Map docId -> doc, from MongoDB, on every question
  const diagnostics = {
    retrieval: [],
    scopeSize: scope.size,
    topScore: null,
    threshold: config.rag.minSimilarity,
    model: config.groq.model,
    embeddingModel: config.embeddingModel,
    timings: { retrievalMs: 0, llmMs: 0 },
  };
  const none = (status = 'no_match') => ({ answer: NOT_FOUND, grounded: false, status, sources: [], diagnostics });
  if (!scope.size) return none();

  const qEmbedding = await providers.embedOne(question);
  // 1) filter inside the vector DB, before ranking
  const hits = await search(ctx.company.collectionName, qEmbedding, config.rag.topK, docScopeWhere([...scope.keys()]));
  // 2) defence in depth: re-check every hit against the trusted scope and the current version
  const authorized = hits.filter((h) => {
    const d = scope.get(String(h.metadata.docId));
    if (!d) return false;
    return (h.metadata.version ?? 1) === (d.indexedVersion ?? 1);
  });
  diagnostics.timings.retrievalMs = Date.now() - t0;
  diagnostics.retrieval = authorized.map((h) => ({
    docId: String(h.metadata.docId), path: h.metadata.path, chunkIndex: h.metadata.chunkIndex,
    score: Number(h.score.toFixed(4)), passed: h.score >= config.rag.minSimilarity,
  }));
  diagnostics.topScore = authorized.length ? Number(authorized[0].score.toFixed(4)) : null;

  const relevant = authorized.filter((h) => h.score >= config.rag.minSimilarity);
  // Hard guard: nothing relevant and authorized -> the LLM is never called.
  if (!relevant.length) return none();

  const sources = relevant.map((h, i) => {
    const d = scope.get(String(h.metadata.docId));
    const m = h.metadata;
    return metaClean({
      n: i + 1, docId: String(d._id), title: d.title || d.path, path: d.path, version: m.version ?? 1,
      chunkIndex: m.chunkIndex, page: m.page, sheet: m.sheet, rowStart: m.rowStart, rowEnd: m.rowEnd,
      slide: m.slide, section: m.section, score: Number(h.score.toFixed(3)), excerpt: h.text.slice(0, 500),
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
  const answer = await providers.generate(buildMessages(question, contexts, safeHistory), { onToken });
  diagnostics.timings.llmMs = Date.now() - t1;

  const grounded = !answer.startsWith(NOT_FOUND.slice(0, 40));
  // Keep only the citations the answer actually uses (falls back to all retrieved sources).
  const used = new Set([...answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
  const cited = grounded ? (used.size ? sources.filter((s) => used.has(s.n)) : sources) : [];
  return { answer, grounded, status: grounded ? 'answered' : 'llm_declined', sources: cited, diagnostics };
}
