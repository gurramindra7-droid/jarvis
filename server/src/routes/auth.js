import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import Company from '../models/Company.js';
import User from '../models/User.js';
import Membership from '../models/Membership.js';
import Session from '../models/Session.js';
import { hashInviteCode, transition } from '../services/invites.js';
import { notify } from '../services/notifications.js';
import { authenticate, issueSession, clearSession, ctxPermissions, resolveSession } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { audit } from '../services/audit.js';
import Invite from '../models/Invite.js';
import { ROLE_LABELS } from '../security/permissions.js';
import { HttpError, badRequest, conflict, isId } from '../utils/http.js';

const router = Router();
const authLimiter = rateLimit({ max: 20, key: (req) => `${req.ip}|${String(req.body?.email || '').toLowerCase()}` });

const slugify = (s) => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export { hashInviteCode };

function validateCredentials({ name, email, password }, { requireName = true } = {}) {
  if (requireName && (!name || typeof name !== 'string' || !name.trim())) throw badRequest('Name is required');
  if (!email || typeof email !== 'string' || !EMAIL_RE.test(email)) throw badRequest('A valid email is required');
  if (!password || typeof password !== 'string' || password.length < 8) throw badRequest('Password must be at least 8 characters');
  if (password.length > 200) throw badRequest('Password is too long');
}

const maskEmail = (e) => {
  const [u, d] = String(e).split('@');
  return `${u.slice(0, 2)}${'*'.repeat(Math.max(1, u.length - 2))}@${d}`;
};

/**
 * Check an invite code for this email. Returns { invite } or { error } with a specific, helpful
 * reason. Whoever holds the code learns only its state and a masked target email.
 */
async function checkInvite(code, email) {
  if (!code || typeof code !== 'string' || !code.trim()) return { error: 'Enter the invite code you received.' };
  if (code.length > 64) return { error: 'This invite code does not exist. Check it for typos (codes look like ABCD-EFGH-JKLM).' };
  let invite = await Invite.findOne({ codeHash: hashInviteCode(code) });
  if (!invite) return { error: 'This invite code does not exist. Check it for typos (codes look like ABCD-EFGH-JKLM).' };
  if (invite.status === 'APPROVED' && invite.expiresAt <= new Date()) {
    invite = (await transition(invite._id, 'EXPIRED')) || (await Invite.findById(invite._id));
  }
  switch (invite.status) {
    case 'REVOKED': return { error: 'This invite was revoked by an administrator. Ask for a new one.' };
    case 'REJECTED': return { error: 'This invite was not approved by an administrator. Ask for a new one.' };
    case 'ACCEPTED': return { error: 'This invite has already been used. Each code works once. Ask for a new one.' };
    case 'EXPIRED': return { error: `This invite expired on ${invite.expiresAt.toDateString()}. Ask for a new one.` };
    case 'PENDING_ADMIN_APPROVAL': return { error: 'This invite is waiting for an administrator\'s approval.' };
    case 'APPROVED': break;
    default: return { error: 'This invite cannot be used. Ask for a new one.' };
  }
  if (email && invite.email !== email.toLowerCase().trim()) {
    return { error: `This invite was issued to ${maskEmail(invite.email)}. Sign in or register with that email address to use it.` };
  }
  return { invite };
}

/** Add the user to the invite's company (single use, race-safe) and make it their active company. */
async function joinWithInvite(req, res, user, invite, { sid } = {}) {
  if (await Membership.exists({ user: user._id, company: invite.company })) {
    throw conflict('You are already a member of that company. Use the company switcher in the sidebar.');
  }
  // APPROVED -> ACCEPTED, only if still approved, unexpired and for this exact code and email.
  const claimed = await transition(invite._id, 'ACCEPTED', { usedAt: new Date(), usedBy: user._id }, {
    company: invite.company, email: user.email, expiresAt: { $gt: new Date() },
  });
  if (!claimed) throw conflict('This invite was just used, revoked or expired. Ask for a new one.');
  try {
    await Membership.create({ user: user._id, company: invite.company, role: claimed.role, groups: claimed.groups, invitedBy: claimed.createdBy });
  } catch (e) {
    // Give the invite back so a failed join does not burn it.
    await Invite.updateOne({ _id: claimed._id, status: 'ACCEPTED', usedBy: user._id }, { $set: { status: 'APPROVED' }, $unset: { usedAt: 1, usedBy: 1 } });
    if (e.code === 11000) throw conflict('You are already a member of that company. Use the company switcher in the sidebar.');
    throw e;
  }
  await audit(req, 'member.joined', { type: 'user', id: user._id, label: user.email }, { company: invite.company, actor: user, meta: { role: claimed.role, invite: String(claimed._id) } });
  await audit(req, 'invite.accepted', { type: 'invite', id: claimed._id, label: claimed.email }, { company: invite.company, actor: user, meta: { role: claimed.role } });
  await notify([claimed.createdBy, claimed.approvedBy], invite.company, {
    type: 'invite.accepted',
    title: `${user.name} joined as ${ROLE_LABELS[claimed.role]}`,
    body: `${claimed.email} accepted the invitation.`,
    link: '/app/access?tab=members',
  });
  await User.updateOne({ _id: user._id }, { activeCompany: invite.company });
  await issueSession(res, user, invite.company, { req, sid });
}

export const preferencesDTO = (u) => ({
  motion: u.preferences?.motion || 'system',
  density: u.preferences?.density || 'comfortable',
  notifications: {
    processing: u.preferences?.notifications?.processing !== false,
    invitations: u.preferences?.notifications?.invitations !== false,
  },
});

async function sessionPayload(ctx) {
  const memberships = await Membership.find({ user: ctx.user._id, status: 'active' }).populate('company', 'name slug').lean();
  return {
    user: { id: ctx.user._id, name: ctx.user.name, email: ctx.user.email },
    preferences: preferencesDTO(ctx.user),
    company: { id: ctx.company._id, name: ctx.company.name, slug: ctx.company.slug },
    role: ctx.role,
    roleLabel: ROLE_LABELS[ctx.role],
    groups: ctx.groups.map((g) => ({ id: g._id, name: g.name })),
    permissions: ctxPermissions(ctx),
    memberships: memberships
      .filter((m) => m.company)
      .map((m) => ({ companyId: m.company._id, name: m.company.name, role: m.role })),
  };
}

// Register: either create a new company (you become its administrator) or join one with an invite code.
// Any role/company fields in the body are ignored; roles come only from the server.
router.post('/register', authLimiter, async (req, res) => {
  const { name, email, password, companyName, inviteCode } = req.body || {};
  validateCredentials({ name, email, password }, { requireName: !inviteCode });
  const normEmail = email.toLowerCase().trim();
  const existing = await User.findOne({ email: normEmail }).select('+password');

  // Join an existing company with an invite.
  if (inviteCode) {
    const { invite, error } = await checkInvite(inviteCode, normEmail);
    if (!invite) throw badRequest(error);
    if (!(await Company.exists({ _id: invite.company }))) throw badRequest('The company for this invite no longer exists.');
    if (existing) {
      // Existing account: the password must match, then the invite adds this company to it.
      if (!(await existing.comparePassword(password))) {
        throw new HttpError(401, 'An account with this email already exists and the password is incorrect. Use your existing password.');
      }
      await joinWithInvite(req, res, existing, invite);
      return res.json({ ok: true, joined: true });
    }
    if (!name || !String(name).trim()) throw badRequest('Name is required');
    const user = await User.create({ name: name.trim(), email: normEmail, password, activeCompany: invite.company });
    await joinWithInvite(req, res, user, invite);
    return res.status(201).json({ ok: true });
  }

  // Create a new company workspace; the creator becomes its administrator.
  if (existing) throw conflict('An account with this email already exists. Sign in instead; to join another company use an invite code.');
  if (!companyName || typeof companyName !== 'string' || !companyName.trim()) throw badRequest('Company name is required');
  const slug = slugify(companyName);
  if (!slug) throw badRequest('Invalid company name');
  if (await Company.exists({ slug })) {
    throw conflict('This company already exists on RAG 2.O. Ask its administrator for an invite code.');
  }
  const company = await Company.create({ name: companyName.trim().slice(0, 100), slug });
  const user = await User.create({ name: name.trim(), email: normEmail, password, activeCompany: company._id });
  await Membership.create({ user: user._id, company: company._id, role: 'admin' });
  await audit(req, 'company.created', { type: 'user', id: user._id, label: normEmail }, { company: company._id, actor: user, meta: { role: 'admin' } });
  await issueSession(res, user, company._id, { req });
  res.status(201).json({ ok: true });
});

router.post('/login', authLimiter, async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
    throw badRequest('Email and password are required');
  }
  const user = await User.findOne({ email: email.toLowerCase().trim() }).select('+password');
  const ok = user && (await user.comparePassword(password));
  if (!ok) {
    await audit(req, 'auth.login_failed', { type: 'user', label: email.toLowerCase().slice(0, 254) }, { outcome: 'failure', company: user?.activeCompany });
    throw new HttpError(401, 'Invalid email or password');
  }
  const membership =
    (user.activeCompany && (await Membership.findOne({ user: user._id, company: user.activeCompany, status: 'active' }))) ||
    (await Membership.findOne({ user: user._id, status: 'active' }).sort({ createdAt: 1 }));
  if (!membership) throw new HttpError(403, 'Your account has no active company membership. Contact your administrator.');
  await audit(req, 'auth.login', { type: 'user', id: user._id, label: user.email }, { company: membership.company, actor: user });
  await issueSession(res, user, membership.company, { req });
  res.json({ ok: true });
});

// Sign out of this browser: the server-side session row is revoked, so the cookie is useless even if copied.
router.post('/logout', async (req, res) => {
  const token = req.cookies?.[config.auth.cookieName];
  if (token) {
    try {
      const p = jwt.verify(token, config.auth.jwtSecret, { algorithms: ['HS256'] });
      if (p.sid) await Session.updateOne({ sid: p.sid, user: p.sub }, { revokedAt: new Date() });
    } catch {
      /* expired or invalid: nothing to revoke */
    }
  }
  clearSession(res);
  res.json({ ok: true });
});

// Sign out everywhere: bump the token version (invalidates every issued cookie) and revoke all sessions.
router.post('/logout-all', authenticate, async (req, res) => {
  await User.updateOne({ _id: req.ctx.user._id }, { $inc: { tokenVersion: 1 } });
  await Session.updateMany({ user: req.ctx.user._id, revokedAt: null }, { revokedAt: new Date() });
  await audit(req, 'auth.logout_all', { type: 'user', id: req.ctx.user._id, label: req.ctx.user.email });
  clearSession(res);
  res.json({ ok: true });
});

// Non-throwing session probe for the app's first load (avoids a 401 for signed-out visitors).
router.get('/session', async (req, res) => {
  const r = await resolveSession(req, res);
  if (!r.ctx) return res.json({ authenticated: false, code: r.code, message: r.code ? r.error : undefined });
  res.json({ authenticated: true, ...(await sessionPayload(r.ctx)) });
});

router.get('/me', authenticate, async (req, res) => {
  res.json(await sessionPayload(req.ctx));
});

router.post('/switch-company', authenticate, async (req, res) => {
  const { companyId } = req.body || {};
  if (!isId(companyId)) throw badRequest('Invalid company');
  const m = await Membership.findOne({ user: req.ctx.user._id, company: companyId, status: 'active' });
  if (!m) throw new HttpError(403, 'You are not a member of that company');
  await User.updateOne({ _id: req.ctx.user._id }, { activeCompany: companyId });
  await issueSession(res, req.ctx.user, companyId, { req, sid: req.ctx.session.sid });
  res.json({ ok: true });
});

// Existing users join another company with an invite issued to their email.
router.post('/accept-invite', authenticate, async (req, res) => {
  const { invite, error } = await checkInvite(req.body?.code, req.ctx.user.email);
  if (!invite) throw badRequest(error.replace('Sign in or register with that email address', `You are signed in as ${req.ctx.user.email}. Sign in with the invited account`));
  await joinWithInvite(req, res, req.ctx.user, invite, { sid: req.ctx.session.sid });
  res.json({ ok: true });
});

export default router;
