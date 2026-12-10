import mongoose from 'mongoose';
import { config } from '../config.js';

const companySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    // Administrator-controlled policies (validated in routes/settings.js).
    settings: {
      // Default access for new uploads when the uploader does not choose one. "restricted" is the safe default.
      defaultAccessPolicy: { type: String, enum: ['restricted', 'company'], default: 'restricted' },
      // Document Managers may invite Members/Read-only users and request Document Manager invites.
      managersCanInvite: { type: Boolean, default: true },
      // Optional allow-list of email domains for new invitations (empty = any domain).
      inviteDomains: { type: [String], default: [] },
      inviteTtlDays: { type: Number, min: 1, max: 30, default: () => Math.min(30, Math.max(1, Math.round(config.auth.inviteTtlDays) || 7)) },
    },
  },
  { timestamps: true }
);

// Each company gets its own Chroma collection, so knowledge never leaks across companies.
companySchema.virtual('collectionName').get(function () {
  return `company_${this._id.toString()}`;
});

export default mongoose.model('Company', companySchema);
