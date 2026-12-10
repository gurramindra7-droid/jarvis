// Private file storage on local disk. Files are stored under random names inside a per-company
// folder; the key never contains user input, so path traversal is impossible. Keys are never sent
// to clients. Swap this module for S3/Azure Blob in production if needed.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';

const KEY_RE = /^[a-f0-9]{24}\/[a-f0-9]{32}\.[a-z0-9]{1,8}$/;

function resolveKey(key) {
  if (!KEY_RE.test(key)) throw new Error('Invalid storage key');
  const full = path.resolve(config.storage.dir, key);
  if (!full.startsWith(path.resolve(config.storage.dir) + path.sep)) throw new Error('Invalid storage key');
  return full;
}

export async function saveFile(companyId, buffer, ext) {
  const safeExt = String(ext).replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 8) || 'bin';
  const key = `${String(companyId)}/${crypto.randomBytes(16).toString('hex')}.${safeExt}`;
  const full = resolveKey(key);
  await fs.mkdir(path.dirname(full), { recursive: true, mode: 0o700 });
  await fs.writeFile(full, buffer, { mode: 0o600, flag: 'wx' });
  return key;
}

export const readFile = (key) => fs.readFile(resolveKey(key));
export const fileStat = (key) => fs.stat(resolveKey(key));
export const filePath = (key) => resolveKey(key);

export async function deleteFile(key) {
  if (!key) return;
  try {
    await fs.unlink(resolveKey(key));
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[storage] delete failed:', e.message);
  }
}
