// Shared document operations used by the API and the CLI ingest script.
import crypto from 'node:crypto';
import path from 'node:path';
import Document from '../models/Document.js';
import Group from '../models/Group.js';
import Membership from '../models/Membership.js';
import { FORMATS, extOf, safeRelativePath, validateContent } from './fileTypes.js';
import { saveFile, deleteFile } from './storage.js';
import { enqueue } from './ingestQueue.js';
import { canManageDoc } from '../security/access.js';
import { ACCESS_POLICIES } from '../models/Document.js';
import { badRequest, idList } from '../utils/http.js';

/** Validate an access-control request against the company. Returns sanitized values. */
export async function resolveAccess(companyId, { accessPolicy, allowedGroups, allowedUsers } = {}, defaults = {}) {
  const policy = accessPolicy ?? defaults.accessPolicy ?? 'restricted';
  if (!ACCESS_POLICIES.includes(policy)) throw badRequest('Access must be "company" or "restricted"');
  const gIds = idList(allowedGroups ?? defaults.allowedGroups ?? [], 'allowedGroups');
  const uIds = idList(allowedUsers ?? defaults.allowedUsers ?? [], 'allowedUsers');
  if (gIds.length && (await Group.countDocuments({ _id: { $in: gIds }, company: companyId })) !== gIds.length) {
    throw badRequest('One or more groups do not exist in this company');
  }
  if (uIds.length && (await Membership.countDocuments({ user: { $in: uIds }, company: companyId, status: 'active' })) !== uIds.length) {
    throw badRequest('One or more users are not active members of this company');
  }
  return { accessPolicy: policy, allowedGroups: policy === 'restricted' ? gIds : [], allowedUsers: policy === 'restricted' ? uIds : [] };
}

async function freePath(companyId, wanted) {
  const ext = path.posix.extname(wanted);
  const base = wanted.slice(0, wanted.length - ext.length);
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base} (${i})${ext}`;
    if (!(await Document.exists({ company: companyId, path: candidate }))) return candidate;
  }
  return `${base} (${crypto.randomBytes(3).toString('hex')})${ext}`;
}

/**
 * Store one uploaded file and queue it for indexing. Handles new documents, new versions of
 * documents the user may manage, and unchanged re-uploads.
 * Returns { path, status, docId?, version?, error? }.
 */
export async function storeUpload(ctx, { buffer, relativePath, originalName }, access) {
  const relPath = safeRelativePath(relativePath, originalName);
  if (!relPath) return { path: String(originalName || 'file'), status: 'rejected', error: 'Invalid file name' };
  const ext = extOf(relPath);
  if (!FORMATS[ext]) {
    return { path: relPath, status: 'rejected', error: `Unsupported file type${ext ? ` ".${ext}"` : ''}` };
  }
  try {
    await validateContent(buffer, ext);
  } catch (e) {
    return { path: relPath, status: 'rejected', error: e.message };
  }
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const companyId = ctx.company._id;
  let targetPath = relPath;

  const existing = await Document.findOne({ company: companyId, path: relPath }).select('+storageKey');
  if (existing && canManageDoc(ctx, existing)) {
    if (existing.sha256 === sha256 && existing.status === 'indexed') {
      return { path: relPath, status: 'unchanged', docId: existing._id, version: existing.version };
    }
    const oldKey = existing.storageKey;
    existing.storageKey = await saveFile(companyId, buffer, ext);
    existing.set({
      version: existing.version + 1, sha256, size: buffer.length, mimeType: FORMATS[ext].mime,
      status: 'queued', error: undefined, errorCode: undefined, ingestAttempts: 0, uploadedBy: existing.uploadedBy || ctx.user._id,
    });
    await existing.save();
    await deleteFile(oldKey);
    enqueue(existing._id);
    return { path: relPath, status: 'queued', docId: existing._id, version: existing.version, replaced: true };
  }
  if (existing) targetPath = await freePath(companyId, relPath); // can't manage it: never touch or reveal it

  const storageKey = await saveFile(companyId, buffer, ext);
  try {
    const doc = await Document.create({
      company: companyId,
      uploadedBy: ctx.user._id,
      title: path.posix.basename(targetPath),
      path: targetPath,
      originalName: path.posix.basename(relPath),
      ext,
      mimeType: FORMATS[ext].mime,
      size: buffer.length,
      sha256,
      storageKey,
      status: 'queued',
      ...access,
    });
    enqueue(doc._id);
    return { path: targetPath, status: 'queued', docId: doc._id, version: 1 };
  } catch (e) {
    await deleteFile(storageKey);
    if (e.code === 11000) return { path: relPath, status: 'failed', error: 'A file with this name was uploaded at the same moment. Try again.' };
    throw e;
  }
}
