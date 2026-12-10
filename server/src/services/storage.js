// Private storage for original uploads. Keys look like "<companyId>/<random>.<ext>"; they never
// contain user input (so no path traversal) and are never sent to clients.
//
// Backends (STORAGE_BACKEND):
//   local  - files on the server disk under STORAGE_DIR (default; fine when the disk is permanent)
//   gridfs - files in MongoDB GridFS (bucket "uploads") in the MONGO_URI database. Survives restarts
//            and redeploys on hosts with an ephemeral disk such as Render's free tier.
// With gridfs, keys that are not found in GridFS fall back to the local disk, so files stored
// before switching backends keep working where that disk still has them.
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import mongoose from 'mongoose';
import { config } from '../config.js';

const KEY_RE = /^[a-f0-9]{24}\/[a-f0-9]{32}\.[a-z0-9]{1,8}$/;
const BUCKET = 'uploads';

export class StorageMissingError extends Error {
  constructor() {
    super('Stored file not found');
    this.code = 'ENOENT';
  }
}

function checkKey(key) {
  if (!KEY_RE.test(String(key))) throw new Error('Invalid storage key');
  return key;
}

// ---------------------------------------------------------------- local disk
const local = {
  resolve(key) {
    checkKey(key);
    const full = path.resolve(config.storage.dir, key);
    if (!full.startsWith(path.resolve(config.storage.dir) + path.sep)) throw new Error('Invalid storage key');
    return full;
  },
  async save(key, buffer) {
    const full = local.resolve(key);
    await fs.mkdir(path.dirname(full), { recursive: true, mode: 0o700 });
    await fs.writeFile(full, buffer, { mode: 0o600, flag: 'wx' });
  },
  async read(key) {
    try {
      return await fs.readFile(local.resolve(key));
    } catch (e) {
      if (e.code === 'ENOENT') throw new StorageMissingError();
      throw e;
    }
  },
  async size(key) {
    try {
      return (await fs.stat(local.resolve(key))).size;
    } catch (e) {
      if (e.code === 'ENOENT') throw new StorageMissingError();
      throw e;
    }
  },
  stream: (key) => fsSync.createReadStream(local.resolve(key)),
  async remove(key) {
    try {
      await fs.unlink(local.resolve(key));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  },
};

// ---------------------------------------------------------------- GridFS
const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: BUCKET });
const findFile = async (key) => (await bucket().find({ filename: checkKey(key) }, { limit: 1 }).toArray())[0] || null;

const gridfs = {
  async save(key, buffer) {
    checkKey(key);
    await new Promise((resolve, reject) => {
      Readable.from([buffer])
        .pipe(bucket().openUploadStream(key, { metadata: { company: key.split('/')[0] } }))
        .on('finish', resolve)
        .on('error', reject);
    });
  },
  async read(key) {
    const f = await findFile(key);
    if (!f) return local.read(key);
    const parts = [];
    for await (const part of bucket().openDownloadStream(f._id)) parts.push(part);
    return Buffer.concat(parts);
  },
  async size(key) {
    const f = await findFile(key);
    return f ? f.length : local.size(key);
  },
  async stream(key) {
    const f = await findFile(key);
    return f ? bucket().openDownloadStream(f._id) : local.stream(key);
  },
  async remove(key) {
    const f = await findFile(key);
    if (f) await bucket().delete(f._id);
    await local.remove(key).catch(() => {});
  },
};

const impl = () => (config.storageBackend === 'gridfs' ? gridfs : local);
export const storageBackend = () => config.storageBackend;

export async function saveFile(companyId, buffer, ext) {
  const limit = config.storage.maxFileMb * 1024 * 1024;
  if (buffer.length > limit) throw new Error(`File larger than ${config.storage.maxFileMb} MB`);
  const safeExt = String(ext).replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 8) || 'bin';
  const key = `${String(companyId)}/${crypto.randomBytes(16).toString('hex')}.${safeExt}`;
  await impl().save(key, buffer);
  return key;
}

/** Whole file as a Buffer. Throws StorageMissingError when it no longer exists. */
export const readFile = (key) => impl().read(key);
/** Size in bytes. Throws StorageMissingError when it no longer exists. */
export const fileSize = (key) => impl().size(key);
/** Readable stream of the file (for downloads). Call fileSize() first to detect missing files. */
export const openReadStream = async (key) => impl().stream(key);

export async function deleteFile(key) {
  if (!key) return;
  try {
    await impl().remove(key);
  } catch (e) {
    console.error('[storage] delete failed:', e.message);
  }
}
