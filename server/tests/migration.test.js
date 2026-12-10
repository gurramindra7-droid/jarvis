import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { setup, teardown, client, mongoose, fakeEmbed, llmCalls, waitSearchable } from './helpers.js';
import { runMigrations } from '../src/migrations.js';
import { addChunks } from '../src/rag/vectorStore.js';
import { hashInviteCode } from '../src/services/invites.js';

// Simulates a database created by v1 (single company per user, role on the user, documents with
// status "ready", chats without conversations, vectors without version metadata).
describe('v1 -> RAG 2.O migration', () => {
  before(async () => {
    await setup();
    const db = mongoose.connection.db;
    const companyId = new mongoose.Types.ObjectId();
    const userId = new mongoose.Types.ObjectId();
    const docId = new mongoose.Types.ObjectId();
    await db.collection('companies').insertOne({ _id: companyId, name: 'Legacy Ltd', slug: 'legacy-ltd' });
    await db.collection('users').insertOne({ _id: userId, name: 'Old Admin', email: 'old@legacy.test', password: await bcrypt.hash('oldpassword', 10), company: companyId, role: 'admin' });
    await db.collection('documents').insertOne({ _id: docId, company: companyId, uploadedBy: userId, path: 'HR/handbook.txt', size: 100, chunkCount: 1, status: 'ready', createdAt: new Date(), updatedAt: new Date() });
    await db.collection('chats').insertOne({ user: userId, company: companyId, question: 'old q', answer: 'old a', grounded: true, sources: [], createdAt: new Date() });
    const text = 'The legacy handbook says the office closes at 6pm on Fridays.';
    await addChunks(`company_${companyId}`, { ids: [`${docId}_0`], embeddings: [fakeEmbed(`HR/handbook.txt\n${text}`)], documents: [text], metadatas: [{ docId: String(docId), path: 'HR/handbook.txt', chunkIndex: 0 }] });
    await waitSearchable(`company_${companyId}`, fakeEmbed(`HR/handbook.txt\n${text}`), docId); // Atlas indexes asynchronously
    // Invites from before the approval workflow (no status field) with the old unique code index.
    await db.collection('invites').dropIndex('codeHash_1');
    await db.collection('invites').createIndex({ codeHash: 1 }, { unique: true });
    const day = 86400000;
    const base = { company: companyId, role: 'member', groups: [], createdBy: userId, createdAt: new Date() };
    await db.collection('invites').insertMany([
      { ...base, email: 'open@legacy.test', codeHash: hashInviteCode('OPEN-OPEN-OPEN'), expiresAt: new Date(Date.now() + day) },
      { ...base, email: 'used@legacy.test', codeHash: hashInviteCode('USED-USED-USED'), expiresAt: new Date(Date.now() + day), usedAt: new Date() },
      { ...base, email: 'gone@legacy.test', codeHash: hashInviteCode('GONE-GONE-GONE'), expiresAt: new Date(Date.now() + day), revokedAt: new Date() },
      { ...base, email: 'old@legacy.test', codeHash: hashInviteCode('OLDX-OLDX-OLDX'), expiresAt: new Date(Date.now() - day) },
      { ...base, email: 'dup@legacy.test', codeHash: hashInviteCode('DUPA-DUPA-DUPA'), expiresAt: new Date(Date.now() + day), createdAt: new Date(Date.now() - 1000) },
      { ...base, email: 'dup@legacy.test', codeHash: hashInviteCode('DUPB-DUPB-DUPB'), expiresAt: new Date(Date.now() + day) },
    ]);
    await db.collection('invites').dropIndex('one_open_invite_per_email');
    await runMigrations();
    await runMigrations(); // idempotent
  });
  after(teardown);

  it('existing users keep working with a migrated membership', async () => {
    const c = client();
    assert.equal((await c.post('/api/auth/login', { email: 'old@legacy.test', password: 'oldpassword' })).status, 200);
    const me = (await c.get('/api/auth/me')).body;
    assert.equal(me.role, 'admin');
    assert.equal(me.company.name, 'Legacy Ltd');

    const docs = (await c.get('/api/documents')).body.items;
    assert.equal(docs[0].status, 'indexed');
    assert.equal(docs[0].accessPolicy, 'company', 'v1 documents keep company-wide access');
    assert.equal(docs[0].canDownload, false, 'no stored original for v1 uploads');

    llmCalls.length = 0;
    const r = await c.post('/api/chat/ask', { question: 'When does the office close on Fridays?' });
    assert.equal(r.status, 200);
    assert.ok(r.body.message.sources.length, 'legacy vectors are still retrievable');
    const convs = (await c.get('/api/chat/conversations')).body.conversations.map((x) => x.title);
    assert.ok(convs.includes('Earlier questions'));
  });

  it('pre-approval invites get an explicit status and open ones keep working', async () => {
    const db = mongoose.connection.db;
    const all = await db.collection('invites').find().toArray();
    assert.deepEqual(all.filter((i) => i.email === 'dup@legacy.test').map((i) => i.status).sort(), ['APPROVED', 'REVOKED'], 'only the newest duplicate stays open');
    const byEmail = Object.fromEntries(all.filter((i) => i.email !== 'dup@legacy.test').map((i) => [i.email, i.status]));
    assert.deepEqual(byEmail, { 'open@legacy.test': 'APPROVED', 'used@legacy.test': 'ACCEPTED', 'gone@legacy.test': 'REVOKED', 'old@legacy.test': 'EXPIRED' });
    const idx = (await db.collection('invites').indexes()).find((x) => x.name === 'codeHash_1');
    assert.ok(idx.partialFilterExpression, 'code index allows invites without a code');
    const c = client();
    const r = await c.post('/api/auth/register', { name: 'Olive', email: 'open@legacy.test', password: 'password123', inviteCode: 'OPEN-OPEN-OPEN' });
    assert.equal(r.status, 201);
  });
});
