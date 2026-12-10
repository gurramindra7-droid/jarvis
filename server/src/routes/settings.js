// Personal settings (profile, appearance, notification preferences, sessions), company settings
// (administrators only) and read-only integration status. Never returns secrets.
import { Router } from 'express';
import User from '../models/User.js';
import Session from '../models/Session.js';
import Company from '../models/Company.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { preferencesDTO } from './auth.js';
import { can } from '../security/permissions.js';
import { audit } from '../services/audit.js';
import { config } from '../config.js';
import { indexStatus, vectorBackend } from '../rag/vectorStore.js';
import { storageBackend } from '../services/storage.js';
import { FORMATS, SUPPORTED_EXTENSIONS } from '../services/fileTypes.js';
import { badRequest, isId, notFound } from '../utils/http.js';

const router = Router();
router.use(authenticate);

const bool = (v, field) => {
  if (typeof v !== 'boolean') throw badRequest(`${field} must be true or false`);
  return v;
};

// ---- profile ----
router.patch('/profile', async (req, res) => {
  const body = req.body || {};
  const unknown = Object.keys(body).filter((k) => k !== 'name');
  if (unknown.length) throw badRequest(`Only your display name can be changed here (${unknown.join(', ')} not allowed)`);
  const name = typeof body.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > 120) throw badRequest('Display name must be 1–120 characters');
  if (/[<>]/.test(name)) throw badRequest('Display name cannot contain < or >');
  const before = req.ctx.user.name;
  await User.updateOne({ _id: req.ctx.user._id }, { name });
  if (before !== name) await audit(req, 'profile.updated', { type: 'user', id: req.ctx.user._id, label: req.ctx.user.email }, { meta: { field: 'name' } });
  res.json({ ok: true, user: { id: req.ctx.user._id, name, email: req.ctx.user.email } });
});

// ---- preferences (appearance + notifications) ----
router.patch('/preferences', async (req, res) => {
  const b = req.body || {};
  const set = {};
  if (b.motion !== undefined) {
    if (!['system', 'reduce', 'full'].includes(b.motion)) throw badRequest('motion must be system, reduce or full');
    set['preferences.motion'] = b.motion;
  }
  if (b.density !== undefined) {
    if (!['comfortable', 'compact'].includes(b.density)) throw badRequest('density must be comfortable or compact');
    set['preferences.density'] = b.density;
  }
  if (b.notifications !== undefined) {
    if (!b.notifications || typeof b.notifications !== 'object') throw badRequest('notifications must be an object');
    for (const k of Object.keys(b.notifications)) {
      if (!['processing', 'invitations'].includes(k)) throw badRequest(`Unknown notification setting: ${k}`);
      set[`preferences.notifications.${k}`] = bool(b.notifications[k], k);
    }
  }
  if (!Object.keys(set).length) throw badRequest('Nothing to update');
  const user = await User.findByIdAndUpdate(req.ctx.user._id, { $set: set }, { returnDocument: 'after' });
  res.json({ preferences: preferencesDTO(user) });
});

// ---- sessions ----
function deviceLabel(ua = '') {
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : ua ? 'Browser' : 'Unknown client';
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

router.get('/sessions', async (req, res) => {
  const list = await Session.find({ user: req.ctx.user._id, revokedAt: null, expiresAt: { $gt: new Date() } }).sort({ lastSeenAt: -1 }).limit(50).lean();
  res.json({
    sessions: list.map((s) => ({
      id: s._id, device: deviceLabel(s.userAgent), ip: s.ip, createdAt: s.createdAt, lastSeenAt: s.lastSeenAt,
      current: s.sid === req.ctx.session.sid,
    })),
  });
});

router.delete('/sessions/:id', async (req, res) => {
  if (!isId(req.params.id)) throw notFound('Session not found');
  const s = await Session.findOneAndUpdate({ _id: req.params.id, user: req.ctx.user._id, revokedAt: null }, { revokedAt: new Date() });
  if (!s) throw notFound('Session not found');
  await audit(req, 'auth.session_revoked', { type: 'user', id: req.ctx.user._id, label: req.ctx.user.email });
  res.json({ ok: true, current: s.sid === req.ctx.session.sid });
});

// ---- company settings (administrators) ----
const companyDTO = (c) => ({
  id: c._id,
  name: c.name,
  slug: c.slug,
  settings: {
    defaultAccessPolicy: c.settings?.defaultAccessPolicy || 'restricted',
    managersCanInvite: c.settings?.managersCanInvite !== false,
    inviteDomains: c.settings?.inviteDomains || [],
    inviteTtlDays: c.settings?.inviteTtlDays || 7,
  },
});

router.get('/company', requirePermission('org.manage'), async (req, res) => {
  const c = await Company.findById(req.ctx.company._id).lean();
  res.json({ company: companyDTO(c) });
});

const DOMAIN_RE = /^(?=.{3,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

router.patch('/company', requirePermission('org.manage'), async (req, res) => {
  const b = req.body || {};
  const allowed = ['name', 'defaultAccessPolicy', 'managersCanInvite', 'inviteDomains', 'inviteTtlDays'];
  const unknown = Object.keys(b).filter((k) => !allowed.includes(k));
  if (unknown.length) throw badRequest(`Unknown company setting: ${unknown.join(', ')}`);
  const c = await Company.findById(req.ctx.company._id);
  const before = companyDTO(c.toObject());
  if (b.name !== undefined) {
    const name = typeof b.name === 'string' ? b.name.trim().replace(/\s+/g, ' ') : '';
    if (!name || name.length > 100) throw badRequest('Company name must be 1–100 characters');
    c.name = name; // the slug (used for uniqueness at sign-up) stays the same
  }
  if (b.defaultAccessPolicy !== undefined) {
    if (!['restricted', 'company'].includes(b.defaultAccessPolicy)) throw badRequest('Default access must be "restricted" or "company"');
    c.set('settings.defaultAccessPolicy', b.defaultAccessPolicy);
  }
  if (b.managersCanInvite !== undefined) c.set('settings.managersCanInvite', bool(b.managersCanInvite, 'managersCanInvite'));
  if (b.inviteDomains !== undefined) {
    if (!Array.isArray(b.inviteDomains) || b.inviteDomains.length > 20) throw badRequest('inviteDomains must be a list of at most 20 domains');
    const domains = [...new Set(b.inviteDomains.map((d) => String(d).trim().toLowerCase().replace(/^@/, '')).filter(Boolean))];
    const bad = domains.find((d) => !DOMAIN_RE.test(d));
    if (bad) throw badRequest(`"${bad.slice(0, 60)}" is not a valid domain`);
    c.set('settings.inviteDomains', domains);
  }
  if (b.inviteTtlDays !== undefined) {
    const n = Number(b.inviteTtlDays);
    if (!Number.isInteger(n) || n < 1 || n > 30) throw badRequest('Invitation lifetime must be 1–30 days');
    c.set('settings.inviteTtlDays', n);
  }
  await c.save();
  const after = companyDTO(c.toObject());
  await audit(req, 'company.settings_changed', { type: 'company', id: c._id, label: c.name }, { meta: { before: { name: before.name, ...before.settings }, after: { name: after.name, ...after.settings } } });
  res.json({ company: after });
});

// ---- integration status (read-only; names and on/off only, never keys, hosts or paths) ----
router.get('/system', async (req, res) => {
  const index = await indexStatus().catch(() => ({ status: 'unreachable' }));
  const vectorStore = index.status !== 'unreachable';
  const out = {
    llm: { provider: 'Groq', model: config.groq.model, configured: Boolean(config.groq.apiKey) },
    embeddings: { provider: 'Local (Transformers.js)', model: config.embeddingModel, precision: config.embeddingDtype },
    vectorStore: { provider: vectorBackend === 'atlas' ? 'MongoDB Atlas Vector Search' : 'ChromaDB', connected: vectorStore, index: index.status },
    storage: { backend: storageBackend(), durable: storageBackend() === 'gridfs' },
    email: { configured: false, note: 'Email delivery is not configured. Invitation codes are shown once to the person who issues them; notifications are in-app only.' },
    uploads: { maxFileMb: config.storage.maxFileMb, maxFilesPerUpload: config.storage.maxFilesPerUpload, formats: SUPPORTED_EXTENSIONS.map((e) => FORMATS[e].label) },
  };
  if (can(req.ctx.role, 'org.manage')) {
    out.retrieval = { topK: config.rag.topK, minSimilarity: config.rag.minSimilarity, chunkSize: config.rag.chunkSize, chunkOverlap: config.rag.chunkOverlap };
    out.session = { lifetimeHours: config.auth.sessionTtlHours };
  }
  res.json(out);
});

export default router;
