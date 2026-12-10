// Turns an uploaded file into text segments with source metadata (page, sheet + rows, slide,
// section) so chunks and citations can point to an exact location.
import mammoth from 'mammoth';
import { PDFParse } from 'pdf-parse';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { parse as parseCsv } from 'csv-parse/sync';
import { Readable } from 'node:stream';

export { SUPPORTED_EXTENSIONS } from '../services/fileTypes.js';
import { SUPPORTED_EXTENSIONS, extOf } from '../services/fileTypes.js';

export const isSupported = (name) => SUPPORTED_EXTENSIONS.includes(extOf(name));

const decodeEntities = (s) =>
  s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');

const htmlToText = (html) =>
  decodeEntities(
    html
      .replace(/<(br|\/p|\/div|\/li|\/tr|\/h\d)>/gi, '\n')
      .replace(/<\/(td|th)>/gi, ' | ')
      .replace(/<li>/gi, '• ')
      .replace(/<[^>]+>/g, ' ')
  ).replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*/g, '\n\n').trim();

// ---------- PDF: one segment per page ----------
async function fromPdf(buffer) {
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    const result = await parser.getText();
    const segments = result.pages
      .map((p) => ({ text: (p.text || '').trim(), meta: { page: p.num } }))
      .filter((s) => s.text);
    return { segments, stats: { pages: result.total } };
  } finally {
    await parser.destroy();
  }
}

// ---------- DOCX: split by headings into sections ----------
async function fromDocx(buffer) {
  // Images are skipped (only text is indexed). Without this mammoth inlines every image as a
  // base64 data URI, which makes large illustrated documents use gigabytes of memory.
  const { value: html } = await mammoth.convertToHtml(
    { buffer },
    { convertImage: mammoth.images.imgElement(() => Promise.resolve({ src: '' })) }
  );
  const parts = html.split(/(?=<h[1-3][^>]*>)/i);
  const segments = [];
  for (const part of parts) {
    const h = /^<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(part);
    const section = h ? htmlToText(h[1]).slice(0, 120) : undefined;
    const text = htmlToText(part);
    if (text) segments.push({ text, meta: section ? { section } : {} });
  }
  return { segments, stats: { sections: segments.filter((s) => s.meta.section).length } };
}

// ---------- Markdown / text ----------
function fromMarkdown(buffer) {
  const text = buffer.toString('utf8').replace(/^﻿/, '');
  const parts = text.split(/\n(?=#{1,3} )/);
  const segments = parts
    .map((p) => {
      const h = /^#{1,3} (.+)/.exec(p.trim());
      return { text: p.trim(), meta: h ? { section: h[1].trim().slice(0, 120) } : {} };
    })
    .filter((s) => s.text);
  return { segments, stats: { sections: segments.filter((s) => s.meta.section).length } };
}

const fromText = (buffer) => ({ segments: [{ text: buffer.toString('utf8').replace(/^﻿/, ''), meta: {} }], stats: {} });

// ---------- JSON: flatten to "path: value" lines so keys stay attached to values ----------
function fromJson(buffer) {
  const data = JSON.parse(buffer.toString('utf8').replace(/^﻿/, ''));
  const lines = [];
  const walk = (v, p) => {
    if (lines.length > 200000) return;
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}[${i}]`));
    else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => walk(x, p ? `${p}.${k}` : k));
    else lines.push(`${p || '(root)'}: ${v}`);
  };
  walk(data, '');
  return { segments: [{ text: lines.join('\n'), meta: {} }], stats: {} };
}

// ---------- Tables (CSV / XLSX): rows become "Header: value" records, grouped with their header ----------
function tableSegments(rows, sheet, firstRowNumber, chunkSize) {
  const nonEmpty = rows.filter((r) => r.cells.some((c) => c !== ''));
  if (!nonEmpty.length) return [];
  const [headerRow, ...dataRows] = nonEmpty;
  const headers = headerRow.cells.map((h, i) => (h || `Column ${i + 1}`).toString().trim());
  const intro = `${sheet ? `Sheet "${sheet}". ` : ''}Columns: ${headers.join(', ')}`;
  if (!dataRows.length) return [{ text: intro, meta: { sheet, rowStart: headerRow.n, rowEnd: headerRow.n }, preChunked: true }];

  const segments = [];
  let buf = [];
  let start = null;
  let len = intro.length;
  const flush = (end) => {
    if (!buf.length) return;
    segments.push({ text: `${intro}\n${buf.join('\n')}`, meta: { sheet, rowStart: start, rowEnd: end }, preChunked: true });
    buf = [];
    start = null;
    len = intro.length;
  };
  let prev = null;
  for (const r of dataRows) {
    const line = `Row ${r.n}: ` + r.cells.map((c, i) => (c === '' ? null : `${headers[i] || `Column ${i + 1}`}: ${c}`)).filter(Boolean).join('; ');
    if (len + line.length > chunkSize && buf.length) flush(prev);
    if (start === null) start = r.n;
    buf.push(line.slice(0, chunkSize * 2));
    len += line.length + 1;
    prev = r.n;
  }
  flush(prev);
  return segments;
}

function fromCsv(buffer, opts) {
  const text = buffer.toString('utf8').replace(/^﻿/, '');
  const delimiter = text.split('\n', 1)[0].split('\t').length > text.split('\n', 1)[0].split(',').length ? '\t' : ',';
  const records = parseCsv(text, { delimiter, relax_column_count: true, skip_empty_lines: true, bom: true, max_record_size: 1e6 });
  const rows = records.map((cells, i) => ({ n: i + 1, cells: cells.map((c) => String(c ?? '').trim()) }));
  return { segments: tableSegments(rows, undefined, 1, opts.chunkSize), stats: { rows: Math.max(rows.length - 1, 0) } };
}

function cellText(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if (Array.isArray(v.richText)) return v.richText.map((r) => r.text).join('');
    if ('result' in v) return cellText(v.result); // formula: use the cached result
    if ('text' in v) return cellText(v.text); // hyperlink
    if ('error' in v) return String(v.error);
    if ('sharedFormula' in v) return '';
    return '';
  }
  return String(v);
}

// Streaming reader: large workbooks are parsed row by row instead of loading the whole model
// (the full in-memory model needs >2 GB for a ~30 MB workbook).
// ExcelJS's streaming reader needs the workbook (sheet names), its relationships and the shared
// strings before the worksheets. Excel writes them first, but some generators (including ExcelJS
// itself) put xl/workbook.xml last, which made the reader crash. Such files are repacked in the
// required order; others are streamed untouched.
const XLSX_FIRST = ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml', 'xl/styles.xml'];
export async function normalizeXlsxOrder(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const names = Object.keys(zip.files);
  const firstSheet = names.findIndex((n) => n.startsWith('xl/worksheets/') && n.endsWith('.xml'));
  const late = XLSX_FIRST.some((n) => names.includes(n) && firstSheet >= 0 && names.indexOf(n) > firstSheet);
  if (!late) return buffer;
  const out = new JSZip();
  const ordered = [...XLSX_FIRST.filter((n) => zip.files[n]), ...names.filter((n) => !XLSX_FIRST.includes(n))];
  for (const n of ordered) {
    const f = zip.files[n];
    if (f.dir) continue;
    out.file(n, await f.async('nodebuffer'));
  }
  return out.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 1 } });
}

const XLSX_BLOCK_ROWS = 500;

async function fromXlsx(buffer, opts) {
  buffer = await normalizeXlsxOrder(buffer);
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from(buffer), {
    sharedStrings: 'cache', hyperlinks: 'ignore', styles: 'ignore', worksheets: 'emit', entries: 'emit',
  });
  const segments = [];
  const sheets = [];
  let totalRows = 0;
  let index = 0;
  for await (const ws of reader) {
    index++;
    const name = ws.name || `Sheet ${index}`;
    // Rows are segmented in blocks so a large sheet is never held in memory all at once (peak memory
    // matters on 512 MB hosts). Every block repeats the header row, like every segment does.
    let header = null;
    let block = [];
    let rowCount = 0;
    const flushBlock = () => {
      if (!block.length) return;
      for (const seg of tableSegments([header, ...block], name, 1, opts.chunkSize)) segments.push(seg);
      block = [];
    };
    for await (const row of ws) {
      const values = Array.isArray(row.values) ? row.values : [];
      const cells = [];
      for (let c = 1; c < values.length; c++) cells.push(cellText(values[c]).replace(/\s+/g, ' ').trim());
      if (!cells.some((c) => c !== '')) continue;
      if (!header) {
        header = { n: row.number, cells };
        continue;
      }
      block.push({ n: row.number, cells });
      rowCount++;
      if (block.length >= XLSX_BLOCK_ROWS) flushBlock();
    }
    if (!header) continue;
    if (!rowCount) segments.push(...tableSegments([header], name, 1, opts.chunkSize));
    flushBlock();
    sheets.push(name);
    totalRows += rowCount;
  }
  return { segments, stats: { sheets, rows: totalRows } };
}

// ---------- PPTX: one segment per slide (+ speaker notes) ----------
async function fromPptx(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const slideFiles = Object.keys(zip.files)
    .filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)[1]) - Number(/(\d+)\.xml$/.exec(b)[1]));
  const textOf = (xml) =>
    xml
      .split(/<\/a:p>/)
      .map((p) => [...p.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)].map((m) => decodeEntities(m[1])).join(''))
      .map((s) => s.trim())
      .filter(Boolean)
      .join('\n');
  const segments = [];
  for (const [i, f] of slideFiles.entries()) {
    const n = Number(/(\d+)\.xml$/.exec(f)[1]);
    let text = textOf(await zip.file(f).async('string'));
    const notes = zip.file(`ppt/notesSlides/notesSlide${n}.xml`);
    if (notes) {
      const nt = textOf(await notes.async('string')).replace(/^\d+$/m, '').trim();
      if (nt) text += `\nSpeaker notes: ${nt}`;
    }
    if (text.trim()) segments.push({ text: text.trim(), meta: { slide: i + 1 } });
  }
  return { segments, stats: { slides: slideFiles.length } };
}

const HANDLERS = { pdf: fromPdf, docx: fromDocx, xlsx: fromXlsx, pptx: fromPptx, csv: fromCsv, json: fromJson, md: fromMarkdown, txt: fromText };

/** Returns { segments: [{ text, meta, preChunked? }], stats }. Throws on unreadable files. */
export async function extractSegments(buffer, ext, opts = { chunkSize: 1000 }) {
  const handler = HANDLERS[ext];
  if (!handler) throw new Error(`Unsupported file type: .${ext}`);
  return handler(buffer, opts);
}
