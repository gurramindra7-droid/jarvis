import mongoose from 'mongoose';
import { config, assertSafeConfig } from './config.js';
import { createApp } from './app.js';
import { runMigrations } from './migrations.js';
import { resumePending } from './services/ingestQueue.js';
import { warmUp } from './rag/embedder.js';
import { initVectorStore, vectorBackend } from './rag/vectorStore.js';

assertSafeConfig();
await mongoose.connect(config.mongoUri);
console.log('[mongo] connected');
await runMigrations();
console.log(`[vectors] backend: ${vectorBackend}`);
initVectorStore();

const app = createApp();
app.listen(config.port, () => console.log(`[api] RAG 2.O API on http://localhost:${config.port}`));
warmUp()
  .then(() => resumePending())
  .catch((e) => console.error('[embedder] failed to load:', e.message));
