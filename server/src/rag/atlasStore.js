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

let initPromise = null;
/** Creates the collection, a regular index and the vector search index (once). */
export function init() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const db = mongoose.connection.db;
    if (!(await db.listCollections({ name: COLLECTION }).toArray()).length) await db.createCollection(COLLECTION);
    await coll().createIndex({ collectionName: 1, docId: 1, version: 1 });
    const existing = await coll().listSearchIndexes(INDEX).toArray();
    if (existing.length) {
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
  init();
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
