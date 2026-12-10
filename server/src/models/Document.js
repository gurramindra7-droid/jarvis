import mongoose from 'mongoose';

export const DOC_STATUSES = ['uploaded', 'queued', 'processing', 'indexed', 'failed'];
export const ACCESS_POLICIES = ['company', 'restricted'];

// Metadata + access control for each file. Chunks + vectors live in ChromaDB; the original file
// lives in private storage (storageKey), never exposed to clients.
const documentSchema = new mongoose.Schema(
  {
    company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    title: { type: String, trim: true }, // display name (file name)
    path: { type: String, required: true }, // relative path inside the uploaded folder, unique per company
    originalName: String,
    ext: String,
    mimeType: String,
    size: Number,
    sha256: String,
    storageKey: { type: String, select: false },

    version: { type: Number, default: 1 },
    status: { type: String, enum: DOC_STATUSES, default: 'uploaded', index: true },
    error: String, // user-safe message only
    errorCode: String, // machine-readable failure class (no_text, file_missing, parse_failed, interrupted, not_searchable, internal)
    ingestAttempts: { type: Number, default: 0 }, // processing runs started for the current version (crash/restart detection)
    chunkCount: { type: Number, default: 0 },
    progress: { type: Number, default: 0 }, // 0–100 while processing
    stage: { type: String, enum: ['extracting', 'embedding', 'finalizing', 'verifying', null], default: null },
    chunkTotal: Number, // chunks to embed for the version being processed
    indexedVersion: Number, // version currently searchable in ChromaDB
    indexedAt: Date,
    stats: { pages: Number, sheets: [String], slides: Number, rows: Number, sections: Number },

    // Access control. 'company' = every active member; 'restricted' = admins, the uploader,
    // allowedUsers and members of allowedGroups only.
    accessPolicy: { type: String, enum: ACCESS_POLICIES, default: 'restricted' },
    allowedGroups: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Group' }],
    allowedUsers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  },
  { timestamps: true }
);

documentSchema.index({ company: 1, path: 1 }, { unique: true });
documentSchema.index({ company: 1, updatedAt: -1 });

export default mongoose.model('Document', documentSchema);
