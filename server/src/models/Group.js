import mongoose from 'mongoose';

// Department / team inside a company. Used to grant document access to many people at once.
const groupSchema = new mongoose.Schema(
  {
    company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    description: { type: String, trim: true, maxlength: 200 },
  },
  { timestamps: true }
);

groupSchema.index({ company: 1, name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });

export default mongoose.model('Group', groupSchema);
