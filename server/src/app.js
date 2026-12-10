import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import { config, assertSafeConfig } from './config.js';
import authRoutes from './routes/auth.js';
import orgRoutes from './routes/org.js';
import documentRoutes from './routes/documents.js';
import chatRoutes from './routes/chat.js';
import vectorRoutes from './routes/vectors.js';
import settingsRoutes from './routes/settings.js';
import notificationRoutes from './routes/notifications.js';
import { requireCsrfHeader } from './middleware/auth.js';
import crypto from 'node:crypto';
import { indexStatus, vectorBackend } from './rag/vectorStore.js';
import { storageBackend } from './services/storage.js';

export function createApp() {
  assertSafeConfig();
  const app = express();
  if (config.trustProxy) app.set('trust proxy', 1);
  app.disable('x-powered-by');
  // Short request id: returned in X-Request-Id and in every error body, and prefixed to server logs,
  // so a message a user reports ("Ref 3fa9c2d1") can be found in the logs.
  app.use((req, res, next) => {
    req.id = crypto.randomBytes(4).toString('hex');
    res.set('X-Request-Id', req.id);
    next();
  });
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-origin' } }));
  app.use(cors({ origin: config.clientOrigin, credentials: true }));
  app.use(cookieParser());
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', requireCsrfHeader);

  // Public liveness + readiness. "chroma" is kept for older clients (it means "vector store reachable").
  app.get('/api/health', async (_req, res) => {
    const mongo = mongoose.connection.readyState === 1;
    let index = { status: 'unreachable' };
    if (mongo || vectorBackend === 'chroma') index = await indexStatus().catch(() => ({ status: 'unreachable' }));
    const reachable = index.status !== 'unreachable';
    res.set('Cache-Control', 'no-store');
    res.status(mongo && reachable ? 200 : 503).json({
      mongo,
      chroma: reachable,
      vectors: { backend: vectorBackend, index: index.status },
      storage: storageBackend(),
      uptimeSeconds: Math.round(process.uptime()),
    });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/org', orgRoutes);
  app.use('/api/documents', documentRoutes);
  app.use('/api/chat', chatRoutes);
  app.use('/api/vectors', vectorRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/notifications', notificationRoutes);
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found', requestId: req.id }));

  // Express 5 forwards async errors here. Only intentional (HttpError) messages reach clients; every
  // other failure gets a class-specific message and the request id, never a stack trace.
  app.use((err, req, res, _next) => {
    const send = (status, error, code) => res.status(status).json({ error, code, requestId: req.id });
    if (err.code === 'LIMIT_FILE_SIZE') return send(413, `File larger than ${config.storage.maxFileMb} MB`, 'file_too_large');
    if (err.code === 'LIMIT_FILE_COUNT') return send(413, `At most ${config.storage.maxFilesPerUpload} files per upload`, 'too_many_files');
    if (err.name === 'MulterError') return send(400, 'Upload rejected', 'upload_rejected');
    if (err.type === 'entity.parse.failed') return send(400, 'Malformed JSON', 'bad_json');
    if (err.expose && err.status) return send(err.status, err.message, err.code);
    console.error(`[error] [${req.id}] ${req.method} ${req.originalUrl}:`, err);
    if (res.headersSent) return res.end();
    if (/Mongo(Server|Network)|ECONNRESET|ETIMEDOUT|buffering timed out/i.test(`${err.name} ${err.message}`)) {
      return send(503, 'The database is temporarily unreachable. Please try again in a moment.', 'db_unavailable');
    }
    send(500, 'Something went wrong on the server. Please try again.', 'internal');
  });
  return app;
}
