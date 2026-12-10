import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isProd = process.env.NODE_ENV === 'production';

export const config = {
  env: process.env.NODE_ENV || 'development',
  isProd,
  port: num(process.env.PORT, 5000),
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  trustProxy: process.env.TRUST_PROXY === 'true',
  mongoUri: process.env.MONGO_URI || 'mongodb://127.0.0.1:27018/company_rag',

  auth: {
    jwtSecret: process.env.JWT_SECRET || '',
    sessionTtlHours: num(process.env.SESSION_TTL_HOURS, 12),
    cookieName: 'rag2o_session',
    // Secure cookies need HTTPS. Defaults to true in production.
    cookieSecure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : isProd,
    inviteTtlDays: num(process.env.INVITE_TTL_DAYS, 7),
  },

  // 'chroma' (docker / Chroma Cloud) or 'atlas' (MongoDB Atlas Vector Search in the MONGO_URI database)
  vectorStore: (process.env.VECTOR_STORE || 'chroma').toLowerCase(),
  embeddingDims: num(process.env.EMBEDDING_DIMS, 384),
  chroma: {
    host: process.env.CHROMA_HOST || 'localhost',
    port: num(process.env.CHROMA_PORT, 8000),
    ssl: process.env.CHROMA_SSL === 'true',
    // Chroma Cloud (hosted): set CHROMA_API_KEY (+ tenant/database) and host/port/ssl are ignored.
    apiKey: process.env.CHROMA_API_KEY || '',
    tenant: process.env.CHROMA_TENANT || undefined,
    database: process.env.CHROMA_DATABASE || undefined,
  },
  groq: {
    apiKey: process.env.GROQ_API_KEY,
    model: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
  },
  embeddingModel: process.env.EMBEDDING_MODEL || 'Xenova/all-MiniLM-L6-v2',
  embeddingDtype: process.env.EMBEDDING_DTYPE || 'q8', // q8 (fast, quantized) | fp32 (original precision)
  rag: {
    chunkSize: num(process.env.CHUNK_SIZE, 1000),
    chunkOverlap: num(process.env.CHUNK_OVERLAP, 200),
    topK: num(process.env.TOP_K, 6),
    minSimilarity: num(process.env.MIN_SIMILARITY, 0.25),
  },

  storage: {
    // Private directory for original uploads. Never served statically.
    dir: path.resolve(serverRoot, process.env.STORAGE_DIR || 'storage'),
    maxFileMb: num(process.env.MAX_FILE_MB, 25),
    maxFilesPerUpload: num(process.env.MAX_FILES_PER_UPLOAD, 20),
    // Office files (xlsx/docx/pptx) are zip archives; refuse ones that expand beyond this (zip-bomb guard).
    maxExpandedMb: num(process.env.MAX_EXPANDED_MB, Math.max(300, num(process.env.MAX_FILE_MB, 25) * 25)),
  },
  ingest: {
    concurrency: num(process.env.INGEST_CONCURRENCY, 1),
  },
};

export function assertSafeConfig() {
  const s = config.auth.jwtSecret;
  if (!s || s.length < 16 || /change-me/i.test(s)) {
    if (config.isProd) throw new Error('JWT_SECRET must be set to a long random value in production.');
    console.warn('[config] WARNING: JWT_SECRET is missing or weak. Set a long random value (48+ characters) in server/.env.');
    if (!s) config.auth.jwtSecret = 'dev-only-insecure-secret-change-me-please';
  }
}
