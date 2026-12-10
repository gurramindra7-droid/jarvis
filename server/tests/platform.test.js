// Invitation approval workflow, settings, sessions, notifications and operational insights.
// Real MongoDB + ChromaDB, fake embedding/LLM providers (see helpers.js).
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  setup, teardown, client, anon, registerCompany, join, uploadAndIndex, txt, whenIdle, mongoose,
} from './helpers.js';

const s = {};
const db = () => mongoose.connection.db;
const inviteDoc = (id) => db().collection('invites').findOne({ _id: new mongoose.Types.ObjectId(String(id)) });
const register = (c, email, code, name = 'New Person') => c.post('/api/auth/register', { name, email, password: 'password123', inviteCode: code });
const createInvite = (c, body) => c.post('/api/org/invites', body);

describe('RAG 2.O invitations, settings and insights', () => {
  before(async () => {
    await setup();
    s.admin = await registerCompany('Ada Admin', 'ada@acme.test', 'Acme Corp');
    s.fin = (await s.admin.post('/api/org/groups', { name: 'Finance' })).body.group.id;
    s.hr = (await s.admin.post('/api/org/groups', { name: 'HR' })).body.group.id;
    s.manager = await join(s.admin, 'Max Manager', 'max@acme.test', 'manager', [s.fin]);
    s.member = await join(s.admin, 'Mia Member', 'mia@acme.test', 'member');
    s.viewer = await join(s.admin, 'Vic Viewer', 'vic@acme.test', 'viewer');
    s.globex = await registerCompany('Gus Globex', 'gus@globex.test', 'Globex Inc');
  });
  after(teardown);

  // ------------------------------------------------------------------ invitations (17)
  it('INV-1 a Member invite is approved immediately and only a hash of the code is stored', async () => {
    const r = await createInvite(s.admin, { email: 'new.member@acme.test', role: 'member' });
    assert.equal(r.status, 201);
    assert.equal(r.body.invite.status, 'APPROVED');
    assert.match(r.body.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const raw = await inviteDoc(r.body.invite.id);
    assert.match(raw.codeHash, /^[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(raw).includes(r.body.code), 'raw code is never stored');
    const list = (await s.admin.get('/api/org/invites')).body.invites;
    assert.ok(!JSON.stringify(list).includes(r.body.code), 'raw code is never listed again');
    const audits = await db().collection('auditevents').find({}).toArray();
    assert.ok(!JSON.stringify(audits).includes(r.body.code), 'raw code is never written to the audit log');
    const c = client();
    assert.equal((await register(c, 'new.member@acme.test', r.body.code)).status, 201);
    assert.equal((await c.get('/api/auth/me')).body.role, 'member');
    assert.equal((await inviteDoc(r.body.invite.id)).status, 'ACCEPTED');
  });

  it('INV-2 a Read-only invite needs no approval but still needs a valid invite', async () => {
    const r = await createInvite(s.admin, { email: 'reader@acme.test', role: 'viewer' });
    assert.equal(r.body.invite.status, 'APPROVED');
    const c = client();
    assert.equal((await register(c, 'reader@acme.test', 'AAAA-BBBB-CCCC')).status, 400, 'no invite, no access');
    assert.equal((await register(c, 'reader@acme.test', r.body.code)).status, 201);
    assert.equal((await c.get('/api/auth/me')).body.role, 'viewer');
  });

  it('INV-3 a Document Manager invite starts PENDING_ADMIN_APPROVAL with no usable code', async () => {
    const r = await createInvite(s.admin, { email: 'pm@acme.test', role: 'manager' });
    assert.equal(r.status, 201);
    assert.equal(r.body.invite.status, 'PENDING_ADMIN_APPROVAL');
    assert.equal(r.body.code, undefined);
    const raw = await inviteDoc(r.body.invite.id);
    assert.equal(raw.codeHash, undefined, 'no code hash exists before approval');
    s.pendingByAdmin = r.body.invite.id;
  });

  it('INV-4 a Document Manager can request a manager invite; administrators are notified', async () => {
    const r = await createInvite(s.manager, { email: 'second.manager@acme.test', role: 'manager', groups: [s.fin], note: 'Runs the finance archive' });
    assert.equal(r.status, 201);
    assert.equal(r.body.invite.status, 'PENDING_ADMIN_APPROVAL');
    assert.equal(r.body.code, undefined);
    s.managerRequest = r.body.invite.id;
    const n = (await s.admin.get('/api/notifications')).body;
    assert.ok(n.items.some((x) => x.type === 'invite.approval_requested' && /second\.manager@acme\.test/.test(x.body)));
    assert.ok(n.unread >= 1);
    // managers see only their own invitations
    const mine = (await s.manager.get('/api/org/invites')).body.invites;
    assert.deepEqual(mine.map((i) => i.email), ['second.manager@acme.test']);
  });

  it('INV-5 a Document Manager cannot invite an administrator (no role escalation)', async () => {
    const r = await createInvite(s.manager, { email: 'boss@acme.test', role: 'admin' });
    assert.equal(r.status, 403);
    const ev = await db().collection('auditevents').findOne({ action: 'invite.escalation_denied' });
    assert.ok(ev && ev.outcome === 'denied');
    assert.equal((await createInvite(s.manager, { email: 'x@acme.test', role: 'owner' })).status, 400);
  });

  it('INV-6 members and read-only users cannot invite anyone', async () => {
    assert.equal((await createInvite(s.member, { email: 'friend@acme.test', role: 'viewer' })).status, 403);
    assert.equal((await createInvite(s.viewer, { email: 'friend@acme.test', role: 'viewer' })).status, 403);
    assert.equal((await s.member.get('/api/org/invites')).status, 403);
  });

  it('INV-7 only administrators can approve or reject', async () => {
    for (const c of [s.manager, s.member, s.viewer]) {
      assert.equal((await c.post(`/api/org/invites/${s.managerRequest}/approve`, {})).status, 403);
      assert.equal((await c.post(`/api/org/invites/${s.managerRequest}/reject`, {})).status, 403);
    }
    assert.equal((await inviteDoc(s.managerRequest)).status, 'PENDING_ADMIN_APPROVAL');
  });

  it('INV-8 approval issues the code once; acceptance creates a Document Manager; requester is notified', async () => {
    const a = await s.admin.post(`/api/org/invites/${s.managerRequest}/approve`, {});
    assert.equal(a.status, 200);
    assert.equal(a.body.invite.status, 'APPROVED');
    assert.ok(a.body.code);
    const raw = await inviteDoc(s.managerRequest);
    assert.ok(raw.approvedBy && raw.approvedAt);
    const c = client();
    assert.equal((await register(c, 'second.manager@acme.test', a.body.code, 'Sam Second')).status, 201);
    const me = (await c.get('/api/auth/me')).body;
    assert.equal(me.role, 'manager');
    assert.deepEqual(me.groups.map((g) => g.name), ['Finance']);
    assert.equal((await inviteDoc(s.managerRequest)).status, 'ACCEPTED');
    const types = (await s.manager.get('/api/notifications')).body.items.map((x) => x.type);
    assert.ok(types.includes('invite.approved') && types.includes('invite.accepted'), types.join(','));
    const actions = (await s.admin.get('/api/org/audit?action=invite')).body.items.map((e) => e.action);
    for (const x of ['invite.requested', 'invite.approved', 'invite.accepted']) assert.ok(actions.includes(x), x);
  });

  it('INV-9 rejection is final and the requester is notified', async () => {
    const r = await createInvite(s.manager, { email: 'nope@acme.test', role: 'manager' });
    const rej = await s.admin.post(`/api/org/invites/${r.body.invite.id}/reject`, { reason: 'Not needed' });
    assert.equal(rej.status, 200);
    const raw = await inviteDoc(r.body.invite.id);
    assert.equal(raw.status, 'REJECTED');
    assert.equal(raw.rejectionReason, 'Not needed');
    assert.equal((await s.admin.post(`/api/org/invites/${r.body.invite.id}/approve`, {})).status, 409, 'REJECTED -> APPROVED is not a valid transition');
    assert.equal((await s.admin.del(`/api/org/invites/${r.body.invite.id}`)).status, 409);
    const n = (await s.manager.get('/api/notifications')).body.items.find((x) => x.type === 'invite.rejected');
    assert.match(n.body, /Not needed/);
  });

  it('INV-10 a code works exactly once', async () => {
    const r = await createInvite(s.admin, { email: 'once@acme.test', role: 'member' });
    assert.equal((await register(client(), 'once@acme.test', r.body.code)).status, 201);
    const again = await register(client(), 'once@acme.test', r.body.code);
    assert.equal(again.status, 400);
    assert.match(again.body.error, /already been used/);
  });

  it('INV-11 a code is bound to the invited email address', async () => {
    const r = await createInvite(s.admin, { email: 'bound@acme.test', role: 'member' });
    const wrong = await register(client(), 'intruder@evil.test', r.body.code);
    assert.equal(wrong.status, 400);
    assert.match(wrong.body.error, /issued to bo\*+@acme\.test/);
    const wrongSignedIn = await s.member.post('/api/auth/accept-invite', { code: r.body.code });
    assert.equal(wrongSignedIn.status, 400);
    assert.equal((await inviteDoc(r.body.invite.id)).status, 'APPROVED', 'misuse does not consume the invite');
  });

  it('INV-12 expired invites cannot be used or approved and become EXPIRED', async () => {
    const r = await createInvite(s.admin, { email: 'late@acme.test', role: 'member' });
    await db().collection('invites').updateOne({ _id: new mongoose.Types.ObjectId(r.body.invite.id) }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const use = await register(client(), 'late@acme.test', r.body.code);
    assert.equal(use.status, 400);
    assert.match(use.body.error, /expired/);
    assert.equal((await inviteDoc(r.body.invite.id)).status, 'EXPIRED');

    const p = await createInvite(s.admin, { email: 'late.manager@acme.test', role: 'manager' });
    await db().collection('invites').updateOne({ _id: new mongoose.Types.ObjectId(p.body.invite.id) }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await s.admin.post(`/api/org/invites/${p.body.invite.id}/approve`, {})).status, 409);
    const listed = (await s.admin.get('/api/org/invites')).body.invites.find((i) => i.id === p.body.invite.id);
    assert.equal(listed.status, 'EXPIRED');
  });

  it('INV-13 revoked invites stop working; accepted invites cannot be revoked', async () => {
    const r = await createInvite(s.admin, { email: 'revoke.me@acme.test', role: 'member' });
    assert.equal((await s.admin.del(`/api/org/invites/${r.body.invite.id}`)).status, 200);
    const use = await register(client(), 'revoke.me@acme.test', r.body.code);
    assert.match(use.body.error, /revoked/);
    // issuing a new invite to the same email revokes the previous open one
    const a = await createInvite(s.admin, { email: 'twice@acme.test', role: 'member' });
    const b = await createInvite(s.admin, { email: 'twice@acme.test', role: 'viewer' });
    assert.equal((await inviteDoc(a.body.invite.id)).status, 'REVOKED');
    assert.match((await register(client(), 'twice@acme.test', a.body.code)).body.error, /revoked/);
    assert.equal((await register(client(), 'twice@acme.test', b.body.code)).status, 201);
    assert.equal((await s.admin.del(`/api/org/invites/${b.body.invite.id}`)).status, 409, 'ACCEPTED -> REVOKED is invalid');
    // a manager can revoke only their own invitations
    const own = await createInvite(s.manager, { email: 'm.own@acme.test', role: 'viewer' });
    assert.equal((await s.manager.del(`/api/org/invites/${a.body.invite.id}`)).status, 404);
    assert.equal((await s.manager.del(`/api/org/invites/${own.body.invite.id}`)).status, 200);
  });

  it('INV-14 only valid state transitions are possible', async () => {
    const m = await createInvite(s.admin, { email: 'approved.already@acme.test', role: 'member' });
    assert.equal((await s.admin.post(`/api/org/invites/${m.body.invite.id}/approve`, {})).status, 409, 'APPROVED -> APPROVED');
    assert.equal((await s.admin.post(`/api/org/invites/${m.body.invite.id}/reject`, {})).status, 409, 'APPROVED -> REJECTED');
    const { TRANSITIONS, canTransition } = await import('../src/services/invites.js');
    for (const terminal of ['REJECTED', 'ACCEPTED', 'EXPIRED', 'REVOKED']) assert.deepEqual(TRANSITIONS[terminal], []);
    assert.ok(canTransition('PENDING_ADMIN_APPROVAL', 'APPROVED'));
    assert.ok(!canTransition('PENDING_ADMIN_APPROVAL', 'ACCEPTED'), 'a pending invite can never be accepted');
    assert.ok(!canTransition('REJECTED', 'APPROVED'));
  });

  it('INV-15 concurrent approvals and acceptances succeed exactly once', async () => {
    const p = await createInvite(s.admin, { email: 'race@acme.test', role: 'manager' });
    const results = await Promise.all([1, 2, 3].map(() => s.admin.post(`/api/org/invites/${p.body.invite.id}/approve`, {})));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409]);
    const code = results.find((r) => r.status === 200).body.code;
    // an existing account (Gus from Globex) races itself accepting the same code
    const g = await createInvite(s.admin, { email: 'gus@globex.test', role: 'member' });
    const tries = await Promise.all([1, 2, 3].map(() => client().post('/api/auth/register', { email: 'gus@globex.test', password: 'password123', inviteCode: g.body.code })));
    assert.equal(tries.filter((r) => r.status === 200).length, 1, JSON.stringify(tries.map((r) => [r.status, r.body.error])));
    const users = await db().collection('users').findOne({ email: 'gus@globex.test' });
    assert.equal(await db().collection('memberships').countDocuments({ user: users._id }), 2, 'one Globex + exactly one Acme membership');
    assert.ok(code);
  });

  it('INV-16 invitations are isolated between companies', async () => {
    const acme = await createInvite(s.admin, { email: 'iso@acme.test', role: 'manager' });
    const id = acme.body.invite.id;
    assert.equal((await s.globex.post(`/api/org/invites/${id}/approve`, {})).status, 404);
    assert.equal((await s.globex.post(`/api/org/invites/${id}/reject`, {})).status, 404);
    assert.equal((await s.globex.del(`/api/org/invites/${id}`)).status, 404);
    const globexList = (await s.globex.get('/api/org/invites')).body.invites;
    assert.ok(!globexList.some((i) => i.email.endsWith('@acme.test')));
    assert.equal((await inviteDoc(id)).status, 'PENDING_ADMIN_APPROVAL');
    // groups from another company cannot be attached to an invite
    assert.equal((await createInvite(s.globex, { email: 'g2@globex.test', role: 'member', groups: [s.fin] })).status, 400);
  });

  it('INV-17 policies: four-eyes approval, department limits, domain allow-list, manager invites switch', async () => {
    // a second administrator joins (approved by the only admin)
    s.admin2 = await join(s.admin, 'Abe Admin', 'abe@acme.test', 'admin');
    const own = await createInvite(s.admin, { email: 'fourEyes@acme.test', role: 'manager' });
    assert.equal(own.body.invite.selfApprovalBlocked, true);
    assert.equal((await s.admin.post(`/api/org/invites/${own.body.invite.id}/approve`, {})).status, 403, 'cannot approve your own request when another admin exists');
    assert.equal((await s.admin2.post(`/api/org/invites/${own.body.invite.id}/approve`, {})).status, 200);
    // managers may only place people in their own departments
    assert.equal((await createInvite(s.manager, { email: 'hr.person@acme.test', role: 'viewer', groups: [s.hr] })).status, 403);
    // domain allow-list and the managers-can-invite switch are enforced by the server
    assert.equal((await s.admin.patch('/api/settings/company', { inviteDomains: ['acme.test'], managersCanInvite: false })).status, 200);
    assert.equal((await createInvite(s.admin, { email: 'outsider@gmail.test', role: 'member' })).status, 400);
    assert.equal((await createInvite(s.manager, { email: 'any@acme.test', role: 'viewer' })).status, 403);
    assert.equal((await s.admin.patch('/api/settings/company', { inviteDomains: [], managersCanInvite: true })).status, 200);
    assert.equal((await createInvite(s.manager, { email: 'any@acme.test', role: 'viewer' })).status, 201);
    // a manager cannot replace (revoke) an invitation someone else issued
    const adminInv = await createInvite(s.admin, { email: 'vip@acme.test', role: 'member' });
    assert.equal((await createInvite(s.manager, { email: 'vip@acme.test', role: 'viewer' })).status, 409);
    assert.equal((await inviteDoc(adminInv.body.invite.id)).status, 'APPROVED');
    // approval re-checks today's domain rules
    const req = await createInvite(s.manager, { email: 'late.rule@other.test', role: 'manager', groups: [s.fin] });
    await s.admin.patch('/api/settings/company', { inviteDomains: ['acme.test'] });
    assert.equal((await s.admin2.post(`/api/org/invites/${req.body.invite.id}/approve`, {})).status, 409);
    await s.admin.patch('/api/settings/company', { inviteDomains: [] });
    // concurrent creation never leaves two open invitations for one email
    await Promise.all([1, 2, 3].map(() => createInvite(s.admin, { email: 'burst@acme.test', role: 'member' })));
    assert.equal(await db().collection('invites').countDocuments({ email: 'burst@acme.test', status: { $in: ['PENDING_ADMIN_APPROVAL', 'APPROVED'] } }), 1);
  });

  // ------------------------------------------------------------------ settings
  it('settings: profile name is editable, email is not', async () => {
    assert.equal((await s.member.patch('/api/settings/profile', { name: '  Mia   M. ' })).status, 200);
    assert.equal((await s.member.get('/api/auth/me')).body.user.name, 'Mia M.');
    assert.equal((await s.member.patch('/api/settings/profile', { name: 'Mia', email: 'other@x.test' })).status, 400);
    assert.equal((await s.member.patch('/api/settings/profile', { name: '' })).status, 400);
    assert.equal((await s.member.patch('/api/settings/profile', { name: 'x'.repeat(121) })).status, 400);
    assert.equal((await s.member.get('/api/auth/me')).body.user.email, 'mia@acme.test');
  });

  it('settings: preferences are validated and persist across sessions', async () => {
    assert.equal((await s.member.patch('/api/settings/preferences', { motion: 'fast' })).status, 400);
    assert.equal((await s.member.patch('/api/settings/preferences', { density: 'tiny' })).status, 400);
    assert.equal((await s.member.patch('/api/settings/preferences', { notifications: { email: true } })).status, 400);
    const r = await s.member.patch('/api/settings/preferences', { motion: 'reduce', density: 'compact' });
    assert.equal(r.status, 200);
    const fresh = client();
    await fresh.post('/api/auth/login', { email: 'mia@acme.test', password: 'password123' });
    const prefs = (await fresh.get('/api/auth/me')).body.preferences;
    assert.equal(prefs.motion, 'reduce');
    assert.equal(prefs.density, 'compact');
  });

  it('settings: company settings are administrator-only and company-scoped', async () => {
    assert.equal((await s.manager.get('/api/settings/company')).status, 403);
    assert.equal((await s.manager.patch('/api/settings/company', { name: 'Hacked' })).status, 403);
    assert.equal((await s.admin.patch('/api/settings/company', { inviteDomains: ['not a domain'] })).status, 400);
    assert.equal((await s.admin.patch('/api/settings/company', { inviteTtlDays: 90 })).status, 400);
    assert.equal((await s.admin.patch('/api/settings/company', { slug: 'other' })).status, 400);
    const r = await s.admin.patch('/api/settings/company', { name: 'Acme Corporation', defaultAccessPolicy: 'company', inviteTtlDays: 3 });
    assert.equal(r.status, 200);
    assert.equal((await s.member.get('/api/auth/me')).body.company.name, 'Acme Corporation');
    assert.equal((await s.globex.get('/api/settings/company')).body.company.name, 'Globex Inc');
    assert.equal((await s.globex.get('/api/settings/company')).body.company.settings.defaultAccessPolicy, 'restricted');
    // new invite lifetime applies
    const inv = await createInvite(s.admin, { email: 'ttl@acme.test', role: 'member' });
    const days = (new Date(inv.body.invite.expiresAt) - Date.now()) / 86400000;
    assert.ok(days > 2.9 && days < 3.1, String(days));
    // the default access policy applies to uploads that do not choose one
    const [d] = await uploadAndIndex(s.manager, [txt('default-policy.txt', 'Parking is free for employees on level two.')], {});
    assert.equal((await s.member.get(`/api/documents/${d.docId}`)).body.document.accessPolicy, 'company');
    assert.equal((await s.member.get('/api/documents/meta')).body.defaultAccessPolicy, 'company');
    await s.admin.patch('/api/settings/company', { defaultAccessPolicy: 'restricted' });
    const [d2] = await uploadAndIndex(s.manager, [txt('restricted-default.txt', 'Board meeting notes for the quarter.')], {});
    assert.equal((await s.member.get(`/api/documents/${d2.docId}`)).status, 404, 'restricted by default again');
  });

  it('settings: integration info never exposes secrets, hosts or paths', async () => {
    for (const c of [s.admin, s.viewer]) {
      const r = await c.get('/api/settings/system');
      assert.equal(r.status, 200);
      const blob = JSON.stringify(r.body);
      assert.ok(!blob.includes(process.env.JWT_SECRET));
      assert.ok(!blob.includes(process.env.STORAGE_DIR));
      assert.ok(!/localhost|127\.0\.0\.1|mongodb:\/\//.test(blob));
      assert.ok(!/apiKey|"key"/i.test(blob));
      assert.equal(r.body.email.configured, false);
    }
    assert.ok((await s.admin.get('/api/settings/system')).body.retrieval);
    assert.equal((await s.viewer.get('/api/settings/system')).body.retrieval, undefined);
  });

  it('sessions: list, revoke one browser, and other users cannot revoke them', async () => {
    const phone = client();
    await phone.post('/api/auth/login', { email: 'vic@acme.test', password: 'password123' });
    const list = (await s.viewer.get('/api/settings/sessions')).body.sessions;
    assert.ok(list.length >= 2);
    assert.equal(list.filter((x) => x.current).length, 1);
    const phoneSession = (await phone.get('/api/settings/sessions')).body.sessions.find((x) => x.current);
    assert.equal((await s.member.del(`/api/settings/sessions/${phoneSession.id}`)).status, 404, 'cannot revoke another user\'s session');
    assert.equal((await s.viewer.del(`/api/settings/sessions/${phoneSession.id}`)).status, 200);
    assert.equal((await phone.get('/api/auth/me')).status, 401);
    assert.equal((await s.viewer.get('/api/auth/me')).status, 200);
  });

  // ------------------------------------------------------------------ notifications
  it('notifications: real processing outcomes, own and company-scoped, preference-aware', async () => {
    await uploadAndIndex(s.manager, [txt('ok.md', '# Office\nThe office closes at 7pm.')], { accessPolicy: 'company' });
    await uploadAndIndex(s.manager, [{ name: 'broken.pdf', buffer: Buffer.from(`%PDF-1.4\n${'x'.repeat(200)}`) }], { accessPolicy: 'company' });
    await whenIdle();
    const items = (await s.manager.get('/api/notifications')).body.items;
    assert.ok(items.some((n) => n.type === 'doc.indexed'));
    assert.ok(items.some((n) => n.type === 'doc.failed' && /broken\.pdf/.test(n.body)));
    assert.ok(!(await s.member.get('/api/notifications')).body.items.some((n) => n.type.startsWith('doc.')), 'others do not get my processing notifications');
    const id = items[0].id;
    assert.equal((await s.member.post(`/api/notifications/${id}/read`)).status, 404);
    assert.equal((await s.globex.post(`/api/notifications/${id}/read`)).status, 404);
    assert.equal((await s.manager.post(`/api/notifications/${id}/read`)).status, 200);
    assert.equal((await s.manager.post('/api/notifications/read-all')).status, 200);
    assert.equal((await s.manager.get('/api/notifications')).body.unread, 0);
    // switched off -> no new processing notifications
    await s.manager.patch('/api/settings/preferences', { notifications: { processing: false } });
    await uploadAndIndex(s.manager, [txt('quiet.txt', 'Quiet hours start at 10pm.')], { accessPolicy: 'company' });
    assert.equal((await s.manager.get('/api/notifications?unread=1')).body.items.length, 0);
  });

  // ------------------------------------------------------------------ insights
  it('insights: operational stats are admin-only, real and company-scoped', async () => {
    const q = await s.member.post('/api/chat/ask', { question: 'When does the office close?' });
    assert.equal(q.status, 200);
    await s.member.post(`/api/chat/messages/${q.body.message.id}/feedback`, { value: 'down' });
    await s.globex.post('/api/chat/ask', { question: 'When does the office close?' });
    await s.member.get('/api/org/members'); // a denial
    assert.equal((await s.manager.get('/api/vectors/query-stats')).status, 403);
    const st = (await s.admin.get('/api/vectors/query-stats?window=7d')).body;
    assert.equal(st.total, 1, 'only Acme questions');
    assert.equal(st.feedback.down, 1);
    assert.ok(st.accessDenials.total >= 1);
    assert.ok(st.ingestion.failed >= 1);
    assert.ok(st.latency.p50Ms !== null);
    assert.equal((await s.globex.get('/api/vectors/query-stats')).body.total, 1);
    const qs = (await s.admin.get('/api/vectors/queries?feedback=down')).body;
    assert.equal(qs.total, 1);
    assert.equal((await s.admin.get('/api/vectors/queries?user=not-an-id')).status, 200, 'bad filters are ignored, not injected');
  });

  it('unauthenticated access to the new endpoints is refused', async () => {
    for (const url of ['/api/settings/sessions', '/api/settings/system', '/api/settings/company', '/api/notifications', '/api/org/invites']) {
      assert.equal((await anon().get(url)).status, 401, url);
    }
    assert.equal((await anon().patch('/api/settings/profile').set('x-rag-csrf', '1').send({ name: 'x' })).status, 401);
  });
});
