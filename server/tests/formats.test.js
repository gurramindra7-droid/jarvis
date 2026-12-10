import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractSegments } from '../src/rag/loader.js';
import { chunkSegments, locationLabel } from '../src/rag/chunker.js';
import { validateContent, safeRelativePath } from '../src/services/fileTypes.js';
import { makePdf, makeDocx, makeXlsx, makePptx } from './fixtures.js';

const chunksOf = async (buf, ext) => chunkSegments((await extractSegments(buf, ext, { chunkSize: 1000 })).segments, { chunkSize: 1000, chunkOverlap: 200 });

describe('document parsers keep source locations', () => {
  it('PDF: one segment per page with page numbers', async () => {
    const buf = makePdf(['First page about onboarding.', 'Second page: the leave policy allows 24 days.']);
    await validateContent(buf, 'pdf');
    const { segments, stats } = await extractSegments(buf, 'pdf');
    assert.equal(stats.pages, 2);
    assert.deepEqual(segments.map((s) => s.meta.page), [1, 2]);
    assert.match(segments[1].text, /24 days/);
  });

  it('DOCX: sections from headings', async () => {
    const buf = await makeDocx([['Leave policy', 'Employees get 24 days of paid leave.'], ['Travel', 'Hotels are capped at 4000 rupees.']]);
    await validateContent(buf, 'docx');
    const chunks = await chunksOf(buf, 'docx');
    const travel = chunks.find((c) => /4000/.test(c.text));
    assert.equal(travel.meta.section, 'Travel');
    assert.equal(locationLabel(travel.meta), 'section "Travel"');
  });

  it('XLSX: each worksheet, header names attached to row values, row ranges', async () => {
    const buf = await makeXlsx({
      Q3: [['Region', 'Revenue', 'Owner'], ['South', 1200, 'Asha'], ['North', 900, 'Ravi']],
      Q4: [['Region', 'Revenue'], ['East', 1500]],
    });
    await validateContent(buf, 'xlsx');
    const { segments, stats } = await extractSegments(buf, 'xlsx', { chunkSize: 1000 });
    assert.deepEqual(stats.sheets, ['Q3', 'Q4']);
    const q3 = segments.find((s) => s.meta.sheet === 'Q3');
    assert.match(q3.text, /Row 2: Region: South; Revenue: 1200; Owner: Asha/);
    assert.equal(q3.meta.rowStart, 2);
    assert.equal(q3.meta.rowEnd, 3);
    assert.equal(locationLabel(q3.meta), 'sheet "Q3", rows 2–3');
  });

  it('CSV: header + rows, large tables split into row ranges that repeat the columns', async () => {
    const rows = ['id,name,city', ...Array.from({ length: 120 }, (_, i) => `${i + 1},Person ${i + 1},City ${i % 7}`)];
    const buf = Buffer.from(rows.join('\n'));
    await validateContent(buf, 'csv');
    const chunks = await chunksOf(buf, 'csv');
    assert.ok(chunks.length > 2);
    assert.ok(chunks.every((c) => c.text.startsWith('Columns: id, name, city')));
    assert.equal(chunks[0].meta.rowStart, 2);
    assert.ok(chunks.at(-1).meta.rowEnd === 121);
  });

  it('PPTX: slide numbers', async () => {
    const buf = await makePptx([['Kickoff', 'Agenda for the year'], ['Revenue target', 'We aim for 20% growth']]);
    await validateContent(buf, 'pptx');
    const { segments, stats } = await extractSegments(buf, 'pptx');
    assert.equal(stats.slides, 2);
    assert.equal(segments[1].meta.slide, 2);
    assert.match(segments[1].text, /20% growth/);
  });

  it('JSON: keys stay attached to values', async () => {
    const buf = Buffer.from(JSON.stringify({ company: { name: 'Acme', offices: [{ city: 'Pune', staff: 40 }] } }));
    await validateContent(buf, 'json');
    const { segments } = await extractSegments(buf, 'json');
    assert.match(segments[0].text, /company\.offices\[0\]\.city: Pune/);
  });

  it('Markdown and text', async () => {
    const md = await chunksOf(Buffer.from('# Intro\nHello there, this is the intro.\n\n## Benefits\nHealth insurance covers family members.'), 'md');
    assert.equal(md.find((c) => /insurance/.test(c.text)).meta.section, 'Benefits');
    const t = await chunksOf(Buffer.from('Plain text document with enough words to be a chunk.'), 'txt');
    assert.equal(t.length, 1);
  });

  it('content validation rejects disguised and malformed files', async () => {
    await assert.rejects(validateContent(Buffer.from('hello'), 'pdf'), /PDF/);
    await assert.rejects(validateContent(Buffer.from('PK\u0003\u0004 not really a zip'), 'docx'), /docx/);
    await assert.rejects(validateContent(await makeXlsx({ a: [[1]] }), 'docx'), /docx/, 'an xlsx renamed to .docx is rejected');
    await assert.rejects(validateContent(Buffer.from('{bad json'), 'json'), /JSON/);
    await assert.rejects(validateContent(Buffer.from([0xff, 0xfe, 0x00]), 'txt'));
    await assert.rejects(validateContent(Buffer.from('x'), 'exe'), /Unsupported/);
  });

  it('relative paths are sanitized', () => {
    assert.equal(safeRelativePath('../../etc/passwd.txt'), 'etc/passwd.txt');
    assert.equal(safeRelativePath('HR\\policies\\leave.pdf'), 'HR/policies/leave.pdf');
    assert.equal(safeRelativePath('a/./b/../c.txt'), 'a/b/c.txt');
    assert.equal(safeRelativePath('../..'), null);
  });
});
