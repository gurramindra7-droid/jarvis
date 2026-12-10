// Knowledge library API. Every route is company-scoped and checks document-level permissions.
import { Router } from 'express';
import multer from 'multer';
import path from 'node:path';
import Document, { DOC_STATUSES } from '../models/Document.js';
import Group from '../models/Group.js';
import Company from '../models/Company.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { readableDocsFilter, loadReadableDoc, canManageDoc } from '../security/access.js';
import { can } from '../security/permissions.js';
import { FORMATS, SUPPORTED_EXTENSIONS } from '../services/fileTypes.js';
import { storeUpload, resolveAccess } from '../services/documents.js';
import { deleteFile, fileSize, openReadStream } from '../services/storage.js';
import { enqueue } from '../services/ingestQueue.js';
import { removeDocumentVectors } from '../rag/pipeline.js';
import { getChunks } from '../rag/vectorStore.js';
import { locationLabel } from '../rag/chunker.js';
import { audit } from '../services/audit.js';
import { config } from '../config.js';
import { badRequest, escapeRegex, forbidden, idList, isId, pageParams } from '../utils/http.js';

const router = Router();
router.use(authenticate, requirePermission('docs.read'));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.storage.maxFileMb * 1024 * 1024, files: config.storage.maxFilesPerUpload, fields: 20, fieldSize: 200000 },
});

/** Public shape of a document. Never includes storage keys or filesystem paths. */
function toDTO(doc, ctx, { detail = false } = {}) {
  const d = doc.toObject ? doc.toObject() : doc;
  const out = {
    id: d._id,
    title: d.title || path.posix.basename(d.path),
    path: d.path,
    ext: d.ext || path.posix.extname(d.path).slice(1),
    format: FORMATS[d.ext]?.label || (d.ext || '').toUpperCase(),
    size: d.size,
    status: d.status,
    error: d.status === 'failed' ? d.error : undefined,
    errorCode: d.status === 'failed' ? d.errorCode : undefined,
    version: d.version,
    chunkCount: d.chunkCount,
    progress: d.status === 'processing' ? d.progress || 0 : undefined,
    stage: d.status === 'processing' ? d.stage || undefined : undefined,
    chunkTotal: d.status === 'processing' ? d.chunkTotal : undefined,
    accessPolicy: d.accessPolicy,
    groups: (d.allowedGroups || []).map((g) => (g?.name ? { id: g._id, name: g.name } : { id: g })),
    uploadedBy: d.uploadedBy?.name ? { id: d.uploadedBy._id, name: d.uploadedBy.name } : undefined,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    indexedAt: d.indexedAt,
    canManage: canManageDoc(ctx, d),
    canDownload: can(ctx.role, 'docs.download') && Boolean(d.sha256), // legacy v1 docs have no stored original
  };
  if (detail) {
    out.stats = d.stats;
    if (out.canManage) {
      out.allowedUsers = (d.allowedUsers || []).map((u) => (u?.name ? { id: u._id, name: u.name, email: u.email } : { id: u }));
    }
  }
  return out;
}

router.get('/meta', async (req, res) => {
  const company = await Company.findById(req.ctx.company._id, 'settings').lean();
  const groups = await Group.find({ company: req.ctx.company._id }).sort({ name: 1 }).lean();
  res.json({
    formats: SUPPORTED_EXTENSIONS.map((ext) => ({ ext, label: FORMATS[ext].label })),
    maxFileMb: config.storage.maxFileMb,
    maxFilesPerUpload: config.storage.maxFilesPerUpload,
    statuses: DOC_STATUSES,
    groups: groups.map((g) => ({ id: g._id, name: g.name })),
    canUpload: can(req.ctx.role, 'docs.upload'),
    defaultAccessPolicy: company?.settings?.defaultAccessPolicy || 'restricted',
  });
});

// List with server-side search, filters, sorting and pagination, scoped to readable documents.
router.get('/', async (req, res) => {
  const { limit, skip, page } = pageParams(req.query, { defaultLimit: 20 });
  const and = [readableDocsFilter(req.ctx)];
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  if (q) and.push({ path: { $regex: escapeRegex(q), $options: 'i' } });
  if (req.query.type && SUPPORTED_EXTENSIONS.includes(req.query.type)) and.push({ ext: req.query.type });
  if (req.query.status && DOC_STATUSES.includes(req.query.status)) and.push({ status: req.query.status });
  if (req.query.access && ['company', 'restricted'].includes(req.query.access)) and.push({ accessPolicy: req.query.access });
  if (req.query.group && isId(req.query.group)) and.push({ allowedGroups: req.query.group });
  if (req.query.mine === '1') and.push({ uploadedBy: req.ctx.user._id });
  const sortField = { updated: 'updatedAt', created: 'createdAt', name: 'path', size: 'size', status: 'status' }[req.query.sort] || 'updatedAt';
  const order = req.query.order === 'asc' ? 1 : -1;
  const filter = { $and: and };

  const [items, total] = await Promise.all([
    Document.find(filter).sort({ [sortField]: order, _id: 1 }).skip(skip).limit(limit)
      .populate('uploadedBy', 'name').populate('allowedGroups', 'name').lean(),
    Document.countDocuments(filter),
  ]);
  res.json({ page, limit, total, pages: Math.ceil(total / limit), items: items.map((d) => toDTO(d, req.ctx)) });
});

// Poll processing status for a set of documents (only readable ones are returned).
router.get('/status', async (req, res) => {
  const ids = idList(req.query.ids, 'ids').slice(0, 100);
  const docs = await Document.find({ $and: [readableDocsFilter(req.ctx), { _id: { $in: ids } }] }, 'status error errorCode chunkCount version progress stage chunkTotal').lean();
  res.json({ items: docs.map((d) => ({ id: d._id, status: d.status, error: d.status === 'failed' ? d.error : undefined, errorCode: d.status === 'failed' ? d.errorCode : undefined, chunkCount: d.chunkCount, version: d.version, progress: d.status === 'processing' ? d.progress || 0 : undefined, stage: d.status === 'processing' ? d.stage || undefined : undefined, chunkTotal: d.status === 'processing' ? d.chunkTotal : undefined })) });
});

// Upload one or many files. Body fields: paths[] (relative paths), accessPolicy, allowedGroups, allowedUsers.
router.post('/upload', requirePermission('docs.upload'), upload.array('files'), async (req, res) => {
  const files = req.files || [];
  if (!files.length) throw badRequest('No files uploaded');
  const company = await Company.findById(req.ctx.company._id, 'settings').lean();
  const access = await resolveAccess(req.ctx.company._id, {
    // No explicit choice -> the company's default (administrator setting, "restricted" unless changed).
    accessPolicy: req.body.accessPolicy || company?.settings?.defaultAccessPolicy || 'restricted',
    allowedGroups: req.body.allowedGroups,
    allowedUsers: req.body.allowedUsers,
  });
  const paths = [].concat(req.body.paths || []);
  const results = [];
  for (const [i, file] of files.entries()) {
    // multer decodes names as latin1; restore UTF-8
    const originalName = Buffer.from(file.originalname, 'latin1').toString('utf8');
    const r = await storeUpload(req.ctx, { buffer: file.buffer, relativePath: paths[i] || originalName, originalName }, access);
    results.push(r);
    if (r.docId && r.status !== 'unchanged') {
      await audit(req, r.replaced ? 'doc.version_uploaded' : 'doc.uploaded', { type: 'document', id: r.docId, label: r.path }, { meta: { size: file.size, version: r.version, access: access.accessPolicy } });
    } else if (r.status === 'rejected') {
      await audit(req, 'doc.upload_rejected', { type: 'document', label: r.path }, { outcome: 'failure', meta: { reason: r.error } });
    }
  }
  res.status(202).json({ results });
});

router.get('/:id', async (req, res) => {
  await loadReadableDoc(req, req.params.id);
  const doc = await Document.findById(req.params.id).populate('uploadedBy', 'name').populate('allowedGroups', 'name').populate('allowedUsers', 'name email').lean();
  res.json({ document: toDTO(doc, req.ctx, { detail: true }) });
});

router.get('/:id/download', requirePermission('docs.download'), async (req, res) => {
  const doc = await loadReadableDoc(req, req.params.id, { select: '+storageKey' });
  if (!doc.storageKey) throw badRequest('The original file is not stored for this document (uploaded before RAG 2.O). Upload it again to enable downloads.');
  let size;
  try {
    size = await fileSize(doc.storageKey);
  } catch {
    throw badRequest('The original file is no longer in storage (it was kept on a server disk that has since been reset). Upload it again to enable downloads.');
  }
  await audit(req, 'doc.downloaded', { type: 'document', id: doc._id, label: doc.path });
  const name = path.posix.basename(doc.path);
  res.set({
    'Content-Type': FORMATS[doc.ext]?.mime || 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
    'Content-Length': String(size),
  });
  const stream = await openReadStream(doc.storageKey);
  stream.on('error', (e) => { console.error(`[download] ${doc._id}:`, e.message); res.destroy(e); });
  stream.pipe(res);
});

// Extracted text of the indexed version, for previews and citation viewing.
router.get('/:id/preview', async (req, res) => {
  const doc = await loadReadableDoc(req, req.params.id);
  if (!doc.indexedVersion) return res.json({ document: { id: doc._id, title: doc.title || doc.path }, chunks: [], total: 0 });
  const company = await Company.findById(req.ctx.company._id);
  const limit = Math.min(parseInt(req.query.limit, 10) || 20, 50);
  let chunks = await getChunks(company.collectionName, { where: { docId: String(doc._id) }, limit: 5000 });
  chunks = chunks
    .filter((c) => (c.metadata.version ?? 1) === doc.indexedVersion)
    .sort((a, b) => a.metadata.chunkIndex - b.metadata.chunkIndex);
  const focus = req.query.chunk !== undefined ? parseInt(req.query.chunk, 10) : null;
  let start = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  if (Number.isInteger(focus)) start = Math.max(chunks.findIndex((c) => c.metadata.chunkIndex === focus) - 2, 0);
  const slice = chunks.slice(start, start + limit);
  res.json({
    document: { id: doc._id, title: doc.title || doc.path, ext: doc.ext },
    total: chunks.length,
    offset: start,
    focus,
    chunks: slice.map((c) => ({ chunkIndex: c.metadata.chunkIndex, location: locationLabel(c.metadata), text: c.text })),
  });
});

router.patch('/:id/access', async (req, res) => {
  const doc = await loadReadableDoc(req, req.params.id, { manage: true });
  const before = { accessPolicy: doc.accessPolicy, allowedGroups: doc.allowedGroups.map(String), allowedUsers: doc.allowedUsers.map(String) };
  const access = await resolveAccess(req.ctx.company._id, req.body || {}, before);
  doc.set(access);
  await doc.save();
  await audit(req, 'doc.access_changed', { type: 'document', id: doc._id, label: doc.path }, {
    meta: { before, after: { accessPolicy: access.accessPolicy, allowedGroups: access.allowedGroups, allowedUsers: access.allowedUsers } },
  });
  res.json({ ok: true });
});

router.post('/:id/reprocess', async (req, res) => {
  const doc = await loadReadableDoc(req, req.params.id, { manage: true, select: '+storageKey' });
  if (!doc.storageKey) throw badRequest('The original file is not stored. Upload it again.');
  if (doc.status === 'processing' || doc.status === 'queued') return res.json({ ok: true, status: doc.status });
  await Document.updateOne({ _id: doc._id }, { status: 'queued', ingestAttempts: 0, $unset: { error: 1, errorCode: 1 } });
  enqueue(doc._id);
  await audit(req, 'doc.reprocessed', { type: 'document', id: doc._id, label: doc.path });
  res.json({ ok: true, status: 'queued' });
});

router.delete('/:id', async (req, res) => {
  const doc = await loadReadableDoc(req, req.params.id, { manage: true, select: '+storageKey' });
  if (!can(req.ctx.role, 'docs.upload')) throw forbidden();
  // Remove from search first, so the content is unreachable even if a later step fails.
  await Document.updateOne({ _id: doc._id }, { status: 'failed', indexedVersion: null, error: 'Deleting' });
  await removeDocumentVectors(req.ctx.company._id, doc._id);
  await deleteFile(doc.storageKey);
  await Document.deleteOne({ _id: doc._id });
  await audit(req, 'doc.deleted', { type: 'document', id: doc._id, label: doc.path });
  res.json({ ok: true });
});

export default router;
