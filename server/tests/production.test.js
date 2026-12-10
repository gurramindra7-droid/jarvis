// Production-parity fixes: durable uploads (GridFS), restart recovery, "indexed means searchable",
// document-targeted questions (with the security invariants), specific error messages with request
// ids, config fail-fast and the shared-database guard. Runs against both vector backends.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {
  setup, teardown, registerCompany, join, uploadAndIndex, txt, llmCalls, whenIdle, mongoose, anon,
} from './helpers.js';
import { config, assertSafeConfig } from '../src/config.js';
import { providers } from '../src/rag/providers.js';
import { resumePending, INTERRUPTED_MESSAGE } from '../src/services/ingestQueue.js';
import { claimVectorSetup, DeploymentMismatchError } from '../src/services/deployment.js';
import { search, docScopeWhere, vectorBackend } from '../src/rag/vectorStore.js';
import { findTargetedDocs } from '../src/rag/targeting.js';
import { classifyProviderError } from '../src/rag/llm.js';
import { makePdf } from './fixtures.js';

const s = {};
const Document = () => mongoose.model('Document');
const doc = (id) => Document().findById(id).select('+storageKey').lean();

describe(`production parity (${vectorBackend})`, () => {
  before(async () => {
    await setup();
    s.admin = await registerCompany('Pia Prod', 'pia@prod.test', 'Prod Co');
    s.member = await join(s.admin, 'Mo Member', 'mo@prod.test', 'member');
    s.memberId = (await s.admin.get('/api/org/members')).body.members.find((m) => m.user.email === 'mo@prod.test').user.id;
    s.other = await registerCompany('Oz Other', 'oz@other.test', 'Other Co');
    s.company = (await s.admin.get('/api/auth/me')).body.company;
  });
  after(teardown);

  // ---------------------------------------------------------------- 1. durable uploads
  it('GridFS storage: uploads, downloads and re-indexing survive a wiped server disk', async () => {
    config.storageBackend = 'gridfs';
    try {
      const [r] = await uploadAndIndex(s.admin, [txt('handbook.txt', 'The gridfs handbook says remote work needs manager approval.')], { accessPolicy: 'company' });
      assert.equal((await doc(r.docId)).status, 'indexed');
      const files = await mongoose.connection.db.collection('uploads.files').countDocuments();
      assert.ok(files >= 1, 'original stored in GridFS');
      // Simulate a Render restart: the local disk is wiped.
      await fs.rm(config.storage.dir, { recursive: true, force: true });
      await fs.mkdir(config.storage.dir, { recursive: true });
      const dl = await s.admin.get(`/api/documents/${r.docId}/download`);
      assert.equal(dl.status, 200);
      assert.match(dl.text || dl.body.toString(), /remote work needs manager approval/);
      assert.equal((await s.admin.post(`/api/documents/${r.docId}/reprocess`)).status, 200);
      await whenIdle();
      assert.equal((await doc(r.docId)).status, 'indexed', 'retry after the restart finds the file');
      s.gridfsDoc = r.docId;
    } finally {
      config.storageBackend = 'local';
    }
  });

  it('a queued ingest whose original vanished (local disk wiped) fails with a clear, retryable reason', async () => {
    const [r] = await uploadAndIndex(s.admin, [txt('vanish.txt', 'This file will vanish before processing.')], { accessPolicy: 'company' });
    const d = await doc(r.docId);
    await fs.rm(`${config.storage.dir}/${d.storageKey}`, { force: true });
    await s.admin.post(`/api/documents/${r.docId}/reprocess`);
    await whenIdle();
    const after = await doc(r.docId);
    assert.equal(after.status, 'failed');
    assert.equal(after.errorCode, 'file_missing');
    assert.match(after.error, /no longer in storage/);
    const st = await s.admin.get(`/api/documents/status?ids=${r.docId}`);
    assert.equal(st.body.items[0].errorCode, 'file_missing');
  });

  // ---------------------------------------------------------------- 2. restarts / out-of-memory
  it('an interrupted ingest is retried after a restart, but never loops or stays "processing"', async () => {
    config.storageBackend = 'gridfs';
    try {
      const [ok] = await uploadAndIndex(s.admin, [txt('resume.txt', 'The resumable document mentions the pelican policy.')], { accessPolicy: 'company' });
      const [stuck] = await uploadAndIndex(s.admin, [txt('stuck.txt', 'The stuck document mentions the walrus policy.')], { accessPolicy: 'company' });
      // Simulate a crash mid-ingest: both left "processing"; one already interrupted the maximum number of times.
      await Document().updateOne({ _id: ok.docId }, { status: 'processing', ingestAttempts: 1, stage: 'embedding' });
      await Document().updateOne({ _id: stuck.docId }, { status: 'processing', ingestAttempts: config.ingest.maxAttempts, stage: 'embedding' });
      await resumePending();
      await whenIdle();
      assert.equal((await doc(ok.docId)).status, 'indexed', 'first interruption: retried and indexed');
      const st = await doc(stuck.docId);
      assert.equal(st.status, 'failed');
      assert.equal(st.errorCode, 'interrupted');
      assert.equal(st.error, INTERRUPTED_MESSAGE);
      // ... and it is retryable
      assert.equal((await s.admin.post(`/api/documents/${stuck.docId}/reprocess`)).status, 200);
      await whenIdle();
      assert.equal((await doc(stuck.docId)).status, 'indexed');
    } finally {
      config.storageBackend = 'local';
    }
  });

  it('a PDF without a text layer fails as "scanned", with errorCode no_text', async () => {
    const blank = await makePdf(['']);
    const [r] = await uploadAndIndex(s.admin, [{ name: 'scan.pdf', buffer: blank }], { accessPolicy: 'company' });
    const d = await doc(r.docId);
    assert.equal(d.status, 'failed');
    assert.equal(d.errorCode, 'no_text');
    assert.match(d.error, /scanned/);
  });

  // ---------------------------------------------------------------- 3. indexed means searchable
  it('"indexed" means searchable: a document is returned by the vector search as soon as it is marked indexed', async () => {
    const [r] = await uploadAndIndex(s.admin, [txt('fresh.txt', 'The fresh document describes the albatross protocol in detail.')], { accessPolicy: 'company' });
    assert.equal((await doc(r.docId)).status, 'indexed');
    const hits = await search(`company_${s.company.id}`, (await providers.embed(['albatross protocol']))[0], 3, docScopeWhere([r.docId]));
    assert.ok(hits.length >= 1, 'immediately searchable');
  });

  // ---------------------------------------------------------------- 5. document-targeted questions
  it('file-name matching only considers documents in scope', () => {
    const scope = [{ _id: 'a', path: 'Plans/2027_Syllabus.pdf', title: '2027_Syllabus.pdf' }, { _id: 'b', path: 'INDRA_RESUME.pdf', title: 'INDRA_RESUME.pdf' }];
    assert.deepEqual(findTargetedDocs('summarise 2027_Syllabus.pdf', scope).docs.map((d) => d._id), ['a']);
    assert.deepEqual(findTargetedDocs('Summarize the 2027 syllabus', scope).docs.map((d) => d._id), ['a']);
    assert.deepEqual(findTargetedDocs("what's in my resume?", scope).docs.map((d) => d._id), ['b']);
    assert.deepEqual(findTargetedDocs('what is the leave policy?', scope).docs, [], 'ordinary questions use normal retrieval');
    assert.deepEqual(findTargetedDocs('summarise secret-plan.pdf', scope).docs, [], 'unknown files are never targeted');
  });

  it('"summarise <file I can read>" answers from that file, with citations', async () => {
    const body = ['# Course plan', 'Week one covers vectors and matrices.', 'Week two covers probability.', 'The final exam is in December.'].join('\n\n');
    const [r] = await uploadAndIndex(s.admin, [txt('2027_Syllabus.md', body)], { accessPolicy: 'company' });
    s.syllabus = r.docId;
    llmCalls.length = 0;
    const res = await s.member.post('/api/chat/ask', { question: 'Summarise 2027_Syllabus.md' });
    assert.equal(res.status, 200);
    assert.equal(res.body.message.status, 'answered');
    assert.ok(res.body.message.sources.length >= 1);
    assert.ok(res.body.message.sources.every((x) => String(x.docId) === String(r.docId)), 'cites only the named file');
    assert.equal(llmCalls.length, 1);
    assert.match(llmCalls[0], /final exam is in December/);
    const chat = await mongoose.model('Chat').findOne({}, null, { sort: { createdAt: -1 } }).lean();
    assert.equal(chat.retrievalMode, 'document');
  });

  it('"summarise <file I cannot read>" returns not-enough-evidence and never calls the LLM', async () => {
    // Its own company, so the only readable document shares no words with the questions.
    const boss = await registerCompany('Quinn Quiet', 'quinn@quiet.test', 'Quiet Co');
    const staff = await join(boss, 'Sam Staff', 'sam@quiet.test', 'member');
    await uploadAndIndex(boss, [txt('cafeteria.txt', 'Cafeteria opens at 8am and serves lunch until 3pm.')], { accessPolicy: 'company' });
    const [r] = await uploadAndIndex(boss, [txt('Board_Minutes.md', 'Board minutes record zanzibar acquisition plans.')], { accessPolicy: 'restricted' });
    const [o] = await uploadAndIndex(s.other, [txt('Other_Roadmap.md', 'Other roadmap mentions orinoco launch.')], { accessPolicy: 'company' });
    for (const question of ['Summarise Board_Minutes.md', 'summarise board minutes', 'Summarise Other_Roadmap.md']) {
      llmCalls.length = 0;
      const res = await staff.post('/api/chat/ask', { question });
      assert.equal(res.status, 200, question);
      assert.equal(res.body.message.status, 'no_match', question);
      assert.equal(res.body.message.sources.length, 0, question);
      assert.equal(llmCalls.length, 0, `the LLM must not be called for: ${question}`);
    }
    // The owner, who can read it, gets the summary.
    llmCalls.length = 0;
    const own = await boss.post('/api/chat/ask', { question: 'Summarise Board_Minutes.md' });
    assert.equal(own.body.message.status, 'answered');
    assert.ok(own.body.message.sources.every((x) => String(x.docId) === String(r.docId)));
    assert.ok(o.docId);
  });

  it('a targeted question still only uses the indexed version of the document', async () => {
    await uploadAndIndex(s.admin, [txt('2027_Syllabus.md', 'Version two: the final exam moved to January.')], { accessPolicy: 'company' });
    llmCalls.length = 0;
    const res = await s.member.post('/api/chat/ask', { question: 'Summarise 2027_Syllabus.md' });
    assert.equal(res.body.message.status, 'answered');
    assert.match(llmCalls[0], /moved to January/);
    assert.doesNotMatch(llmCalls[0], /final exam is in December/, 'old version never reaches the LLM');
  });

  // ---------------------------------------------------------------- 6. honest errors + request ids
  it('provider failures map to specific messages with a request id (JSON and SSE)', async () => {
    const original = providers.generate;
    providers.generate = async () => { const e = new Error('Rate limit reached'); e.status = 429; throw e; };
    try {
      const r = await s.admin.post('/api/chat/ask', { question: 'What does the albatross protocol describe?' });
      assert.equal(r.status, 429);
      assert.equal(r.body.code, 'provider_busy');
      assert.match(r.body.error, /busy/);
      assert.match(r.body.requestId, /^[a-f0-9]{8}$/);
      assert.equal(r.headers['x-request-id'], r.body.requestId);
      const sse = await s.admin.agent.post('/api/chat/ask').set('x-rag-csrf', '1').set('Accept', 'text/event-stream').send({ question: 'What does the albatross protocol describe?' });
      assert.match(sse.text, /event: error/);
      assert.match(sse.text, /"code":"provider_busy"/);
      assert.match(sse.text, /"requestId":"[a-f0-9]{8}"/);
    } finally {
      providers.generate = original;
    }
    assert.equal(classifyProviderError(Object.assign(new Error('x'), { status: 401 })).code, 'provider_auth');
    assert.equal(classifyProviderError(Object.assign(new Error('connect ETIMEDOUT'), {})).code, 'provider_unreachable');
    assert.equal(classifyProviderError(Object.assign(new Error('bad gateway'), { status: 502 })).code, 'provider_unreachable');
  });

  it('health reports the vector index status and storage backend, and never caches', async () => {
    const r = await anon().get('/api/health');
    assert.equal(r.status, 200);
    assert.equal(r.body.mongo, true);
    assert.equal(r.body.vectors.backend, vectorBackend);
    assert.equal(r.body.vectors.index, 'ready');
    assert.equal(r.body.storage, 'local');
    assert.equal(r.headers['cache-control'], 'no-store');
  });

  it('unexpected server errors return a generic message plus request id, never a stack trace', async () => {
    const original = providers.embedOne;
    providers.embedOne = async () => { throw new Error('boom at secretFunction (/srv/app.js:1:1)'); };
    try {
      const r = await s.admin.post('/api/chat/ask', { question: 'anything' });
      assert.equal(r.status, 500);
      assert.equal(r.body.code, 'internal');
      assert.ok(r.body.requestId);
      assert.doesNotMatch(JSON.stringify(r.body), /secretFunction|app\.js/);
    } finally {
      providers.embedOne = original;
    }
  });

  // ---------------------------------------------------------------- 8. fail fast on bad config
  it('production refuses to start with a local database, weak secret, missing key or unknown backend', () => {
    const saved = { isProd: config.isProd, mongoUri: config.mongoUri, groq: config.groq.apiKey, jwt: config.auth.jwtSecret, vs: config.vectorStore, env: process.env.MONGO_URI };
    const errors = [];
    const orig = console.error;
    console.error = (m) => errors.push(String(m));
    try {
      config.isProd = true;
      config.mongoUri = 'mongodb://127.0.0.1:27017/company_rag';
      process.env.MONGO_URI = config.mongoUri;
      config.groq.apiKey = '';
      config.auth.jwtSecret = 'short';
      config.vectorStore = 'pinecone';
      assert.throws(() => assertSafeConfig(), /Refusing to start/);
      const all = errors.join('\n');
      for (const needle of ['MONGO_URI points to localhost', 'JWT_SECRET', 'GROQ_API_KEY', 'VECTOR_STORE="pinecone"']) assert.ok(all.includes(needle), `missing: ${needle}`);
      // a correct production config passes
      errors.length = 0;
      config.mongoUri = 'mongodb+srv://user:pw@cluster0.example.mongodb.net/company_rag';
      process.env.MONGO_URI = config.mongoUri;
      config.groq.apiKey = 'gsk_test';
      config.auth.jwtSecret = 'x'.repeat(48);
      config.vectorStore = saved.vs;
      assert.doesNotThrow(() => assertSafeConfig());
    } finally {
      console.error = orig;
      Object.assign(config, { isProd: saved.isProd, mongoUri: saved.mongoUri, vectorStore: saved.vs });
      config.groq.apiKey = saved.groq;
      config.auth.jwtSecret = saved.jwt;
      process.env.MONGO_URI = saved.env;
    }
  });

  it('a server with a different vector store refuses to share the database', async () => {
    const db = mongoose.connection.db;
    await db.collection('system_state').deleteMany({});
    const first = await claimVectorSetup();
    assert.equal(first.claimed, true);
    assert.equal((await claimVectorSetup()).claimed, false, 'same setup: allowed');
    await db.collection('system_state').updateOne({ _id: 'vector_setup' }, { $set: { backend: vectorBackend === 'atlas' ? 'chroma' : 'atlas', claimedBy: 'laptop' } });
    await assert.rejects(claimVectorSetup(), (e) => e instanceof DeploymentMismatchError && /separate database/.test(e.message));
    await db.collection('system_state').deleteMany({});
  });
});
