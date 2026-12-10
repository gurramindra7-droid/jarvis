// In-app notifications for real events only (document processing, invitation workflow).
// Respects each user's notification preferences. Never throws: a failed notification must not
// break the operation that triggered it. Email delivery is not configured in this deployment.
import Notification from '../models/Notification.js';
import User from '../models/User.js';
import Membership from '../models/Membership.js';

const PREF = {
  'doc.indexed': 'processing',
  'doc.failed': 'processing',
  'invite.approval_requested': 'invitations',
  'invite.approved': 'invitations',
  'invite.rejected': 'invitations',
  'invite.accepted': 'invitations',
};

/** notify([userIds], companyId, { type, title, body, link }) */
export async function notify(userIds, companyId, { type, title, body, link }) {
  try {
    const ids = [...new Set((userIds || []).filter(Boolean).map(String))];
    if (!ids.length) return;
    // Only active members of that company, who have not switched this kind of notification off.
    const active = await Membership.find({ company: companyId, user: { $in: ids }, status: 'active' }, 'user').lean();
    const users = await User.find({ _id: { $in: active.map((m) => m.user) } }, 'preferences').lean();
    const key = PREF[type];
    const recipients = users.filter((u) => u.preferences?.notifications?.[key] !== false);
    if (!recipients.length) return;
    await Notification.insertMany(recipients.map((u) => ({ user: u._id, company: companyId, type, title: String(title).slice(0, 200), body: body ? String(body).slice(0, 500) : undefined, link })));
  } catch (err) {
    console.error('[notify] failed:', type, err.message);
  }
}

/** Active administrators of a company (recipients of approval requests). */
export async function companyAdmins(companyId) {
  const ms = await Membership.find({ company: companyId, role: 'admin', status: 'active' }, 'user').lean();
  return ms.map((m) => m.user);
}
