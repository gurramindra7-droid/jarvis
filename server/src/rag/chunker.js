// Recursive character splitter: tries to break on paragraphs, then lines, then
// sentences, then words, so chunks stay semantically coherent.
const SEPARATORS = ['\n\n', '\n', '. ', ' ', ''];

function split(text, size, seps) {
  if (text.length <= size) return [text];
  const [sep, ...rest] = seps;
  if (sep === '') {
    const out = [];
    for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
    return out;
  }
  const parts = text.split(sep);
  const pieces = [];
  for (const p of parts) {
    const piece = p + sep;
    // push one by one: spreading a huge array into push() overflows the call stack on big files
    if (piece.length > size) for (const sub of split(piece, size, rest)) pieces.push(sub);
    else pieces.push(piece);
  }
  return pieces;
}

export function chunkText(text, { chunkSize = 1000, chunkOverlap = 200 } = {}) {
  const clean = text.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return [];

  const pieces = split(clean, chunkSize, SEPARATORS);
  const chunks = [];
  let current = '';
  for (const piece of pieces) {
    if ((current + piece).length > chunkSize && current) {
      chunks.push(current.trim());
      // carry the tail of the previous chunk forward as overlap
      current = current.slice(-chunkOverlap);
    }
    current += piece;
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.filter((c) => c.length > 20);
}

/**
 * Chunk loader segments without crossing segment boundaries, so every chunk keeps an exact
 * source location (page, sheet + rows, slide, section). Table segments arrive pre-grouped.
 */
export function chunkSegments(segments, opts = {}) {
  const out = [];
  for (const seg of segments) {
    const pieces = seg.preChunked && seg.text.length <= (opts.chunkSize || 1000) * 1.5
      ? [seg.text.trim()]
      : chunkText(seg.text, opts);
    for (const text of pieces) if (text && text.length > 3) out.push({ text, meta: { ...seg.meta } });
  }
  return out;
}

/** Human-readable location label used in prompts and citations. */
export function locationLabel(meta = {}) {
  if (meta.page) return `page ${meta.page}`;
  if (meta.slide) return `slide ${meta.slide}`;
  if (meta.sheet) return `sheet "${meta.sheet}"${meta.rowStart ? `, rows ${meta.rowStart}–${meta.rowEnd}` : ''}`;
  if (meta.rowStart) return `rows ${meta.rowStart}–${meta.rowEnd}`;
  if (meta.section) return `section "${meta.section}"`;
  return '';
}
