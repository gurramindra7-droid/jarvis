// Allowed upload formats and content validation (magic bytes / structure), independent of the
// browser-supplied MIME type, which is never trusted.
import JSZip from 'jszip';
import { config } from '../config.js';

export const FORMATS = {
  pdf: { label: 'PDF', mime: 'application/pdf' },
  docx: { label: 'Word', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  xlsx: { label: 'Excel', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  pptx: { label: 'PowerPoint', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
  csv: { label: 'CSV', mime: 'text/csv' },
  json: { label: 'JSON', mime: 'application/json' },
  txt: { label: 'Text', mime: 'text/plain' },
  md: { label: 'Markdown', mime: 'text/markdown' },
};

export const SUPPORTED_EXTENSIONS = Object.keys(FORMATS);

export function extOf(name) {
  const m = /\.([a-z0-9]{1,8})$/i.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}

/** Normalise a client-supplied relative path ("HR/policies/leave.pdf") into a safe display path. */
export function safeRelativePath(input, fallback) {
  const raw = String(input || fallback || '').replace(/\\/g, '/');
  const parts = raw
    .split('/')
    .map((p) => p.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').trim())
    .filter((p) => p && p !== '.' && p !== '..');
  const out = parts.join('/').slice(-300);
  return out || null;
}

const ZIP_PARTS = { docx: 'word/document.xml', xlsx: 'xl/workbook.xml', pptx: 'ppt/presentation.xml' };

/** Throws an Error with a user-safe message if the bytes don't match the declared extension. */
export async function validateContent(buffer, ext) {
  if (!FORMATS[ext]) throw new Error(`Unsupported file type ".${ext}". Supported: ${SUPPORTED_EXTENSIONS.join(', ')}`);
  if (!buffer?.length) throw new Error('File is empty');

  if (ext === 'pdf') {
    if (buffer.subarray(0, 1024).indexOf('%PDF-') === -1) throw new Error('Not a valid PDF file');
    return;
  }
  if (ZIP_PARTS[ext]) {
    if (buffer[0] !== 0x50 || buffer[1] !== 0x4b) throw new Error(`Not a valid .${ext} file`);
    let zip;
    try {
      zip = await JSZip.loadAsync(buffer);
    } catch {
      throw new Error(`Not a valid .${ext} file (corrupted archive)`);
    }
    if (!zip.file(ZIP_PARTS[ext])) throw new Error(`Not a valid .${ext} file`);
    // zip-bomb guard: refuse archives that expand to something enormous
    let total = 0;
    zip.forEach((_, f) => { total += f._data?.uncompressedSize || 0; });
    if (total > config.storage.maxExpandedMb * 1024 * 1024) throw new Error(`File expands to more than ${config.storage.maxExpandedMb} MB and was rejected`);
    return;
  }
  // text formats: valid UTF-8, no binary NUL bytes
  if (buffer.includes(0)) throw new Error('File looks binary, not text');
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
  try {
    text.decode(buffer);
  } catch {
    throw new Error('File is not valid UTF-8 text');
  }
  if (ext === 'json') {
    try {
      JSON.parse(buffer.toString('utf8').replace(/^﻿/, ''));
    } catch {
      throw new Error('File is not valid JSON');
    }
  }
}
