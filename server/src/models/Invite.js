import mongoose from 'mongoose';
import { ROLES } from '../security/permissions.js';

// Invitation lifecycle (explicit state machine, see services/invites.js):
//
//   PENDING_ADMIN_APPROVAL ──approve──▶ APPROVED ──accept──▶ ACCEPTED
//          │  └──reject──▶ REJECTED        │
//          └──revoke / expire──▶ REVOKED / EXPIRED ◀──revoke / expire──┘
//
// Invites for elevated roles (Document Manager, Administrator) start in PENDING_ADMIN_APPROVAL and
// have no usable code until an administrator approves them. Member / Read-only invites start APPROVED.
// Only a SHA-256 hash of the high-entropy code is stored.
export const INVITE_STATUSES = ['PENDING_ADMIN_APPROVAL', 'APPROVED', 'REJECTED', 'ACCEPTED', 'EXPIRED', 'REVOKED'];
export const OPEN_INVITE_STATUSES = ['PENDING_ADMIN_APPROVAL', 'APPROVED'];

const inviteSchema = new mongoose.Schema(
  {
    company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    role: { type: String, enum: ROLES, default: 'member' },
    groups: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Group' }],
    status: { type: String, enum: INVITE_STATUSES, required: true, index: true },
    codeHash: { type: String, select: false }, // set when the invite becomes APPROVED
    codeHint: String, // last 4 characters, for display
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    note: { type: String, maxlength: 300 }, // optional reason from the requester
    expiresAt: { type: Date, required: true },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    approvedAt: Date,
    rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    rejectedAt: Date,
    rejectionReason: { type: String, maxlength: 300 },
    usedAt: Date, // = acceptedAt
    usedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    revokedAt: Date,
    revokedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

inviteSchema.index({ codeHash: 1 }, { unique: true, partialFilterExpression: { codeHash: { $type: 'string' } } });
inviteSchema.index({ company: 1, email: 1, status: 1 });
// At most one open (pending or approved) invitation per email per company, even under concurrent requests.
inviteSchema.index({ company: 1, email: 1 }, { unique: true, name: 'one_open_invite_per_email', partialFilterExpression: { status: { $in: OPEN_INVITE_STATUSES } } });

export default mongoose.model('Invite', inviteSchema);
