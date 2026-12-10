import mongoose from 'mongoose';

// One signed-in browser. The session cookie carries only the random session id (sid); revoking a
// row signs that browser out immediately. Bumping User.tokenVersion signs out every session.
const sessionSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    sid: { type: String, required: true, unique: true },
    userAgent: { type: String, maxlength: 300 },
    ip: String,
    lastSeenAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true },
    revokedAt: Date,
  },
  { timestamps: true }
);

// Expired rows are removed automatically by MongoDB.
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model('Session', sessionSchema);
