// Vector store facade. VECTOR_STORE=chroma (default: local docker or Chroma Cloud) or
// VECTOR_STORE=atlas (MongoDB Atlas Vector Search, uses the same MONGO_URI database).
import { config } from '../config.js';
import * as chroma from './chromaStore.js';
import * as atlas from './atlasStore.js';

const impl = config.vectorStore === 'atlas' ? atlas : chroma;
export const vectorBackend = config.vectorStore === 'atlas' ? 'atlas' : 'chroma';

export const createChromaClient = chroma.createChromaClient;
export const initVectorStore = () => (impl.init ? impl.init() : Promise.resolve());
export const resetVectorStore = () => impl.resetInit?.();
export const getCollection = (...a) => impl.getCollection(...a);
export const addChunks = (...a) => impl.addChunks(...a);
export const deleteWhere = (...a) => impl.deleteWhere(...a);
export const deleteByDocId = (...a) => impl.deleteByDocId(...a);
export const search = (...a) => impl.search(...a);
export const heartbeat = (...a) => impl.heartbeat(...a);
export const getChunks = (...a) => impl.getChunks(...a);
export const countChunks = (...a) => impl.countChunks(...a);
export const deleteLegacy = (...a) => impl.deleteLegacy(...a);
export const indexStatus = (...a) => impl.indexStatus(...a);
export const waitUntilSearchable = (...a) => impl.waitUntilSearchable(...a);

/** Builds a `where` that only matches the given document ids (same shape for both backends). */
export function docScopeWhere(docIds) {
  const ids = docIds.map(String);
  return ids.length === 1 ? { docId: ids[0] } : { docId: { $in: ids } };
}
