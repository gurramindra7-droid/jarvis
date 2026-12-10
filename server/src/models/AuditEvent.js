import mongoose from 'mongoose';

// Security-relevant events. Never store document content, passwords, tokens or secrets here.
const auditSchema = new mongoose.Schema(
  {
    company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', index: true },
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    actorEmail: String,
    action: { type: String, required: true },
    targetType: String,
    targetId: String,
    targetLabel: String,
    outcome: { type: String, enum: ['success', 'denied', 'failure'], default: 'success' },
    meta: { type: mongoose.Schema.Types.Mixed },
    ip: String,
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

auditSchema.index({ company: 1, createdAt: -1 });

export default mongoose.model('AuditEvent', auditSchema);
