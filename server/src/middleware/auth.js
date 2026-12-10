// Session authentication (JWT in an HTTP-only cookie) + company membership resolution.
// Every request re-reads the user and membership from MongoDB, so role changes, suspensions and
// group changes take effect immediately; the token only proves identity.
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import User from '../models/User.js';
import Membership from '../models/Membership.js';
import Session from '../models/Session.js';
import { can, permissionsFor } from '../security/permissions.js';
import { HttpError } from '../utils/http.js';
import { audit } from '../services/audit.js';
import { clientIp } from '../utils/http.js';

const cookieOpts = () => ({
  httpOnly: true,
  secure: config.auth.cookieSecure,
  sameSite: 'lax',
  path: '/api',
  maxAge: config.auth.sessionTtlHours * 3600 * 1000,
});

/**
 * Issue the session cookie. A new sign-in creates a server-side Session row (random sid); switching
 * company re-signs the cookie for the same sid. Returns the sid.
 */
export async function issueSession(res, user, companyId, { req, sid } = {}) {
  const ttlMs = config.auth.sessionTtlHours * 3600 * 1000;
  if (!sid) {
    sid = crypto.randomBytes(24).toString('base64url');
    await Session.create({
      user: user._id,
      sid,
      userAgent: String(req?.get?.('user-agent') || '').slice(0, 300),
      ip: req ? clientIp(req) : undefined,
      expiresAt: new Date(Date.now() + ttlMs),
    });
  }
  const token = jwt.sign(
    { sub: String(user._id), tv: user.tokenVersion || 0, sid, cid: companyId ? String(companyId) : undefined },
    config.auth.jwtSecret,
    { expiresIn: `${config.auth.sessionTtlHours}h`, algorithm: 'HS256' }
  );
  res.cookie(config.auth.cookieName, token, cookieOpts());
  return sid;
}

export function clearSession(res) {
  const { maxAge, ...opts } = cookieOpts();
  res.clearCookie(config.auth.cookieName, opts);
}

/**
 * CSRF guard: state-changing requests must carry a custom header. Browsers cannot add custom
 * headers to cross-site form posts, and cross-origin fetches with it are blocked by CORS.
 */
export function requireCsrfHeader(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('x-rag-csrf') !== '1') return res.status(403).json({ error: 'Missing CSRF header' });
  next();
}

/**
 * Resolve identity + active company membership from the session cookie.
 * Returns { ctx } or { status, error, code }.
 */
export async function resolveSession(req, res) {
  const token = req.cookies?.[config.auth.cookieName];
  if (!token) return { status: 401, error: 'Not signed in' };
  let payload;
  try {
    payload = jwt.verify(token, config.auth.jwtSecret, { algorithms: ['HS256'] });
  } catch {
    clearSession(res);
    return { status: 401, error: 'Your session has expired. Please sign in again.' };
  }
  const user = await User.findById(payload.sub);
  if (!user || (user.tokenVersion || 0) !== payload.tv) {
    clearSession(res);
    return { status: 401, error: 'Your session has expired. Please sign in again.' };
  }
  // The session row must still exist and not be revoked (sign out / sign out of other sessions).
  const session = payload.sid ? await Session.findOne({ sid: payload.sid, user: user._id, revokedAt: null, expiresAt: { $gt: new Date() } }) : null;
  if (!session) {
    clearSession(res);
    return { status: 401, error: 'You were signed out. Please sign in again.' };
  }
  if (Date.now() - session.lastSeenAt.getTime() > 5 * 60 * 1000) {
    Session.updateOne({ _id: session._id }, { lastSeenAt: new Date() }).catch(() => {});
  }
  // Active company: the one in the session if the membership is still active, else the first active one.
  let membership = payload.cid
    ? await Membership.findOne({ user: user._id, company: payload.cid, status: 'active' }).populate('company groups')
    : null;
  if (!membership) {
    membership = await Membership.findOne({ user: user._id, status: 'active' }).sort({ createdAt: 1 }).populate('company groups');
  }
  if (!membership || !membership.company) {
    return { status: 403, error: 'Your account has no active company membership.', code: 'NO_MEMBERSHIP' };
  }
  return {
    ctx: {
      user,
      session,
      membership,
      company: membership.company,
      role: membership.role,
      groupIds: membership.groups.map((g) => g._id),
      groups: membership.groups,
    },
  };
}

/** Middleware: req.ctx or 401/403. */
export async function authenticate(req, res, next) {
  const r = await resolveSession(req, res);
  if (!r.ctx) return res.status(r.status).json({ error: r.error, code: r.code });
  req.ctx = r.ctx;
  next();
}

export function requirePermission(perm) {
  return async (req, res, next) => {
    if (can(req.ctx?.role, perm)) return next();
    await audit(req, 'authz.denied', { type: 'permission', id: perm, label: `${req.method} ${req.baseUrl}${req.path}` }, { outcome: 'denied' });
    next(new HttpError(403, 'You do not have permission to do that'));
  };
}

export const ctxPermissions = (ctx) => permissionsFor(ctx.role);
