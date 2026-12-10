import mongoose from 'mongoose';

export const NOTIFICATION_TYPES = [
  'doc.indexed', 'doc.failed',
  'invite.approval_requested', 'invite.approved', 'invite.rejected', 'invite.accepted',
];

// In-app notification for one user in one company. Only real events create these; the text is
// built on the server and never contains document content.
const notificationSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true },
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    title: { type: String, required: true, maxlength: 200 },
    body: { type: String, maxlength: 500 },
    link: { type: String, maxlength: 200 }, // in-app path only, e.g. /app/library?doc=<id>
    count: { type: Number, default: 1 }, // collapsed repeats (e.g. 12 documents indexed)
    readAt: Date,
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

notificationSchema.index({ user: 1, company: 1, createdAt: -1 });
// Keep 90 days of history.
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 86400 });

export default mongoose.model('Notification', notificationSchema);
