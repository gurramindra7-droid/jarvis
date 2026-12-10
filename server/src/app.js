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
import { heartbeat } from './rag/vectorStore.js';

export function createApp() {
  assertSafeConfig();
  const app = express();
  if (config.trustProxy) app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-origin' } }));
  app.use(cors({ origin: config.clientOrigin, credentials: true }));
  app.use(cookieParser());
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', requireCsrfHeader);

  app.get('/api/health', async (_req, res) => {
    const mongo = mongoose.connection.readyState === 1;
    let chroma = false;
    try {
      await heartbeat();
      chroma = true;
    } catch {}
    res.status(mongo && chroma ? 200 : 503).json({ mongo, chroma });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/org', orgRoutes);
  app.use('/api/documents', documentRoutes);
  app.use('/api/chat', chatRoutes);
  app.use('/api/vectors', vectorRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/notifications', notificationRoutes);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  // Express 5 forwards async errors here. Only intentional (HttpError) messages reach clients.
  app.use((err, req, res, _next) => {
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `File larger than ${config.storage.maxFileMb} MB` });
    if (err.code === 'LIMIT_FILE_COUNT') return res.status(413).json({ error: `At most ${config.storage.maxFilesPerUpload} files per upload` });
    if (err.name === 'MulterError') return res.status(400).json({ error: 'Upload rejected' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON' });
    if (err.expose && err.status) return res.status(err.status).json({ error: err.message });
    console.error(`[error] ${req.method} ${req.originalUrl}:`, err);
    if (res.headersSent) return res.end();
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  });
  return app;
}
