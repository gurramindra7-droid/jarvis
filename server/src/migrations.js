// Idempotent startup migrations from the v1 schema. Safe to run on every boot.
import User from './models/User.js';
import Membership from './models/Membership.js';
import Document from './models/Document.js';
import Chat from './models/Chat.js';
import Conversation from './models/Conversation.js';
import path from 'node:path';
import Invite from './models/Invite.js';

export async function runMigrations() {
  const log = [];

  // 1) v1 users carried company + role directly -> explicit Membership records.
  const legacyUsers = await User.find({ company: { $exists: true, $ne: null } }).lean();
  for (const u of legacyUsers) {
    const exists = await Membership.exists({ user: u._id, company: u.company });
    if (!exists) {
      await Membership.create({ user: u._id, company: u.company, role: u.role === 'admin' ? 'admin' : 'member' });
      log.push(`membership for ${u.email}`);
    }
    await User.updateOne({ _id: u._id }, { $unset: { company: 1, role: 1 }, $set: { activeCompany: u.activeCompany || u.company } });
  }

  // 2) v1 documents: status "ready"/"processing", no version/access fields. v1 behaviour was
  //    "every member can read everything", so they keep company-wide access (admins can restrict them).
  const legacyDocs = await Document.find({ $or: [{ status: { $in: ['ready'] } }, { accessPolicy: { $exists: false } }, { version: { $exists: false } }] }).lean();
  for (const raw of legacyDocs) {
    const d = raw;
    const wasReady = raw.status === 'ready';
    await Document.collection.updateOne(
      { _id: d._id },
      {
        $set: {
          status: wasReady ? 'indexed' : raw.status === 'processing' ? 'failed' : raw.status,
          ...(wasReady ? { indexedVersion: 1, indexedAt: raw.updatedAt } : {}),
          ...(raw.status === 'processing' ? { error: 'Interrupted during the upgrade. Upload the file again.' } : {}),
          version: raw.version || 1,
          accessPolicy: raw.accessPolicy || 'company',
          allowedGroups: raw.allowedGroups || [],
          allowedUsers: raw.allowedUsers || [],
          title: raw.title || path.posix.basename(raw.path),
          originalName: raw.originalName || path.posix.basename(raw.path),
          ext: raw.ext || path.posix.extname(raw.path).slice(1).toLowerCase(),
        },
      }
    );
  }
  if (legacyDocs.length) log.push(`${legacyDocs.length} document(s)`);

  // 3) v1 chats had no conversations -> one "Earlier questions" conversation per user & company.
  const orphanGroups = await Chat.aggregate([
    { $match: { conversation: { $exists: false } } },
    { $group: { _id: { user: '$user', company: '$company' }, last: { $max: '$createdAt' } } },
  ]);
  for (const g of orphanGroups) {
    const c = await Conversation.create({ user: g._id.user, company: g._id.company, title: 'Earlier questions', lastMessageAt: g.last });
    await Chat.updateMany({ user: g._id.user, company: g._id.company, conversation: { $exists: false } }, { conversation: c._id });
  }
  if (orphanGroups.length) log.push(`${orphanGroups.length} conversation(s)`);
  await Chat.deleteMany({ hiddenForUser: true }); // v1 "cleared" history

  // 4) Invites from before the approval workflow: derive the explicit status from the old fields,
  //    and replace the old unique codeHash index (pending invites have no code yet).
  const now = new Date();
  const legacyInvites = await Invite.collection.find({ status: { $exists: false } }).toArray();
  for (const i of legacyInvites) {
    const status = i.usedAt ? 'ACCEPTED' : i.revokedAt ? 'REVOKED' : i.expiresAt < now ? 'EXPIRED' : 'APPROVED';
    await Invite.collection.updateOne({ _id: i._id }, { $set: { status, ...(status === 'APPROVED' ? { approvedAt: i.createdAt, approvedBy: i.createdBy } : {}) } });
  }
  if (legacyInvites.length) log.push(`${legacyInvites.length} invite(s)`);
  // Older versions could leave several open invites for one email; keep only the newest.
  const dupes = await Invite.collection.aggregate([
    { $match: { status: { $in: ['PENDING_ADMIN_APPROVAL', 'APPROVED'] } } },
    { $sort: { createdAt: -1 } },
    { $group: { _id: { company: '$company', email: '$email' }, ids: { $push: '$_id' }, n: { $sum: 1 } } },
    { $match: { n: { $gt: 1 } } },
  ]).toArray();
  for (const d of dupes) await Invite.collection.updateMany({ _id: { $in: d.ids.slice(1) } }, { $set: { status: 'REVOKED', revokedAt: now } });
  if (dupes.length) log.push(`${dupes.length} duplicate open invite(s) revoked`);
  try {
    const idx = (await Invite.collection.indexes()).find((x) => x.name === 'codeHash_1');
    if (idx && !idx.partialFilterExpression) {
      await Invite.collection.dropIndex('codeHash_1');
      log.push('invite code index');
    }
    await Invite.syncIndexes();
  } catch (e) {
    console.warn('[migrate] invite index check skipped:', e.message);
  }

  if (log.length) console.log(`[migrate] upgraded: ${log.join(', ')}`);
}
