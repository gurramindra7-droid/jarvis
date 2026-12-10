import mongoose from 'mongoose';

const sourceSchema = new mongoose.Schema(
  {
    n: Number, // citation number used in the answer, [n]
    docId: { type: mongoose.Schema.Types.ObjectId, ref: 'Document' },
    title: String,
    path: String,
    version: Number,
    chunkIndex: Number,
    page: Number,
    sheet: String,
    rowStart: Number,
    rowEnd: Number,
    slide: Number,
    section: String,
    score: Number,
    excerpt: String,
  },
  { _id: false }
);

// One question + answer inside a conversation.
const chatSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true },
    conversation: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation', index: true },
    question: { type: String, required: true },
    answer: { type: String, required: true },
    grounded: { type: Boolean, default: true },
    sources: [sourceSchema],
    feedback: { type: String, enum: ['up', 'down', null], default: null },
    // retrieval diagnostics (admin Insights). Only ids/scores, no content.
    status: { type: String, enum: ['answered', 'no_match', 'llm_declined', 'error'] },
    // mode: 'search' (vector search over the whole scope) or 'document' (the question named a readable file)
    retrieval: [{ _id: false, docId: String, path: String, chunkIndex: Number, score: Number, passed: Boolean, mode: String }],
    retrievalMode: { type: String, enum: ['search', 'document'] },
    scopeSize: Number, // how many documents the user was allowed to search
    topScore: Number,
    threshold: Number,
    model: String,
    embeddingModel: String,
    timings: { retrievalMs: Number, llmMs: Number },
    hiddenForUser: { type: Boolean, default: false }, // legacy v1 field
  },
  { timestamps: true }
);

chatSchema.index({ company: 1, createdAt: -1 });

export default mongoose.model('Chat', chatSchema);
