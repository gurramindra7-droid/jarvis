// Test harness: real MongoDB + ChromaDB (separate test database / collections / storage folder),
// deterministic fake embedding + LLM providers so tests need no network or API keys.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';

process.env.NODE_ENV = 'test';
// TEST_VECTOR_STORE=atlas runs the same suite against MongoDB Atlas Vector Search, using the local
// atlas-local container (docker compose --profile atlas up -d atlas-local) unless TEST_MONGO_URI is set.
const atlas = (process.env.TEST_VECTOR_STORE || 'chroma') === 'atlas';
process.env.VECTOR_STORE = atlas ? 'atlas' : 'chroma';
process.env.MONGO_URI = process.env.TEST_MONGO_URI || (atlas ? 'mongodb://127.0.0.1:27019/rag2o_test?directConnection=true' : 'mongodb://127.0.0.1:27018/rag2o_test');
process.env.STORAGE_BACKEND = process.env.TEST_STORAGE_BACKEND || 'local';
process.env.SEARCHABLE_TIMEOUT_MS = process.env.SEARCHABLE_TIMEOUT_MS || '90000';
process.env.STORAGE_DIR = fsSync.mkdtempSync(path.join(os.tmpdir(), 'rag2o-test-storage-'));
process.env.JWT_SECRET = 'test-secret-0123456789abcdef-test';
process.env.MIN_SIMILARITY = '0.12';
process.env.TOP_K = '6';
process.env.COOKIE_SECURE = 'false';

const mongoose = (await import('mongoose')).default;
const request = (await import('supertest')).default;
const { createApp } = await import('../src/app.js');
const { providers } = await import('../src/rag/providers.js');
const { whenIdle } = await import('../src/services/ingestQueue.js');
const { ChromaClient } = await import('chromadb');
const { config } = await import('../src/config.js');
const vectors = await import('../src/rag/vectorStore.js');

// ---- fake providers -------------------------------------------------------------------------
const DIM = 384;
export function fakeEmbed(text) {
  const v = new Array(DIM).fill(0);
  for (const w of text.toLowerCase().match(/[a-z0-9]{3,}/g) || []) {
    let h = 2166136261;
    for (const c of w) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
    v[h % DIM] += 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}
/** Every message list sent to the "LLM" is recorded here so tests can inspect it. */
export const llmCalls = [];
providers.embed = async (texts) => texts.map(fakeEmbed);
providers.embedOne = async (t) => fakeEmbed(t);
providers.generate = async (messages, { onToken } = {}) => {
  llmCalls.push(messages.map((m) => m.content).join('\n'));
  const user = messages[messages.length - 1].content;
  const first = /\[1\] \(([^)]*)\)\n([^\n]*)/.exec(user);
  const answer = `Based on ${first?.[1] || 'the sources'}: ${first?.[2]?.slice(0, 120) || ''} [1]`;
  if (onToken) for (const part of answer.match(/.{1,12}/g)) onToken(part);
  return answer;
};

// ---- lifecycle --------------------------------------------------------------------------------
export const app = createApp();

export async function setup() {
  await mongoose.connect(process.env.MONGO_URI);
  await mongoose.connection.db.dropDatabase();
  await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
  if (vectors.vectorBackend === 'atlas') {
    // Dropping the database also dropped the vector search index: recreate it and wait until it is queryable.
    vectors.resetVectorStore();
    await vectors.initVectorStore();
    const deadline = Date.now() + 180000;
    while ((await vectors.indexStatus()).status !== 'ready') {
      if (Date.now() > deadline) throw new Error('Atlas vector index did not become ready within 3 minutes');
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

export async function teardown() {
  await whenIdle();
  if (vectors.vectorBackend === 'chroma') {
    const chroma = new ChromaClient(config.chroma);
    const Company = mongoose.model('Company');
    for (const c of await Company.find()) {
      try { await chroma.deleteCollection({ name: c.collectionName }); } catch {}
    }
  }
  await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
  await fs.rm(process.env.STORAGE_DIR, { recursive: true, force: true });
}

export { whenIdle, mongoose };

/** Waits until vectors written directly (not via the ingest pipeline) are returned by the search.
 *  Chroma is immediate; Atlas Vector Search indexes asynchronously. */
export async function waitSearchable(collectionName, embedding, docId, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await vectors.search(collectionName, embedding, 1, { docId: String(docId) })).length) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`vectors for ${docId} were not searchable within ${timeoutMs} ms`);
}

// ---- HTTP helpers -----------------------------------------------------------------------------
/** A logged-in browser-like client (cookie jar + CSRF header). */
export function client() {
  const agent = request.agent(app);
  const withCsrf = (r) => r.set('x-rag-csrf', '1');
  return {
    agent,
    get: (url) => agent.get(url),
    post: (url, body) => withCsrf(agent.post(url)).send(body),
    patch: (url, body) => withCsrf(agent.patch(url)).send(body),
    del: (url) => withCsrf(agent.delete(url)),
    upload: (files, fields = {}) => {
      let r = withCsrf(agent.post('/api/documents/upload'));
      for (const [k, v] of Object.entries(fields)) r = r.field(k, typeof v === 'string' ? v : JSON.stringify(v));
      for (const f of files) {
        r = r.attach('files', f.buffer, f.name);
        r = r.field('paths', f.path || f.name);
      }
      return r;
    },
  };
}
export const anon = () => request(app);

export async function registerCompany(name, email, companyName) {
  const c = client();
  const r = await c.post('/api/auth/register', { name, email, password: 'password123', companyName });
  if (r.status !== 201) throw new Error(`register failed ${r.status} ${JSON.stringify(r.body)}`);
  return c;
}

export async function invite(admin, email, role = 'member', groups = []) {
  const r = await admin.post('/api/org/invites', { email, role, groups });
  if (r.status !== 201) throw new Error(`invite failed ${r.status} ${JSON.stringify(r.body)}`);
  if (r.body.code) return r.body.code;
  // Elevated roles start PENDING_ADMIN_APPROVAL; approve (the only admin may approve their own request).
  const a = await admin.post(`/api/org/invites/${r.body.invite.id}/approve`, {});
  if (a.status !== 200) throw new Error(`approve failed ${a.status} ${JSON.stringify(a.body)}`);
  return a.body.code;
}

export async function join(admin, name, email, role, groups = []) {
  const code = await invite(admin, email, role, groups);
  const c = client();
  const r = await c.post('/api/auth/register', { name, email, password: 'password123', inviteCode: code });
  if (r.status !== 201) throw new Error(`join failed ${r.status} ${JSON.stringify(r.body)}`);
  return c;
}

export async function uploadAndIndex(c, files, fields) {
  const r = await c.upload(files, fields);
  if (r.status !== 202) throw new Error(`upload failed ${r.status} ${JSON.stringify(r.body)}`);
  await whenIdle();
  return r.body.results;
}

export const txt = (name, text, p) => ({ name, path: p, buffer: Buffer.from(text) });
