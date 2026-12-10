// Look inside ChromaDB from the terminal.
// Usage:
//   npm run chroma                      -> list collections + chunk counts
//   npm run chroma -- <collection> [n]  -> show first n chunks (default 5) of a collection
//   npm run chroma -- <collection> --file "HR/leave.pdf"  -> chunks of one file
import { createChromaClient } from '../rag/vectorStore.js';
import mongoose from 'mongoose';
import { config } from '../config.js';
import Company from '../models/Company.js';

const client = createChromaClient();
const [name, arg2, arg3] = process.argv.slice(2);

// map company_<id> -> company name (best effort)
const names = {};
try {
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 2000 });
  for (const c of await Company.find().lean()) names[`company_${c._id}`] = c.name;
  await mongoose.disconnect();
} catch {}

if (!name) {
  const cols = await client.listCollections();
  if (!cols.length) console.log('No collections yet. Upload a document first.');
  for (const col of cols) {
    const c = await client.getCollection({ name: col.name, embeddingFunction: null });
    console.log(`${col.name}  (${names[col.name] || 'unknown company'})  ->  ${await c.count()} chunks`);
  }
} else {
  const col = await client.getCollection({ name, embeddingFunction: null });
  const byFile = arg2 === '--file';
  const res = await col.get({
    where: byFile ? { path: arg3 } : undefined,
    limit: byFile ? 1000 : Number(arg2) || 5,
    include: ['documents', 'metadatas', 'embeddings'],
  });
  console.log(`${name} (${names[name] || 'unknown company'}): total ${await col.count()} chunks, showing ${res.ids.length}\n`);
  res.ids.forEach((id, i) => {
    const m = res.metadatas[i];
    const emb = res.embeddings?.[i];
    console.log(`── ${id}  |  file: ${m.path}  |  chunk #${m.chunkIndex}`);
    if (emb) console.log(`   vector: ${emb.length} dims [${Array.from(emb.slice(0, 4)).map((x) => x.toFixed(3)).join(', ')}, ...]`);
    console.log(`   ${res.documents[i].slice(0, 300).replace(/\n/g, ' ')}${res.documents[i].length > 300 ? '…' : ''}\n`);
  });
}
