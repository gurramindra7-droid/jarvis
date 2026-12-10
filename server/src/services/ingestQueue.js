// In-process background ingestion queue. Uploads return immediately with status "queued"; documents
// are processed here. State lives in MongoDB (Document.status), so after a restart any queued or
// interrupted documents are picked up again by resumePending(). Single-process deployments only;
// for multiple API instances, replace with a shared queue (e.g. BullMQ + Redis).
import { config } from '../config.js';
import Document from '../models/Document.js';
import { indexDocument, IngestError } from '../rag/pipeline.js';
import Notification from '../models/Notification.js';
import { notify } from './notifications.js';

const short = (p) => (p.length > 80 ? `…${p.slice(-79)}` : p);

/** Tell the uploader how processing ended. Repeated "indexed" events within 10 minutes collapse into one. */
async function notifyOutcome(id, ok) {
  try {
    const d = await Document.findById(id, 'company uploadedBy path status error').lean();
    if (!d?.uploadedBy) return;
    if (ok) {
      if (d.status !== 'indexed') return;
      const recent = await Notification.findOneAndUpdate(
        { user: d.uploadedBy, company: d.company, type: 'doc.indexed', readAt: null, createdAt: { $gt: new Date(Date.now() - 10 * 60 * 1000) } },
        { $inc: { count: 1 }, $set: { body: `Latest: ${short(d.path)}`, link: '/app/library?status=indexed' } },
        { returnDocument: 'after' }
      );
      if (recent) {
        await Notification.updateOne({ _id: recent._id }, { title: `${recent.count} documents indexed` });
        return;
      }
      await notify([d.uploadedBy], d.company, { type: 'doc.indexed', title: 'Document indexed', body: short(d.path), link: `/app/library?doc=${d._id}` });
    } else {
      await notify([d.uploadedBy], d.company, { type: 'doc.failed', title: 'Document failed to process', body: `${short(d.path)}: ${d.error || 'Processing failed'}`.slice(0, 500), link: `/app/library?doc=${d._id}` });
    }
  } catch (e) {
    console.error('[ingest] notification failed:', e.message);
  }
}

const queue = [];
const queued = new Set();
let running = 0;
let idleWaiters = [];

export function enqueue(docId) {
  const id = String(docId);
  if (queued.has(id)) return;
  queued.add(id);
  queue.push(id);
  pump();
}

function pump() {
  while (running < config.ingest.concurrency && queue.length) {
    const id = queue.shift();
    queued.delete(id);
    running++;
    processDoc(id).finally(() => {
      running--;
      pump();
      if (!running && !queue.length) {
        idleWaiters.forEach((r) => r());
        idleWaiters = [];
      }
    });
  }
}

async function processDoc(id) {
  const claimed = await Document.findOneAndUpdate(
    { _id: id, status: { $in: ['uploaded', 'queued', 'processing', 'failed'] } },
    { status: 'processing', progress: 0, $inc: { ingestAttempts: 1 }, $unset: { error: 1, errorCode: 1 } },
    { returnDocument: 'after' }
  );
  if (!claimed) return;
  const version = claimed.version;
  try {
    const r = await indexDocument(id);
    if (r?.skipped) return; // superseded by a newer version, or deleted
    await notifyOutcome(id, true);
  } catch (err) {
    const message = err instanceof IngestError
      ? err.message
      : err.userMessage || 'Processing failed. Try again, or contact your administrator if it keeps failing.';
    if (!(err instanceof IngestError)) console.error(`[ingest] ${id} failed:`, err);
    else console.warn(`[ingest] ${id} failed (${err.code}): ${err.message}`);
    const errorCode = err instanceof IngestError ? err.code : 'internal';
    const failed = await Document.updateOne({ _id: id, version }, { status: 'failed', error: message, errorCode, stage: null, ingestAttempts: 0 });
    if (failed.modifiedCount) await notifyOutcome(id, false);
  }
}

/** Resolves when the queue is empty and nothing is running (used by tests and the CLI). */
export function whenIdle() {
  if (!running && !queue.length) return Promise.resolve();
  return new Promise((r) => idleWaiters.push(r));
}

export const INTERRUPTED_MESSAGE = 'Processing stopped before it finished, more than once (the server ran out of memory or restarted). Retry, or upload a smaller file.';

/**
 * Called at startup. Documents left "processing" were interrupted (crash, out-of-memory kill,
 * restart): they are retried, unless they already were interrupted INGEST_MAX_ATTEMPTS times, in
 * which case they end as a retryable "failed" instead of looping (or staying "processing") forever.
 */
export async function resumePending() {
  const docs = await Document.find({ status: { $in: ['uploaded', 'queued', 'processing'] } }, '_id status ingestAttempts version').select('+storageKey').lean();
  let resumed = 0;
  let gaveUp = 0;
  for (const d of docs) {
    if (!d.storageKey) continue;
    if (d.status === 'processing' && (d.ingestAttempts || 0) >= config.ingest.maxAttempts) {
      const r = await Document.updateOne({ _id: d._id, version: d.version, status: 'processing' },
        { status: 'failed', error: INTERRUPTED_MESSAGE, errorCode: 'interrupted', stage: null, ingestAttempts: 0 });
      if (r.modifiedCount) {
        gaveUp++;
        await notifyOutcome(d._id, false);
      }
      continue;
    }
    await Document.updateOne({ _id: d._id }, { status: 'queued' });
    enqueue(d._id);
    resumed++;
  }
  if (resumed) console.log(`[ingest] resumed ${resumed} pending document(s)`);
  if (gaveUp) console.warn(`[ingest] marked ${gaveUp} repeatedly interrupted document(s) as failed`);
}
