import mongoose from 'mongoose';
import { ROLES } from '../security/permissions.js';

// A verified link between a user and a company (tenant), with a role and department groups.
const membershipSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true },
    role: { type: String, enum: ROLES, required: true, default: 'member' },
    groups: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Group' }],
    status: { type: String, enum: ['active', 'suspended'], default: 'active' },
    invitedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

membershipSchema.index({ user: 1, company: 1 }, { unique: true });
membershipSchema.index({ company: 1, role: 1 });

export default mongoose.model('Membership', membershipSchema);
