import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  setup, teardown, client, anon, registerCompany, join, uploadAndIndex, txt, llmCalls, whenIdle, mongoose,
} from './helpers.js';
import { makePdf } from './fixtures.js';

// Secret marker words: if one of these ever reaches an unauthorized user or the LLM context of an
// unauthorized user, a test fails.
const FINANCE_SECRET = 'zebracorn';
const HR_SECRET = 'quokkalantern';
const GLOBEX_SECRET = 'nebulawhisk';

const s = {}; // shared state

describe('RAG 2.O security', () => {
  before(async () => {
    await setup();
    // Company A (Acme): admin, document manager + member in Finance, member without groups, read-only viewer.
    s.admin = await registerCompany('Ada Admin', 'ada@acme.test', 'Acme Corp');
    s.financeGroup = (await s.admin.post('/api/org/groups', { name: 'Finance' })).body.group.id;
    s.manager = await join(s.admin, 'Max Manager', 'max@acme.test', 'manager', [s.financeGroup]);
    s.fin = await join(s.admin, 'Fiona Finance', 'fiona@acme.test', 'member', [s.financeGroup]);
    s.plain = await join(s.admin, 'Paul Plain', 'paul@acme.test', 'member');
    s.viewer = await join(s.admin, 'Vera Viewer', 'vera@acme.test', 'viewer', [s.financeGroup]);
    s.finUserId = (await s.admin.get('/api/org/members')).body.members.find((m) => m.user.email === 'fiona@acme.test').user.id;

    // Company B (Globex)
    s.globex = await registerCompany('Gus Globex', 'gus@globex.test', 'Globex Inc');

    const pub = await uploadAndIndex(s.admin, [txt('cafeteria.txt', 'The cafeteria opens at 8am and serves lunch until 3pm every weekday.')], { accessPolicy: 'company' });
    s.publicId = pub[0].docId;
    const fin = await uploadAndIndex(s.manager, [txt('q3-bonus.md', `# Bonus pool\nThe Q3 bonus pool is 4.2 million rupees, code ${FINANCE_SECRET}. Bonus payouts happen in October.`, 'Finance/q3-bonus.md')], { accessPolicy: 'restricted', allowedGroups: [s.financeGroup] });
    s.financeId = fin[0].docId;
    const hr = await uploadAndIndex(s.admin, [txt('salary-bands.txt', `Engineer salary bands are confidential ${HR_SECRET}. Salary bands are reviewed yearly.`)], { accessPolicy: 'restricted', allowedUsers: [s.finUserId] });
    s.hrId = hr[0].docId;
    const g = await uploadAndIndex(s.globex, [txt('launch.txt', `The Globex launch codename is ${GLOBEX_SECRET}. The bonus pool launch is in October.`)], { accessPolicy: 'company' });
    s.globexId = g[0].docId;
  });

  after(teardown);

  it('documents are indexed with their access policies', async () => {
    const list = (await s.admin.get('/api/documents')).body;
    assert.equal(list.total, 3, 'admin sees all 3 Acme docs and nothing from Globex');
    assert.ok(list.items.every((d) => d.status === 'indexed'), JSON.stringify(list.items.map((d) => [d.path, d.status, d.error])));
  });

  it('1. an authenticated user can access an authorized document', async () => {
    const r = await s.fin.get(`/api/documents/${s.financeId}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.document.path, 'Finance/q3-bonus.md');
    const list = (await s.fin.get('/api/documents')).body.items.map((d) => d.id);
    assert.ok(list.includes(s.financeId) && list.includes(s.publicId) && list.includes(s.hrId));
    assert.equal(r.body.document.storageKey, undefined, 'storage keys never leave the server');
  });

  it('2. unauthenticated requests are rejected', async () => {
    for (const url of ['/api/documents', `/api/documents/${s.publicId}`, `/api/documents/${s.publicId}/download`, `/api/documents/${s.publicId}/preview`, '/api/chat/conversations', '/api/org/members']) {
      assert.equal((await anon().get(url)).status, 401, url);
    }
    const r = await anon().post('/api/chat/ask').set('x-rag-csrf', '1').send({ question: 'bonus pool' });
    assert.equal(r.status, 401);
  });

  it('state-changing requests without the CSRF header are refused', async () => {
    const r = await s.fin.agent.post('/api/chat/ask').send({ question: 'hello' });
    assert.equal(r.status, 403);
  });

  it('3. a user cannot access another company\'s documents', async () => {
    for (const url of [`/api/documents/${s.globexId}`, `/api/documents/${s.globexId}/download`, `/api/documents/${s.globexId}/preview`]) {
      assert.equal((await s.admin.get(url)).status, 404, url);
    }
    assert.equal((await s.admin.patch(`/api/documents/${s.globexId}/access`, { accessPolicy: 'company' })).status, 404);
    assert.equal((await s.admin.del(`/api/documents/${s.globexId}`)).status, 404);
    const list = (await s.globex.get('/api/documents')).body.items.map((d) => d.id);
    assert.deepEqual(list, [s.globexId]);
  });

  it('4. changing a document id does not bypass document permissions', async () => {
    for (const id of [s.financeId, s.hrId]) {
      for (const url of [`/api/documents/${id}`, `/api/documents/${id}/download`, `/api/documents/${id}/preview`]) {
        assert.equal((await s.plain.get(url)).status, 404, `plain member must not read ${url}`);
      }
      assert.equal((await s.plain.post(`/api/documents/${id}/reprocess`)).status, 404);
    }
    const ids = (await s.plain.get('/api/documents')).body.items.map((d) => d.id);
    assert.deepEqual(ids, [s.publicId]);
    const st = (await s.plain.get(`/api/documents/status?ids=${s.financeId},${s.hrId}`)).body.items;
    assert.equal(st.length, 0, 'status endpoint does not leak restricted documents');
    assert.equal((await s.plain.get('/api/documents/not-an-id')).status, 404);
    // a manager cannot manage documents uploaded by someone else
    assert.equal((await s.manager.patch(`/api/documents/${s.publicId}/access`, { accessPolicy: 'restricted' })).status, 404);
  });

  it('5. a user cannot grant themselves administrator privileges', async () => {
    const me = (await s.plain.get('/api/auth/me')).body;
    assert.equal(me.role, 'member');
    const members = (await s.admin.get('/api/org/members')).body.members;
    const paulMembership = members.find((m) => m.user.email === 'paul@acme.test').id;
    const adaMembership = members.find((m) => m.user.email === 'ada@acme.test').id;
    assert.equal((await s.plain.patch(`/api/org/members/${paulMembership}`, { role: 'admin' })).status, 403);
    assert.equal((await s.manager.patch(`/api/org/members/${paulMembership}`, { role: 'admin' })).status, 403);
    assert.equal((await s.plain.post('/api/org/invites', { email: 'x@acme.test', role: 'admin' })).status, 403);
    assert.equal((await s.admin.patch(`/api/org/members/${adaMembership}`, { role: 'member' })).status, 403, 'admins cannot demote themselves (no lockout)');
    assert.equal((await s.plain.get('/api/auth/me')).body.role, 'member');

    // Extra role/company fields at registration are ignored; joining an existing company needs an invite.
    const c = client();
    const r = await c.post('/api/auth/register', { name: 'Eve', email: 'eve@evil.test', password: 'password123', companyName: 'Acme Corp', role: 'admin', company: 'whatever' });
    assert.equal(r.status, 409);
    const r2 = await c.post('/api/auth/register', { name: 'Eve', email: 'eve@evil.test', password: 'password123', companyName: 'Evil Co', role: 'member' });
    assert.equal(r2.status, 201);
    assert.equal((await c.get('/api/documents')).body.total, 0, 'a new company sees nothing from Acme');
    // an invite for someone else's email cannot be used
    const pending = (await s.admin.post('/api/org/invites', { email: 'bob@acme.test', role: 'admin' })).body;
    assert.equal(pending.invite.status, 'PENDING_ADMIN_APPROVAL');
    assert.equal(pending.code, undefined, 'no usable code before approval');
    const code = (await s.admin.post(`/api/org/invites/${pending.invite.id}/approve`, {})).body.code;
    assert.ok(code);
    const r3 = await client().post('/api/auth/register', { name: 'Mallory', email: 'mallory@x.test', password: 'password123', inviteCode: code });
    assert.equal(r3.status, 400);
  });

  it('invites: clear reasons, existing accounts can join another company, no duplicate members', async () => {
    // an invite for an email that is already a member is refused
    const dup = await s.admin.post('/api/org/invites', { email: 'paul@acme.test', role: 'member' });
    assert.equal(dup.status, 409);
    // Gus (Globex admin) is invited to Acme; using it while signed in as someone else explains why it fails
    const code = (await s.admin.post('/api/org/invites', { email: 'gus@globex.test', role: 'viewer' })).body.code;
    const wrong = await s.plain.post('/api/auth/accept-invite', { code });
    assert.equal(wrong.status, 400);
    assert.match(wrong.body.error, /issued to gu\*+@globex\.test/);
    assert.match(wrong.body.error, /signed in as paul@acme\.test/);
    assert.match((await s.plain.post('/api/auth/accept-invite', { code: 'NOPE-NOPE-NOPE' })).body.error, /does not exist/);
    // existing account joins via the sign-in screen's "Join with invite" (needs the right password)
    const c = client();
    assert.equal((await c.post('/api/auth/register', { email: 'gus@globex.test', password: 'wrong-password', inviteCode: code })).status, 401);
    const ok = await c.post('/api/auth/register', { email: 'gus@globex.test', password: 'password123', inviteCode: code });
    assert.equal(ok.status, 200);
    const me = (await c.get('/api/auth/me')).body;
    assert.equal(me.company.name, 'Acme Corp');
    assert.equal(me.role, 'viewer');
    assert.deepEqual(me.memberships.map((m) => m.name).sort(), ['Acme Corp', 'Globex Inc']);
    assert.match((await c.post('/api/auth/register', { email: 'gus@globex.test', password: 'password123', inviteCode: code })).body.error, /already been used/);
    // his Globex data stays separate: switching back shows only Globex documents
    const globexId = me.memberships.find((m) => m.name === 'Globex Inc').companyId;
    assert.equal((await c.post('/api/auth/switch-company', { companyId: globexId })).status, 200);
    assert.deepEqual((await c.get('/api/documents')).body.items.map((d) => d.id), [s.globexId]);
    // keep the original shared client for Gus on Globex for later tests
    assert.equal((await s.globex.get('/api/auth/me')).body.company.name, 'Globex Inc');
  });

  it('6+7. unauthorized content is excluded from retrieval and never sent to the LLM', async () => {
    llmCalls.length = 0;
    const r = await s.plain.post('/api/chat/ask', { question: `What is the Q3 bonus pool ${FINANCE_SECRET}? salary bands ${HR_SECRET}? launch ${GLOBEX_SECRET}?` });
    assert.equal(r.status, 200);
    const msg = r.body.message;
    const blob = JSON.stringify(msg) + llmCalls.join('\n');
    for (const secret of [FINANCE_SECRET, HR_SECRET, GLOBEX_SECRET]) {
      const inAnswer = msg.answer.includes(secret) || msg.sources.some((x) => (x.excerpt || '').includes(secret));
      assert.ok(!inAnswer, `${secret} leaked into the answer/sources`);
    }
    for (const call of llmCalls) {
      // the question itself contains the words; the SOURCES block must not contain restricted text
      const sources = call.split('QUESTION:').slice(-2, -1)[0] || call;
      for (const secret of [FINANCE_SECRET, HR_SECRET, GLOBEX_SECRET]) assert.ok(!sources.includes(`code ${secret}`) && !sources.includes(`confidential ${secret}`) && !sources.includes(`codename is ${secret}`), `${secret} reached the LLM`);
    }
    assert.ok(!msg.sources.some((x) => [s.financeId, s.hrId, s.globexId].includes(String(x.docId))), blob.slice(0, 300));

    // an authorized user does get it
    llmCalls.length = 0;
    const ok = await s.fin.post('/api/chat/ask', { question: `What is the Q3 bonus pool ${FINANCE_SECRET}?` });
    assert.equal(ok.status, 200);
    assert.ok(ok.body.message.sources.some((x) => String(x.docId) === s.financeId), 'finance member gets the finance source');
    assert.ok(llmCalls.join('').includes(`code ${FINANCE_SECRET}`));
    assert.ok(!llmCalls.join('').includes(`codename is ${GLOBEX_SECRET}`), 'other companies never reach the LLM');
    s.finConversation = ok.body.conversation.id;
    s.finCitation = ok.body.message.sources.find((x) => String(x.docId) === s.financeId);
    assert.equal(s.finCitation.title, 'q3-bonus.md');
    assert.equal(s.finCitation.section, 'Bonus pool', 'citation carries the real section');
  });

  it('8+9. revoked access is enforced on documents, retrieval, history and citations', async () => {
    // revoke the Finance group's access
    const rv = await s.manager.patch(`/api/documents/${s.financeId}/access`, { accessPolicy: 'restricted', allowedGroups: [] });
    assert.equal(rv.status, 200);
    assert.equal((await s.fin.get(`/api/documents/${s.financeId}`)).status, 404);
    assert.equal((await s.fin.get(`/api/documents/${s.financeId}/download`)).status, 404);

    llmCalls.length = 0;
    const r = await s.fin.post('/api/chat/ask', { question: `What is the Q3 bonus pool ${FINANCE_SECRET}?`, conversationId: s.finConversation });
    assert.equal(r.status, 200);
    assert.ok(!r.body.message.sources.some((x) => String(x.docId) === s.financeId));
    assert.ok(!llmCalls.join('').includes(`code ${FINANCE_SECRET}`), 'revoked content (also in prior answers) never reaches the LLM');

    // old citation is redacted when the conversation is reopened
    const conv = (await s.fin.get(`/api/chat/conversations/${s.finConversation}`)).body;
    const first = conv.messages[0].sources.find((x) => x.n === s.finCitation.n);
    assert.deepEqual(first, { n: s.finCitation.n, restricted: true }, 'no title, path or excerpt of the revoked source');

    // the uploader still has access; restore for later tests
    assert.equal((await s.manager.get(`/api/documents/${s.financeId}`)).status, 200);
  });

  it('conversations are private to their owner', async () => {
    assert.equal((await s.plain.get(`/api/chat/conversations/${s.finConversation}`)).status, 404);
    assert.equal((await s.admin.get(`/api/chat/conversations/${s.finConversation}`)).status, 404);
    assert.equal((await s.plain.del(`/api/chat/conversations/${s.finConversation}`)).status, 404);
  });

  it('10. downloads require authorization and the download permission', async () => {
    const ok = await s.fin.get(`/api/documents/${s.publicId}/download`);
    assert.equal(ok.status, 200);
    assert.match(ok.headers['content-disposition'], /attachment; filename="cafeteria.txt"/);
    assert.equal(ok.headers['x-content-type-options'], 'nosniff');
    assert.match((ok.text ?? ok.body.toString()), /cafeteria opens/);
    assert.equal((await s.viewer.get(`/api/documents/${s.publicId}/download`)).status, 403, 'read-only users cannot download originals');
    assert.equal((await s.viewer.get(`/api/documents/${s.publicId}/preview`)).status, 200, 'but they can preview');
    assert.equal((await anon().get(`/api/documents/${s.publicId}/download`)).status, 401);
  });

  it('read-only users and members cannot upload or manage', async () => {
    for (const c of [s.viewer, s.plain]) {
      const r = await c.upload([txt('x.txt', 'hello world text file')]);
      assert.equal(r.status, 403);
    }
    assert.equal((await s.plain.del(`/api/documents/${s.publicId}`)).status, 404);
  });

  it('11. unsupported, disguised and path-traversal uploads are handled safely', async () => {
    const r = await s.admin.upload([
      txt('tool.exe', 'MZ binary'),
      txt('fake.pdf', 'this is not a pdf at all'),
      { name: 'binary.txt', buffer: Buffer.from([0x00, 0x01, 0x02, 0x03]) },
      txt('passwd.txt', 'root:x:0:0 traversal attempt test content', '../../../etc/passwd.txt'),
    ], { accessPolicy: 'restricted' });
    assert.equal(r.status, 202);
    const by = Object.fromEntries(r.body.results.map((x) => [x.path, x]));
    assert.equal(by['tool.exe'].status, 'rejected');
    assert.equal(by['fake.pdf'].status, 'rejected');
    assert.match(by['fake.pdf'].error, /PDF/);
    assert.equal(by['binary.txt'].status, 'rejected');
    assert.equal(by['etc/passwd.txt'].status, 'queued', 'traversal segments are stripped');
    await whenIdle();
    const Document = mongoose.model('Document');
    const d = await Document.findById(by['etc/passwd.txt'].docId).select('+storageKey').lean();
    assert.match(d.storageKey, /^[a-f0-9]{24}\/[a-f0-9]{32}\.txt$/, 'stored under a random name');
    assert.equal((await s.admin.upload([txt('evil.txt', 'x')], { accessPolicy: 'restricted', allowedGroups: ['000000000000000000000000'] })).status, 400, 'groups must belong to the company');
  });

  it('12. failed ingestion is reported, not marked indexed, and can be retried', async () => {
    const broken = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('garbage '.repeat(50))]);
    const [res] = await uploadAndIndex(s.admin, [{ name: 'broken.pdf', buffer: broken }], { accessPolicy: 'company' });
    const d = (await s.admin.get(`/api/documents/${res.docId}`)).body.document;
    assert.equal(d.status, 'failed');
    assert.ok(d.error && !/stack|at \w+ \(/.test(d.error), 'a safe error message is shown');
    const retry = await s.admin.post(`/api/documents/${res.docId}/reprocess`);
    assert.equal(retry.status, 200);
    await whenIdle();
    assert.equal((await s.admin.get(`/api/documents/${res.docId}`)).body.document.status, 'failed');
    // a failed document never feeds answers
    const ask = await s.plain.post('/api/chat/ask', { question: 'garbage garbage' });
    assert.ok(!ask.body.message.sources.some((x) => String(x.docId) === String(res.docId)));
  });

  it('new versions replace old content in retrieval', async () => {
    const v1 = await uploadAndIndex(s.admin, [txt('policy.txt', 'Remote work policy: employees may work remotely two days a week. walrusmoon')], { accessPolicy: 'company' });
    const v2 = await uploadAndIndex(s.admin, [txt('policy.txt', 'Remote work policy: employees may work remotely four days a week. pelicanstar')], { accessPolicy: 'company' });
    assert.equal(v2[0].docId, v1[0].docId);
    assert.equal(v2[0].version, 2);
    llmCalls.length = 0;
    await s.plain.post('/api/chat/ask', { question: 'remote work policy days walrusmoon pelicanstar' });
    const ctx = llmCalls.join('');
    assert.ok(ctx.includes('pelicanstar') && !ctx.includes('two days a week. walrusmoon'), 'only the current version is retrieved');
    const same = await s.admin.upload([txt('policy.txt', 'Remote work policy: employees may work remotely four days a week. pelicanstar')], { accessPolicy: 'company' });
    assert.equal(same.body.results[0].status, 'unchanged');
  });

  it('deleting a document removes it from retrieval', async () => {
    const [d] = await uploadAndIndex(s.admin, [txt('temp.txt', 'Temporary memo about the flamingoquartz project kickoff.')], { accessPolicy: 'company' });
    assert.equal((await s.admin.del(`/api/documents/${d.docId}`)).status, 200);
    llmCalls.length = 0;
    const r = await s.plain.post('/api/chat/ask', { question: 'flamingoquartz project kickoff memo' });
    assert.ok(!llmCalls.join('').includes('Temporary memo'), 'deleted content never reaches the LLM');
    assert.ok(!r.body.message.sources.some((x) => String(x.docId) === String(d.docId)));
  });

  it('13. authentication and chat flows keep working (login, streaming, logout)', async () => {
    const c = client();
    assert.equal((await c.post('/api/auth/login', { email: 'paul@acme.test', password: 'wrong-password' })).status, 401);
    assert.equal((await c.post('/api/auth/login', { email: 'paul@acme.test', password: 'password123' })).status, 200);
    const me = (await c.get('/api/auth/me')).body;
    assert.equal(me.company.name, 'Acme Corp');
    assert.ok(!JSON.stringify(me).includes('password'));

    // streaming answer
    const sse = await c.agent.post('/api/chat/ask').set('x-rag-csrf', '1').set('Accept', 'text/event-stream').send({ question: 'When does the cafeteria open?' });
    assert.equal(sse.status, 200);
    assert.match(sse.headers['content-type'], /text\/event-stream/);
    assert.match(sse.text, /event: token/);
    assert.match(sse.text, /event: done/);
    const done = JSON.parse(/event: done\ndata: (.*)\n/.exec(sse.text)[1]);
    assert.ok(done.message.sources.some((x) => String(x.docId) === s.publicId));
    assert.equal(done.message.grounded, true);

    const convs = (await c.get('/api/chat/conversations')).body.conversations;
    assert.ok(convs.length >= 1);
    assert.equal((await c.post(`/api/chat/messages/${done.message.id}/feedback`, { value: 'up' })).status, 200);

    // logout invalidates the session server-side (an old copy of the cookie stops working)
    const cookie = c.agent.jar.getCookie('rag2o_session', { domain: '127.0.0.1', path: '/api', script: false, secure: false });
    assert.equal((await c.post('/api/auth/logout')).status, 200);
    const replay = await anon().get('/api/auth/me').set('Cookie', `rag2o_session=${cookie?.value}`);
    assert.equal(replay.status, 401);
    // signing out of one browser leaves Paul's other sessions alone...
    assert.equal((await s.plain.get('/api/auth/me')).status, 200);
    // ...while "sign out of all sessions" ends every one of them (token version bump + session revocation)
    const other = client();
    assert.equal((await other.post('/api/auth/login', { email: 'paul@acme.test', password: 'password123' })).status, 200);
    const otherCookie = other.agent.jar.getCookie('rag2o_session', { domain: '127.0.0.1', path: '/api', script: false, secure: false });
    assert.equal((await other.post('/api/auth/logout-all')).status, 200);
    assert.equal((await s.plain.get('/api/auth/me')).status, 401);
    assert.equal((await anon().get('/api/auth/me').set('Cookie', `rag2o_session=${otherCookie?.value}`)).status, 401);
    assert.equal((await s.plain.post('/api/auth/login', { email: 'paul@acme.test', password: 'password123' })).status, 200);
  });

  it('suspended members lose access immediately', async () => {
    const members = (await s.admin.get('/api/org/members')).body.members;
    const vera = members.find((m) => m.user.email === 'vera@acme.test').id;
    assert.equal((await s.admin.patch(`/api/org/members/${vera}`, { status: 'suspended' })).status, 200);
    assert.equal((await s.viewer.get('/api/documents')).status, 403);
    const audit = (await s.admin.get('/api/org/audit')).body.items.map((e) => e.action);
    for (const a of ['member.status_changed', 'doc.access_changed', 'doc.uploaded', 'doc.downloaded', 'doc.access_denied']) assert.ok(audit.includes(a), `audit has ${a}`);
    assert.equal((await s.plain.get('/api/org/audit')).status, 403);
  });

  it('PDF citations carry real page numbers', async () => {
    const pdf = makePdf(['Introduction to the travel handbook.', 'Travel reimbursement limit is 5000 rupees per day for hotels.', 'Appendix contact list.']);
    const [d] = await uploadAndIndex(s.admin, [{ name: 'travel.pdf', buffer: pdf }], { accessPolicy: 'company' });
    const doc = (await s.admin.get(`/api/documents/${d.docId}`)).body.document;
    assert.equal(doc.status, 'indexed', doc.error);
    assert.equal(doc.stats.pages, 3);
    const r = await s.plain.post('/api/chat/ask', { question: 'travel reimbursement limit per day hotels' });
    const src = r.body.message.sources.find((x) => String(x.docId) === String(d.docId));
    assert.ok(src, JSON.stringify(r.body.message.sources));
    assert.equal(src.page, 2);
  });
});
