import mongoose from 'mongoose';

// A private chat thread. Only its owner can read it (admins see aggregate retrieval stats in Insights).
const conversationSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true },
    title: { type: String, trim: true, maxlength: 120, default: 'New conversation' },
    lastMessageAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

conversationSchema.index({ user: 1, company: 1, lastMessageAt: -1 });

export default mongoose.model('Conversation', conversationSchema);
