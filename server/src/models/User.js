import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

// Identity only. Company access and roles live in Membership.
const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
    password: { type: String, required: true, minlength: 8, select: false },
    // Bumped on logout / password change: every previously issued session becomes invalid.
    tokenVersion: { type: Number, default: 0 },
    activeCompany: { type: mongoose.Schema.Types.ObjectId, ref: 'Company' },
    // Personal preferences, applied on every device the user signs in to.
    preferences: {
      motion: { type: String, enum: ['system', 'reduce', 'full'], default: 'system' },
      density: { type: String, enum: ['comfortable', 'compact'], default: 'comfortable' },
      notifications: {
        processing: { type: Boolean, default: true }, // my documents finished indexing / failed
        invitations: { type: Boolean, default: true }, // approvals requested / decided, invites accepted
      },
    },
    // Legacy fields from v1 (single company + role on the user). Migrated into Membership at startup.
    company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company' },
    role: { type: String },
  },
  { timestamps: true }
);

userSchema.pre('save', async function () {
  if (!this.isModified('password')) return;
  this.password = await bcrypt.hash(this.password, 12);
});

userSchema.methods.comparePassword = function (plain) {
  return bcrypt.compare(plain, this.password);
};

export default mongoose.model('User', userSchema);
