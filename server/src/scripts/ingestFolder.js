// Bulk-ingest a folder from the server's file system (e.g. a mounted company share).
// Usage: npm run ingest -- <folder> <company-slug> <admin-email> [--access company|restricted] [--group "HR"]
// Files are stored, validated and indexed exactly like browser uploads, attributed to <admin-email>.
import fs from 'node:fs/promises';
import path from 'node:path';
import mongoose from 'mongoose';
import { config, assertSafeConfig } from '../config.js';
import Company from '../models/Company.js';
import User from '../models/User.js';
import Membership from '../models/Membership.js';
import Group from '../models/Group.js';
import { isSupported } from '../rag/loader.js';
import { storeUpload, resolveAccess } from '../services/documents.js';
import { whenIdle } from '../services/ingestQueue.js';
import Document from '../models/Document.js';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const access = flag('access') || 'restricted';
const groupName = flag('group');
const [root, slug, email] = args;
if (!root || !slug || !email) {
  console.error('Usage: npm run ingest -- <folder> <company-slug> <admin-email> [--access company|restricted] [--group "Group name"]');
  process.exit(1);
}

async function* walk(dir) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile()) yield full;
  }
}

assertSafeConfig();
await mongoose.connect(config.mongoUri);
const company = await Company.findOne({ slug });
const user = await User.findOne({ email: email.toLowerCase() });
const membership = company && user && (await Membership.findOne({ company: company._id, user: user._id, status: 'active' }).populate('groups'));
if (!membership || !['admin', 'manager'].includes(membership.role)) {
  console.error('Company not found, or that user is not an active administrator/document manager of it.');
  process.exit(1);
}
const ctx = { user, company, membership, role: membership.role, groupIds: membership.groups.map((g) => g._id), groups: membership.groups };
let groups = [];
if (groupName) {
  const g = await Group.findOne({ company: company._id, name: groupName });
  if (!g) {
    console.error(`Group "${groupName}" not found in ${slug}.`);
    process.exit(1);
  }
  groups = [String(g._id)];
}
const acl = await resolveAccess(company._id, { accessPolicy: access, allowedGroups: groups });

const base = path.resolve(root);
const ids = [];
let skipped = 0;
for await (const full of walk(base)) {
  const rel = path.relative(base, full).split(path.sep).join('/');
  if (!isSupported(rel)) { skipped++; continue; }
  const stat = await fs.stat(full);
  if (stat.size > config.storage.maxFileMb * 1024 * 1024) { console.log(`✗ ${rel}: larger than ${config.storage.maxFileMb} MB`); continue; }
  const r = await storeUpload(ctx, { buffer: await fs.readFile(full), relativePath: rel, originalName: path.basename(full) }, acl);
  console.log(`${r.docId ? '•' : '✗'} ${r.path}: ${r.status}${r.error ? ` (${r.error})` : ''}`);
  if (r.docId && r.status === 'queued') ids.push(r.docId);
}
console.log(`\nIndexing ${ids.length} file(s)…`);
await whenIdle();
const docs = await Document.find({ _id: { $in: ids } }, 'path status error chunkCount').lean();
for (const d of docs) console.log(`${d.status === 'indexed' ? '✓' : '✗'} ${d.path}: ${d.status}${d.error ? ` (${d.error})` : ` (${d.chunkCount} chunks)`}`);
console.log(`\nDone. ${docs.filter((d) => d.status === 'indexed').length} indexed, ${docs.filter((d) => d.status === 'failed').length} failed, ${skipped} unsupported skipped.`);
await mongoose.disconnect();
