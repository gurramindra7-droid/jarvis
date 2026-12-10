import mongoose from 'mongoose';

/** Error with an HTTP status whose message is safe to show to the client. */
export class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.expose = true;
    this.extra = extra;
  }
}

export const badRequest = (msg = 'Invalid request') => new HttpError(400, msg);
export const forbidden = (msg = 'You do not have permission to do that') => new HttpError(403, msg);
export const notFound = (msg = 'Not found') => new HttpError(404, msg);
export const conflict = (msg) => new HttpError(409, msg);

export const isId = (v) => typeof v === 'string' && mongoose.isValidObjectId(v) && /^[a-f0-9]{24}$/i.test(v);

/** Validate a list of ids coming from the client. Returns unique ids or throws 400. */
export function idList(value, field = 'ids') {
  if (value === undefined || value === null || value === '') return [];
  let arr = value;
  if (typeof arr === 'string') {
    try {
      arr = arr.trim().startsWith('[') ? JSON.parse(arr) : arr.split(',');
    } catch {
      throw badRequest(`${field} is malformed`);
    }
  }
  if (!Array.isArray(arr)) throw badRequest(`${field} must be a list`);
  const out = [...new Set(arr.map((x) => String(x).trim()).filter(Boolean))];
  if (out.length > 500) throw badRequest(`Too many ${field}`);
  if (!out.every(isId)) throw badRequest(`${field} contains an invalid id`);
  return out;
}

export const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function pageParams(query, { defaultLimit = 25, maxLimit = 100 } = {}) {
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || defaultLimit, 1), maxLimit);
  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  return { limit, page, skip: (page - 1) * limit };
}

export const clientIp = (req) => req.ip || req.socket?.remoteAddress || '';
