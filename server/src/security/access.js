// Document-level authorization. Every document query in the app goes through these helpers,
// so tenant isolation and per-document permissions are enforced in one place.
import Document from '../models/Document.js';
import { can } from './permissions.js';
import { isId, notFound } from '../utils/http.js';
import { audit } from '../services/audit.js';

const sameId = (a, b) => a && b && String(a) === String(b);

/** Mongo filter matching every document the user in ctx may read. Always company-scoped. */
export function readableDocsFilter(ctx) {
  const base = { company: ctx.company._id };
  if (!can(ctx.role, 'docs.read')) return { ...base, _id: { $in: [] } };
  if (can(ctx.role, 'docs.manage.any')) return base; // company administrators
  return {
    ...base,
    $or: [
      { accessPolicy: 'company' },
      { uploadedBy: ctx.user._id },
      { allowedUsers: ctx.user._id },
      ...(ctx.groupIds.length ? [{ allowedGroups: { $in: ctx.groupIds } }] : []),
    ],
  };
}

export function canReadDoc(ctx, doc) {
  if (!doc || !sameId(doc.company, ctx.company._id) || !can(ctx.role, 'docs.read')) return false;
  if (can(ctx.role, 'docs.manage.any')) return true;
  if (doc.accessPolicy === 'company') return true;
  if (sameId(doc.uploadedBy?._id || doc.uploadedBy, ctx.user._id)) return true;
  if ((doc.allowedUsers || []).some((u) => sameId(u?._id || u, ctx.user._id))) return true;
  const groups = new Set(ctx.groupIds.map(String));
  return (doc.allowedGroups || []).some((g) => groups.has(String(g?._id || g)));
}

export function canManageDoc(ctx, doc) {
  if (!canReadDoc(ctx, doc)) return false;
  if (can(ctx.role, 'docs.manage.any')) return true;
  return can(ctx.role, 'docs.manage.own') && sameId(doc.uploadedBy?._id || doc.uploadedBy, ctx.user._id);
}

/**
 * Load a document the user may read, or throw 404. Unknown ids, other companies' documents and
 * documents the user may not read all produce the same 404, so nothing about them leaks.
 */
export async function loadReadableDoc(req, id, { select, manage = false } = {}) {
  const ctx = req.ctx;
  if (!isId(id)) throw notFound('Document not found');
  let q = Document.findById(id);
  if (select) q = q.select(select);
  const doc = await q;
  const allowed = manage ? canManageDoc(ctx, doc) : canReadDoc(ctx, doc);
  if (!allowed) {
    if (doc) {
      await audit(req, manage ? 'doc.manage_denied' : 'doc.access_denied', { type: 'document', id }, { outcome: 'denied' });
    }
    throw notFound('Document not found');
  }
  return doc;
}

/**
 * The trusted retrieval scope for RAG: indexed documents this user may read right now.
 * Computed from the database on every question, never from client input.
 */
export async function retrievalScope(ctx) {
  // Documents being re-indexed (new version uploaded) stay searchable at their last indexed version
  // until the new version replaces it. Access fields are always the current ones.
  const docs = await Document.find(
    { ...readableDocsFilter(ctx), status: { $in: ['indexed', 'queued', 'processing'] }, indexedVersion: { $gte: 1 } },
    '_id title path ext indexedVersion accessPolicy'
  ).lean();
  return new Map(docs.map((d) => [String(d._id), d]));
}
