// Company administration: members, roles, departments (groups), invites, audit log.
import { Router } from 'express';
import Membership from '../models/Membership.js';
import Group from '../models/Group.js';
import Invite from '../models/Invite.js';
import User from '../models/User.js';
import Document from '../models/Document.js';
import AuditEvent from '../models/AuditEvent.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import Company from '../models/Company.js';
import { ROLES, ROLE_LABELS, ELEVATED_ROLES, can } from '../security/permissions.js';
import { audit } from '../services/audit.js';
import { hashInviteCode, newInviteCode, transition, expireStale } from '../services/invites.js';
import { notify, companyAdmins } from '../services/notifications.js';
import { badRequest, conflict, forbidden, idList, isId, notFound, pageParams } from '../utils/http.js';

const router = Router();
router.use(authenticate);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function companyGroupIds(companyId, ids) {
  if (!ids.length) return [];
  const found = await Group.find({ _id: { $in: ids }, company: companyId }, '_id').lean();
  if (found.length !== ids.length) throw badRequest('One or more groups do not exist in this company');
  return found.map((g) => g._id);
}

// ---- groups (readable by every member: used for filters and sharing) ----
router.get('/groups', async (req, res) => {
  const groups = await Group.find({ company: req.ctx.company._id }).sort({ name: 1 }).lean();
  const counts = await Membership.aggregate([
    { $match: { company: req.ctx.company._id, status: 'active' } },
    { $unwind: '$groups' },
    { $group: { _id: '$groups', n: { $sum: 1 } } },
  ]);
  const byId = new Map(counts.map((c) => [String(c._id), c.n]));
  res.json({ groups: groups.map((g) => ({ id: g._id, name: g.name, description: g.description, members: byId.get(String(g._id)) || 0 })) });
});

router.post('/groups', requirePermission('org.manage'), async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name || name.length > 60) throw badRequest('Group name must be 1–60 characters');
  try {
    const g = await Group.create({ company: req.ctx.company._id, name, description: String(req.body?.description || '').slice(0, 200) });
    await audit(req, 'group.created', { type: 'group', id: g._id, label: name });
    res.status(201).json({ group: { id: g._id, name: g.name } });
  } catch (e) {
    if (e.code === 11000) throw conflict('A group with that name already exists');
    throw e;
  }
});

router.delete('/groups/:id', requirePermission('org.manage'), async (req, res) => {
  if (!isId(req.params.id)) throw notFound('Group not found');
  const g = await Group.findOne({ _id: req.params.id, company: req.ctx.company._id });
  if (!g) throw notFound('Group not found');
  await Membership.updateMany({ company: req.ctx.company._id }, { $pull: { groups: g._id } });
  await Document.updateMany({ company: req.ctx.company._id }, { $pull: { allowedGroups: g._id } });
  await g.deleteOne();
  await audit(req, 'group.deleted', { type: 'group', id: g._id, label: g.name });
  res.json({ ok: true });
});

// ---- member directory (names only) for sharing documents with specific people ----
router.get('/directory', requirePermission('members.directory'), async (req, res) => {
  const ms = await Membership.find({ company: req.ctx.company._id, status: 'active' }).populate('user', 'name email').lean();
  res.json({ users: ms.filter((m) => m.user).map((m) => ({ id: m.user._id, name: m.user.name, email: m.user.email })) });
});

// ---- members ----
router.get('/members', requirePermission('org.manage'), async (req, res) => {
  const ms = await Membership.find({ company: req.ctx.company._id }).populate('user', 'name email').populate('groups', 'name').sort({ createdAt: 1 }).lean();
  res.json({
    roles: ROLES.map((r) => ({ id: r, label: ROLE_LABELS[r] })),
    members: ms.filter((m) => m.user).map((m) => ({
      id: m._id,
      user: { id: m.user._id, name: m.user.name, email: m.user.email },
      role: m.role,
      status: m.status,
      groups: m.groups.map((g) => ({ id: g._id, name: g.name })),
      joinedAt: m.createdAt,
      isYou: String(m.user._id) === String(req.ctx.user._id),
    })),
  });
});

router.patch('/members/:id', requirePermission('org.manage'), async (req, res) => {
  if (!isId(req.params.id)) throw notFound('Member not found');
  const m = await Membership.findOne({ _id: req.params.id, company: req.ctx.company._id }).populate('user', 'email');
  if (!m) throw notFound('Member not found');
  const isSelf = String(m.user._id) === String(req.ctx.user._id);
  const { role, status, groups } = req.body || {};
  const changes = {};

  if (role !== undefined && role !== m.role) {
    if (!ROLES.includes(role)) throw badRequest('Unknown role');
    if (isSelf) throw forbidden('You cannot change your own role');
    changes.role = { from: m.role, to: role };
    m.role = role;
  }
  if (status !== undefined && status !== m.status) {
    if (!['active', 'suspended'].includes(status)) throw badRequest('Unknown status');
    if (isSelf) throw forbidden('You cannot suspend yourself');
    changes.status = { from: m.status, to: status };
    m.status = status;
  }
  if (groups !== undefined) {
    const ids = await companyGroupIds(req.ctx.company._id, idList(groups, 'groups'));
    changes.groups = { from: m.groups.map(String), to: ids.map(String) };
    m.groups = ids;
  }
  // Never leave a company without an active administrator.
  const wasActiveAdmin = (changes.role?.from ?? m.role) === 'admin' && (changes.status?.from ?? m.status) === 'active';
  const isActiveAdmin = m.role === 'admin' && m.status === 'active';
  if (wasActiveAdmin && !isActiveAdmin) {
    const otherAdmins = await Membership.countDocuments({ company: req.ctx.company._id, role: 'admin', status: 'active', _id: { $ne: m._id } });
    if (!otherAdmins) throw forbidden('A company needs at least one active administrator');
  }
  await m.save();
  if (changes.role) await audit(req, 'member.role_changed', { type: 'user', id: m.user._id, label: m.user.email }, { meta: changes.role });
  if (changes.status) await audit(req, 'member.status_changed', { type: 'user', id: m.user._id, label: m.user.email }, { meta: changes.status });
  if (changes.groups) await audit(req, 'member.groups_changed', { type: 'user', id: m.user._id, label: m.user.email }, { meta: changes.groups });
  res.json({ ok: true });
});

// ---- invites (state machine in services/invites.js) ----
const isAdmin = (req) => can(req.ctx.role, 'org.manage');
const sameUser = (a, b) => a && b && String(a) === String(b);
const person = (u) => (u?.name ? { id: u._id, name: u.name, email: u.email } : undefined);

function inviteDTO(i, req, activeAdmins = 1) {
  const mine = sameUser(i.createdBy?._id || i.createdBy, req.ctx.user._id);
  const open = ['PENDING_ADMIN_APPROVAL', 'APPROVED'].includes(i.status);
  // Four-eyes rule: an administrator may approve their own elevated invite only when no other
  // active administrator exists.
  const selfBlocked = mine && activeAdmins > 1;
  return {
    id: i._id,
    email: i.email,
    role: i.role,
    roleLabel: ROLE_LABELS[i.role],
    groups: (i.groups || []).map((g) => g?.name).filter(Boolean),
    status: i.status,
    codeHint: i.status === 'APPROVED' ? i.codeHint : undefined,
    note: i.note,
    createdAt: i.createdAt,
    expiresAt: i.expiresAt,
    createdBy: person(i.createdBy),
    approvedBy: person(i.approvedBy),
    approvedAt: i.approvedAt,
    rejectedBy: person(i.rejectedBy),
    rejectedAt: i.rejectedAt,
    rejectionReason: i.rejectionReason,
    acceptedAt: i.usedAt,
    revokedAt: i.revokedAt,
    canDecide: isAdmin(req) && i.status === 'PENDING_ADMIN_APPROVAL' && !selfBlocked,
    selfApprovalBlocked: isAdmin(req) && i.status === 'PENDING_ADMIN_APPROVAL' && selfBlocked,
    canRevoke: open && (isAdmin(req) || mine),
  };
}

async function loadInvite(req, id) {
  if (!isId(id)) throw notFound('Invite not found');
  const filter = { _id: id, company: req.ctx.company._id };
  if (!isAdmin(req)) filter.createdBy = req.ctx.user._id; // managers only see their own requests
  const inv = await Invite.findOne(filter);
  if (!inv) throw notFound('Invite not found');
  return inv;
}

const populateInvite = (q) => q.populate('groups', 'name').populate('createdBy', 'name email').populate('approvedBy', 'name email').populate('rejectedBy', 'name email');

router.get('/invites', requirePermission('members.invite'), async (req, res) => {
  await expireStale({ company: req.ctx.company._id });
  const filter = { company: req.ctx.company._id };
  if (!isAdmin(req)) filter.createdBy = req.ctx.user._id;
  if (req.query.status && /^[A-Z_]{4,30}$/.test(req.query.status)) filter.status = req.query.status;
  const [invites, admins] = await Promise.all([
    populateInvite(Invite.find(filter)).sort({ createdAt: -1 }).limit(300).lean(),
    Membership.countDocuments({ company: req.ctx.company._id, role: 'admin', status: 'active' }),
  ]);
  const company = await Company.findById(req.ctx.company._id, 'settings').lean();
  res.json({
    invites: invites.map((i) => inviteDTO(i, req, admins)),
    // Roles this user may invite (server-side rule, mirrored here only for the form).
    roles: (isAdmin(req) ? ROLES : ['member', 'viewer', 'manager']).map((r) => ({ id: r, label: ROLE_LABELS[r], needsApproval: ELEVATED_ROLES.includes(r) })),
    policy: { managersCanInvite: company?.settings?.managersCanInvite !== false, inviteDomains: company?.settings?.inviteDomains || [], inviteTtlDays: company?.settings?.inviteTtlDays || 7 },
  });
});

router.post('/invites', requirePermission('members.invite'), async (req, res) => {
  const email = String(req.body?.email || '').toLowerCase().trim();
  const role = req.body?.role || 'member';
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 300) : undefined;
  if (!EMAIL_RE.test(email) || email.length > 254) throw badRequest('A valid email is required');
  if (!ROLES.includes(role)) throw badRequest('Unknown role');
  const company = await Company.findById(req.ctx.company._id);
  const settings = company.settings || {};
  if (!isAdmin(req)) {
    if (settings.managersCanInvite === false) throw forbidden('Your administrator has turned off invitations by Document Managers.');
    if (role === 'admin') {
      await audit(req, 'invite.escalation_denied', { type: 'invite', label: email }, { outcome: 'denied', meta: { role } });
      throw forbidden('Only administrators can invite administrators.');
    }
  }
  const domains = settings.inviteDomains || [];
  if (domains.length && !domains.includes(email.split('@')[1])) {
    throw badRequest(`Invitations are limited to these email domains: ${domains.join(', ')}`);
  }
  const groupIds = idList(req.body?.groups, 'groups');
  if (!isAdmin(req)) {
    // Managers can only place people in departments they belong to themselves.
    const own = new Set(req.ctx.groupIds.map(String));
    if (groupIds.some((g) => !own.has(g))) throw forbidden('You can only add people to departments you belong to.');
  }
  const groups = await companyGroupIds(req.ctx.company._id, groupIds);
  const invitedUser = await User.findOne({ email }, '_id');
  if (invitedUser && (await Membership.exists({ company: req.ctx.company._id, user: invitedUser._id }))) {
    throw conflict(`${email} is already a member of this company.`);
  }
  // One open invite per email: issuing a new one revokes the previous one.
  const open = await Invite.find({ company: req.ctx.company._id, email, status: { $in: ['PENDING_ADMIN_APPROVAL', 'APPROVED'] } }, '_id createdBy');
  // Managers may only replace their own open invitations, never an administrator's or a colleague's.
  if (!isAdmin(req) && open.some((o) => !sameUser(o.createdBy, req.ctx.user._id))) {
    throw conflict(`${email} already has an open invitation from someone else. Ask an administrator.`);
  }
  for (const o of open) await transition(o._id, 'REVOKED', { revokedAt: new Date(), revokedBy: req.ctx.user._id }, { company: req.ctx.company._id });

  const ttlMs = (settings.inviteTtlDays || 7) * 86400000;
  const needsApproval = ELEVATED_ROLES.includes(role);
  let code;
  const doc = {
    company: req.ctx.company._id, email, role, groups, note,
    createdBy: req.ctx.user._id,
    expiresAt: new Date(Date.now() + ttlMs),
  };
  if (needsApproval) {
    doc.status = 'PENDING_ADMIN_APPROVAL'; // no usable code exists until an administrator approves
  } else {
    code = newInviteCode();
    Object.assign(doc, { status: 'APPROVED', codeHash: hashInviteCode(code), codeHint: code.slice(-4), approvedAt: new Date(), approvedBy: req.ctx.user._id });
  }
  let invite;
  try {
    invite = await Invite.create(doc);
  } catch (e) {
    if (e.code === 11000) throw conflict('Another invitation for this email was just created. Refresh and try again.');
    throw e;
  }
  await audit(req, needsApproval ? 'invite.requested' : 'invite.created', { type: 'invite', id: invite._id, label: email }, { meta: { role, status: invite.status } });
  if (needsApproval) {
    const admins = (await companyAdmins(req.ctx.company._id)).filter((a) => !sameUser(a, req.ctx.user._id));
    await notify(admins, req.ctx.company._id, {
      type: 'invite.approval_requested',
      title: `Approval needed: ${ROLE_LABELS[role]} invite`,
      body: `${req.ctx.user.name} wants to invite ${email} as ${ROLE_LABELS[role]}.`,
      link: '/app/access?tab=approvals',
    });
  }
  const admins = await Membership.countDocuments({ company: req.ctx.company._id, role: 'admin', status: 'active' });
  const full = await populateInvite(Invite.findById(invite._id)).lean();
  res.status(201).json({ invite: inviteDTO(full, req, admins), code });
});

router.post('/invites/:id/approve', requirePermission('org.manage'), async (req, res) => {
  const inv = await loadInvite(req, req.params.id);
  if (inv.status !== 'PENDING_ADMIN_APPROVAL') throw conflict(`This invite is ${inv.status.toLowerCase().replace(/_/g, ' ')} and cannot be approved.`);
  if (inv.expiresAt <= new Date()) {
    await transition(inv._id, 'EXPIRED', {}, { company: req.ctx.company._id });
    throw conflict('This invite request expired. Ask for a new one.');
  }
  if (sameUser(inv.createdBy, req.ctx.user._id)) {
    const admins = await Membership.countDocuments({ company: req.ctx.company._id, role: 'admin', status: 'active' });
    if (admins > 1) {
      await audit(req, 'invite.self_approval_denied', { type: 'invite', id: inv._id, label: inv.email }, { outcome: 'denied' });
      throw forbidden('Another administrator must approve an invite you requested.');
    }
  }
  // Re-check today's rules: the domain allow-list may have changed, or the person may have joined meanwhile.
  const company = await Company.findById(req.ctx.company._id, 'settings').lean();
  const domains = company?.settings?.inviteDomains || [];
  if (domains.length && !domains.includes(inv.email.split('@')[1])) {
    throw conflict(`Invitations are now limited to: ${domains.join(', ')}. Reject this request instead.`);
  }
  const existing = await User.findOne({ email: inv.email }, '_id');
  if (existing && (await Membership.exists({ company: req.ctx.company._id, user: existing._id }))) {
    throw conflict(`${inv.email} is already a member of this company. Reject this request instead.`);
  }
  const code = newInviteCode();
  const updated = await transition(inv._id, 'APPROVED', {
    codeHash: hashInviteCode(code), codeHint: code.slice(-4), approvedBy: req.ctx.user._id, approvedAt: new Date(),
    expiresAt: new Date(Date.now() + (company?.settings?.inviteTtlDays || 7) * 86400000),
  }, { company: req.ctx.company._id, expiresAt: { $gt: new Date() } });
  if (!updated) throw conflict('This invite was changed by someone else. Refresh and try again.');
  await audit(req, 'invite.approved', { type: 'invite', id: inv._id, label: inv.email }, { meta: { role: inv.role } });
  if (!sameUser(inv.createdBy, req.ctx.user._id)) {
    await notify([inv.createdBy], req.ctx.company._id, {
      type: 'invite.approved',
      title: `${ROLE_LABELS[inv.role]} invite approved`,
      body: `${req.ctx.user.name} approved the invitation for ${inv.email}. The approver has the one-time code.`,
      link: '/app/access?tab=invitations',
    });
  }
  const full = await populateInvite(Invite.findById(inv._id)).lean();
  res.json({ invite: inviteDTO(full, req), code });
});

router.post('/invites/:id/reject', requirePermission('org.manage'), async (req, res) => {
  const inv = await loadInvite(req, req.params.id);
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : undefined;
  const updated = await transition(inv._id, 'REJECTED', { rejectedBy: req.ctx.user._id, rejectedAt: new Date(), rejectionReason: reason }, { company: req.ctx.company._id });
  if (!updated) throw conflict(`This invite is ${inv.status.toLowerCase().replace(/_/g, ' ')} and cannot be rejected.`);
  await audit(req, 'invite.rejected', { type: 'invite', id: inv._id, label: inv.email }, { meta: { role: inv.role } });
  if (!sameUser(inv.createdBy, req.ctx.user._id)) {
    await notify([inv.createdBy], req.ctx.company._id, {
      type: 'invite.rejected',
      title: `${ROLE_LABELS[inv.role]} invite rejected`,
      body: `${req.ctx.user.name} rejected the invitation for ${inv.email}${reason ? `: ${reason}` : '.'}`,
      link: '/app/access?tab=closed',
    });
  }
  res.json({ ok: true });
});

router.delete('/invites/:id', requirePermission('members.invite'), async (req, res) => {
  const inv = await loadInvite(req, req.params.id);
  const updated = await transition(inv._id, 'REVOKED', { revokedAt: new Date(), revokedBy: req.ctx.user._id }, { company: req.ctx.company._id });
  if (!updated) throw conflict(`This invite is ${inv.status.toLowerCase().replace(/_/g, ' ')} and cannot be revoked.`);
  await audit(req, 'invite.revoked', { type: 'invite', id: inv._id, label: inv.email });
  res.json({ ok: true });
});

// ---- audit log ----
router.get('/audit', requirePermission('audit.read'), async (req, res) => {
  const { limit, skip, page } = pageParams(req.query, { defaultLimit: 50 });
  const filter = { company: req.ctx.company._id };
  if (req.query.action && /^[a-z_.]{1,40}$/.test(req.query.action)) filter.action = { $regex: `^${req.query.action}` };
  if (req.query.outcome && ['success', 'denied', 'failure'].includes(req.query.outcome)) filter.outcome = req.query.outcome;
  const [items, total] = await Promise.all([
    AuditEvent.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    AuditEvent.countDocuments(filter),
  ]);
  res.json({
    page, total, pages: Math.ceil(total / limit),
    items: items.map((e) => ({
      id: e._id, at: e.createdAt, action: e.action, outcome: e.outcome, actorEmail: e.actorEmail,
      targetType: e.targetType, targetLabel: e.targetLabel, meta: e.meta, ip: e.ip,
    })),
  });
});

export default router;
