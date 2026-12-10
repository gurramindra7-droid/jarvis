// ChromaDB backend (local docker / Chroma Cloud). One collection per company; every chunk carries
// docId + version metadata so retrieval can be restricted to authorized, current documents.
import { ChromaClient, CloudClient } from 'chromadb';
import { config } from '../config.js';

// Self-hosted Chroma (docker) by default; Chroma Cloud when CHROMA_API_KEY is set.
const useCloud = Boolean(config.chroma.apiKey);
export function createChromaClient() {
  if (useCloud) {
    const { apiKey, tenant, database } = config.chroma;
    return new CloudClient({ apiKey, tenant, database });
  }
  return new ChromaClient({ host: config.chroma.host, port: config.chroma.port, ssl: config.chroma.ssl });
}
const client = createChromaClient();

const cache = new Map();

export async function getCollection(name) {
  if (cache.has(name)) return cache.get(name);
  const col = await client.getOrCreateCollection({
    name,
    embeddingFunction: null,
    // Chroma Cloud indexes with SPANN, self-hosted with HNSW; both use cosine distance.
    configuration: useCloud ? { spann: { space: 'cosine' } } : { hnsw: { space: 'cosine' } },
  });
  cache.set(name, col);
  return col;
}

export async function addChunks(collectionName, { ids, embeddings, documents, metadatas }) {
  const col = await getCollection(collectionName);
  const BATCH = 500;
  for (let i = 0; i < ids.length; i += BATCH) {
    await col.upsert({
      ids: ids.slice(i, i + BATCH),
      embeddings: embeddings.slice(i, i + BATCH),
      documents: documents.slice(i, i + BATCH),
      metadatas: metadatas.slice(i, i + BATCH),
    });
  }
}

export async function deleteWhere(collectionName, where) {
  const col = await getCollection(collectionName);
  await col.delete({ where });
}

export const deleteByDocId = (collectionName, docId) => deleteWhere(collectionName, { docId: String(docId) });

/** Builds a Chroma `where` that only matches the given document ids. */
export function docScopeWhere(docIds) {
  const ids = docIds.map(String);
  return ids.length === 1 ? { docId: ids[0] } : { docId: { $in: ids } };
}

/**
 * Vector search restricted by `where` (applied inside ChromaDB, before ranking), so chunks outside
 * the scope can never be returned. Returns [{ id, text, metadata, score }] with cosine similarity.
 */
export async function search(collectionName, queryEmbedding, k, where) {
  const col = await getCollection(collectionName);
  const res = await col.query({
    queryEmbeddings: [queryEmbedding],
    nResults: k,
    where,
    include: ['documents', 'metadatas', 'distances'],
  });
  const docs = res.documents?.[0] || [];
  return docs.map((text, i) => ({
    id: res.ids[0][i],
    text,
    metadata: res.metadatas[0][i] || {},
    score: 1 - res.distances[0][i],
  }));
}

export async function heartbeat() {
  return client.heartbeat();
}

/** Raw read of a collection (admin Insights, previews). */
export async function getChunks(collectionName, { where, limit = 50, offset = 0, embeddings = false } = {}) {
  const col = await getCollection(collectionName);
  const res = await col.get({
    where,
    limit,
    offset,
    include: embeddings ? ['documents', 'metadatas', 'embeddings'] : ['documents', 'metadatas'],
  });
  return res.ids.map((id, i) => ({
    id,
    text: res.documents[i],
    metadata: res.metadatas[i] || {},
    embedding: embeddings ? Array.from(res.embeddings[i]) : undefined,
  }));
}

export async function countChunks(collectionName, where) {
  const col = await getCollection(collectionName);
  if (!where) return col.count();
  const res = await col.get({ where, include: [] });
  return res.ids.length;
}
