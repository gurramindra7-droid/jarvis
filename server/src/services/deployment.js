// Guards against two servers with different vector stores sharing one database.
//
// Document status ("indexed"), the ingest queue and chat history live in MongoDB, but the vectors
// live in the configured vector store. If a laptop (VECTOR_STORE=chroma) and production
// (VECTOR_STORE=atlas) point at the same database, each picks up the other's queued uploads at
// startup, marks documents "indexed" whose vectors only exist in its own store, and the other side
// then answers "not enough evidence". The first server to start records its vector setup in the
// database; a server configured differently refuses to start.
import mongoose from 'mongoose';
import os from 'node:os';
import { config } from '../config.js';

const COLLECTION = 'system_state';
const KEY = 'vector_setup';

export const currentVectorSetup = () => ({
  backend: config.vectorStore,
  embeddingModel: config.embeddingModel,
  dims: config.embeddingDims,
});

export class DeploymentMismatchError extends Error {}

/** Records (first start) or verifies the vector setup this database was indexed with. */
export async function claimVectorSetup({ db = mongoose.connection.db } = {}) {
  const coll = db.collection(COLLECTION);
  const mine = currentVectorSetup();
  const existing = await coll.findOne({ _id: KEY });
  if (!existing) {
    // A database that already has indexed documents but no record was set up before this guard
    // existed; adopting it is the backward-compatible choice, and it is logged loudly.
    const indexed = await db.collection('documents').countDocuments({ status: 'indexed' }).catch(() => 0);
    await coll.updateOne({ _id: KEY }, { $setOnInsert: { ...mine, claimedAt: new Date(), claimedBy: os.hostname() } }, { upsert: true });
    if (indexed) console.warn(`[deployment] recorded vector setup ${mine.backend}/${mine.embeddingModel} for a database with ${indexed} indexed document(s). If those were indexed with a different VECTOR_STORE, reprocess them.`);
    return { claimed: true, setup: mine };
  }
  const diffs = ['backend', 'embeddingModel', 'dims'].filter((k) => String(existing[k]) !== String(mine[k]));
  if (diffs.length) {
    const was = `${existing.backend}/${existing.embeddingModel}/${existing.dims}d`;
    const now = `${mine.backend}/${mine.embeddingModel}/${mine.dims}d`;
    throw new DeploymentMismatchError(
      `This database ("${db.databaseName}") is indexed with vector setup ${was} (recorded by ${existing.claimedBy || 'another server'}), ` +
      `but this server is configured for ${now}. Two servers with different vector stores on one database corrupt each other's documents. ` +
      'Point MONGO_URI at a separate database (for local development use the Docker MongoDB from docker-compose.yml), ' +
      'or set VECTOR_STORE/EMBEDDING_MODEL/EMBEDDING_DIMS to match.'
    );
  }
  return { claimed: false, setup: mine };
}
