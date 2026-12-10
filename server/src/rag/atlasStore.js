// MongoDB Atlas Vector Search backend (VECTOR_STORE=atlas). Same interface as chromaStore.js.
// All companies share one Mongo collection; every chunk carries `collectionName` (the company's
// logical collection) + docId + version, and those are filter fields of the vector index, so the
// company and document scope are applied INSIDE $vectorSearch, before ranking.
import mongoose from 'mongoose';
import { config } from '../config.js';

const COLLECTION = 'vector_chunks';
const INDEX = 'chunk_vectors';
const TOP_LEVEL = new Set(['docId', 'version']); // stored top-level (filterable); everything else lives in metadata

const coll = () => mongoose.connection.db.collection(COLLECTION);

/** Chroma-style `where` ({docId}, {$and:[...]}, {docId:{$in:[...]}}, {path}) -> Mongo filter. */
export function toMongoFilter(where) {
  if (!where) return {};
  if (Array.isArray(where)) return where.map(toMongoFilter);
  const out = {};
  for (const [k, v] of Object.entries(where)) {
    if (k === '$and' || k === '$or') out[k] = v.map(toMongoFilter);
    else out[TOP_LEVEL.has(k) ? k : `metadata.${k}`] = v;
  }
  return out;
}

const scoped = (collectionName, where) => {
  const f = toMongoFilter(where);
  return Object.keys(f).length ? { $and: [{ collectionName }, f] } : { collectionName };
};

export class DimensionMismatchError extends Error {}

let initPromise = null;
/** Forget the cached setup (tests drop the database, which also drops the search index). */
export function resetInit() {
  initPromise = null;
}
/** Creates the collection, a regular index and the vector search index (once). */
export function init() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const db = mongoose.connection.db;
    if (!(await db.listCollections({ name: COLLECTION }).toArray()).length) await db.createCollection(COLLECTION);
    await coll().createIndex({ collectionName: 1, docId: 1, version: 1 });
    const existing = await coll().listSearchIndexes(INDEX).toArray();
    if (existing.length) {
      const dims = existing[0].latestDefinition?.fields?.find((f) => f.type === 'vector')?.numDimensions;
      if (dims && dims !== config.embeddingDims) {
        throw new DimensionMismatchError(`Atlas vector index "${INDEX}" has ${dims} dimensions but EMBEDDING_DIMS is ${config.embeddingDims} (${config.embeddingModel}). ` +
          'Use the embedding model the index was built for, or drop the index and reprocess every document.');
      }
      console.log(`[vectors] Atlas vector index "${INDEX}" status: ${existing[0].status || 'unknown'}`);
      return;
    }
    await coll().createSearchIndex({
      name: INDEX,
      type: 'vectorSearch',
      definition: {
        fields: [
          { type: 'vector', path: 'embedding', numDimensions: config.embeddingDims, similarity: 'cosine' },
          { type: 'filter', path: 'collectionName' },
          { type: 'filter', path: 'docId' },
          { type: 'filter', path: 'version' },
        ],
      },
    });
    console.log(`[vectors] created Atlas vector index "${INDEX}" (${config.embeddingDims} dims); it becomes queryable in about a minute`);
  })().catch((e) => {
    initPromise = null;
    if (e instanceof DimensionMismatchError) throw e;
    console.error(`[vectors] could not set up the Atlas vector index automatically: ${e.message}. ` +
      `Create it in Atlas -> Search & Vector Search -> Create index -> Vector Search, on ${COLLECTION}, named ${INDEX} (see deploy/RENDER_VERCEL.md).`);
  });
  return initPromise;
}

export async function getCollection(name) {
  return {
    name,
    delete: async ({ ids, where } = {}) => {
      const filter = scoped(name, where);
      if (ids) filter._id = { $in: ids };
      await coll().deleteMany(filter);
    },
    count: () => coll().countDocuments({ collectionName: name }),
  };
}

export async function addChunks(collectionName, { ids, embeddings, documents, metadatas }) {
  const BATCH = 500;
  for (let i = 0; i < ids.length; i += BATCH) {
    const ops = ids.slice(i, i + BATCH).map((id, j) => {
      const metadata = metadatas[i + j] || {};
      return {
        replaceOne: {
          filter: { _id: id },
          replacement: {
            _id: id,
            collectionName,
            docId: metadata.docId,
            version: metadata.version,
            text: documents[i + j],
            metadata,
            embedding: Array.from(embeddings[i + j]),
          },
          upsert: true,
        },
      };
    });
    await coll().bulkWrite(ops, { ordered: false });
  }
}

export async function deleteWhere(collectionName, where) {
  await coll().deleteMany(scoped(collectionName, where));
}

export const deleteByDocId = (collectionName, docId) => deleteWhere(collectionName, { docId: String(docId) });

/** Vector search restricted by `where` inside $vectorSearch. Returns [{ id, text, metadata, score }]. */
export async function search(collectionName, queryEmbedding, k, where) {
  const rows = await coll()
    .aggregate([
      {
        $vectorSearch: {
          index: INDEX,
          path: 'embedding',
          queryVector: Array.from(queryEmbedding),
          numCandidates: Math.max(k * 20, 100),
          limit: k,
          filter: scoped(collectionName, where),
        },
      },
      { $project: { text: 1, metadata: 1, score: { $meta: 'vectorSearchScore' } } },
    ])
    .toArray();
  // Atlas reports cosine as (1 + cos) / 2; convert back to cosine similarity like Chroma (1 - distance).
  return rows.map((r) => ({ id: r._id, text: r.text, metadata: r.metadata || {}, score: 2 * r.score - 1 }));
}

export async function heartbeat() {
  await mongoose.connection.db.command({ ping: 1 });
  init()?.catch?.(() => {});
  return true;
}

export async function getChunks(collectionName, { where, limit = 50, offset = 0, embeddings = false } = {}) {
  const projection = embeddings ? {} : { embedding: 0 };
  const rows = await coll().find(scoped(collectionName, where), { projection }).sort({ _id: 1 }).skip(offset).limit(limit).toArray();
  return rows.map((r) => ({ id: r._id, text: r.text, metadata: r.metadata || {}, embedding: embeddings ? r.embedding : undefined }));
}

export async function countChunks(collectionName, where) {
  return coll().countDocuments(scoped(collectionName, where));
}

/** Removes chunks of a document that predate versioning (v1 data has no version field). */
export async function deleteLegacy(collectionName, docId) {
  await coll().deleteMany({ collectionName, docId: String(docId), version: { $exists: false } });
}

/**
 * Status of the vector search index: ready | building | missing | failed | unknown.
 * Atlas reports READY / BUILDING / PENDING / FAILED / STALE / DOES_NOT_EXIST.
 */
export async function indexStatus() {
  try {
    const [idx] = await coll().listSearchIndexes(INDEX).toArray();
    if (!idx) return { status: 'missing', index: INDEX };
    const raw = String(idx.status || '').toUpperCase();
    const status = raw === 'READY' || idx.queryable ? 'ready' : ['BUILDING', 'PENDING', 'STALE'].includes(raw) ? 'building' : raw === 'FAILED' ? 'failed' : 'unknown';
    return { status, index: INDEX, detail: raw || undefined };
  } catch (e) {
    // NamespaceNotFound before the first upload, or an older server without search index support.
    if (/ns does not exist|NamespaceNotFound/i.test(e.message)) return { status: 'missing', index: INDEX };
    return { status: 'unknown', index: INDEX, detail: e.message.slice(0, 120) };
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Atlas Vector Search is eventually consistent: freshly written vectors become searchable a few
 * seconds later. Polls a $vectorSearch restricted to this document version (using one of its own
 * vectors as the query) until the expected number of chunks is returned, or the timeout passes.
 */
export async function waitUntilSearchable(collectionName, docId, version, expected, { timeoutMs = 60000, intervalMs = 1500 } = {}) {
  const filter = { $and: [{ collectionName }, { docId: String(docId) }, { version }] };
  const probe = await coll().findOne(filter, { projection: { embedding: 1 } });
  if (!probe) return false;
  const want = Math.min(expected, 50);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const rows = await coll().aggregate([
        { $vectorSearch: { index: INDEX, path: 'embedding', queryVector: probe.embedding, numCandidates: Math.max(want * 2, 100), limit: want, filter } },
        { $project: { _id: 1 } },
      ]).toArray();
      if (rows.length >= want) return true;
    } catch (e) {
      // The index may still be building right after it was created; keep polling until the deadline.
      if (!/index|not.*found|INDEX_NOT|PlanExecutor/i.test(e.message)) throw e;
    }
    if (Date.now() >= deadline) return false;
    await sleep(intervalMs);
  }
}
