// Measures peak memory (RSS) of the ingest path with the REAL embedding model: extract -> chunk ->
// embed in the same rounds as the pipeline (vector writes excluded; they stream and are small).
//   node --expose-gc --max-old-space-size=400 scripts/measure-ingest-memory.mjs pdf  [pages]   (default 2500 ≈ 10 MB)
//   node --expose-gc --max-old-space-size=400 scripts/measure-ingest-memory.mjs xlsx [rows]    (default 60000)
// Set EMBED_BATCH to compare batch sizes. Render free tier: 512 MB total.
import { makePdf, makeXlsx } from '../tests/fixtures.js';
import { extractSegments } from '../src/rag/loader.js';
import { chunkSegments } from '../src/rag/chunker.js';
import { embed, warmUp } from '../src/rag/embedder.js';
import { config } from '../src/config.js';

const kind = process.argv[2] || 'pdf';
const n = Number(process.argv[3]) || (kind === 'pdf' ? 2500 : 60000);
const mb = (b) => `${(b / 1048576).toFixed(0)} MB`;
let peak = 0;
const sample = () => { peak = Math.max(peak, process.memoryUsage().rss); };
const timer = setInterval(sample, 100);

const sentence = 'The quarterly operating review covers revenue, staffing, supplier contracts, compliance findings and the remediation plan agreed with the audit committee. ';
await warmUp();
sample();
const afterModel = process.memoryUsage().rss;

let buffer;
if (kind === 'pdf') buffer = makePdf(Array.from({ length: n }, (_, i) => `Page ${i + 1}. ${sentence.repeat(26)}`));
else buffer = await makeXlsx({ Ledger: [['Date', 'Account', 'Description', 'Amount'], ...Array.from({ length: n }, (_, i) => [`2026-01-${(i % 28) + 1}`, `ACC-${i % 500}`, sentence.slice(0, 90), (i * 13.7).toFixed(2)])] });
console.log(`${kind}: ${mb(buffer.length)} file, embed batch ${config.ingest.embedBatch}, model loaded at ${mb(afterModel)}`);

// Generating the test file (ExcelJS in-memory model) is not part of ingest: collect it, then start counting.
globalThis.gc?.();
await new Promise((r) => setTimeout(r, 300));
globalThis.gc?.();
peak = process.memoryUsage().rss;
console.log(`baseline before ingest: ${mb(peak)}`);
const t0 = Date.now();
let extracted = await extractSegments(buffer, kind, { chunkSize: config.rag.chunkSize });
buffer = null;
let chunks = chunkSegments(extracted.segments, config.rag);
extracted = null;
sample();
console.log(`chunks: ${chunks.length} (extract+chunk ${((Date.now() - t0) / 1000).toFixed(1)} s, peak so far ${mb(peak)})`);
const extractOnly = process.argv[4] === "extract-only"; // skip the (slow) embedding phase
for (let start = 0; !extractOnly && start < chunks.length; start += 64) {
  await embed(chunks.slice(start, start + 64).map((c) => c.text));
  sample();
}
clearInterval(timer);
console.log(`done in ${((Date.now() - t0) / 1000).toFixed(0)} s · peak RSS ${mb(peak)} · heap now ${mb(process.memoryUsage().heapUsed)}`);
