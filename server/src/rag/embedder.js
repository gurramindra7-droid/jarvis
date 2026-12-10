// Local sentence embeddings via transformers.js (Groq has no embeddings endpoint).
// The model downloads from Hugging Face on first use and is cached afterwards.
import { pipeline } from '@huggingface/transformers';
import { config } from '../config.js';

let extractorPromise = null;

function getExtractor() {
  if (!extractorPromise) {
    console.log(`[embedder] loading ${config.embeddingModel} (${config.embeddingDtype}) ...`);
    // q8 (quantized) runs ~2-3x faster on CPU with near-identical retrieval quality; fp32 is the slower original.
    extractorPromise = pipeline('feature-extraction', config.embeddingModel, { dtype: config.embeddingDtype });
  }
  return extractorPromise;
}

// Small batches keep peak memory low (EMBED_BATCH, default 16): the model allocates activations
// for every text in a batch at once.
export async function embed(texts, batchSize = config.ingest.embedBatch) {
  const extractor = await getExtractor();
  const out = [];
  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize);
    const tensor = await extractor(batch, { pooling: 'mean', normalize: true });
    out.push(...tensor.tolist());
  }
  return out;
}

export async function embedOne(text) {
  const [v] = await embed([text]);
  return v;
}

export function warmUp() {
  return getExtractor().then(() => console.log('[embedder] ready'));
}
