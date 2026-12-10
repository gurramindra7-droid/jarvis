import mongoose from 'mongoose';
import { config, assertSafeConfig } from './config.js';
import { createApp } from './app.js';
import { runMigrations } from './migrations.js';
import { resumePending } from './services/ingestQueue.js';
import { claimVectorSetup } from './services/deployment.js';
import { warmUp } from './rag/embedder.js';
import { initVectorStore, indexStatus, vectorBackend } from './rag/vectorStore.js';

function fatal(message) {
  console.error(`[startup] FATAL: ${message}`);
  process.exit(1);
}

try {
  assertSafeConfig();
} catch (e) {
  fatal(e.message);
}

await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 20000 }).catch((e) => fatal(`cannot connect to MongoDB (${e.message}). Check MONGO_URI and the database's network access list.`));
console.log(`[mongo] connected (database "${mongoose.connection.db.databaseName}")`);

// Refuse to share a database with a server that uses a different vector store (see services/deployment.js).
await claimVectorSetup().catch((e) => fatal(e.message));
await runMigrations();
console.log(`[vectors] backend: ${vectorBackend} · storage: ${config.storageBackend} · embed batch: ${config.ingest.embedBatch}`);
try {
  await initVectorStore();
} catch (e) {
  fatal(e.message); // e.g. the Atlas index was built for a different embedding dimension
}
indexStatus().then((s) => {
  if (s.status === 'missing') console.error(`[vectors] the vector search index "${s.index}" does not exist yet. Create it as described in deploy/RENDER_VERCEL.md (section 2) or check the [vectors] lines above.`);
  else if (s.status !== 'ready') console.warn(`[vectors] vector index status: ${s.status}${s.detail ? ` (${s.detail})` : ''}. Documents become searchable when it is ready.`);
}).catch(() => {});

const app = createApp();
app.listen(config.port, () => console.log(`[api] RAG 2.O API on http://localhost:${config.port}`));
warmUp()
  .then(() => resumePending())
  .catch((e) => console.error('[embedder] failed to load:', e.message));
