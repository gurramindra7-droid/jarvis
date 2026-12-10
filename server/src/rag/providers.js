// Pluggable model providers used by the pipeline. Production uses the local embedding model and
// Groq; automated tests replace these functions with deterministic fakes (no network needed).
import { embed, embedOne } from './embedder.js';
import { generate } from './llm.js';

export const providers = {
  embed,
  embedOne,
  generate,
};
