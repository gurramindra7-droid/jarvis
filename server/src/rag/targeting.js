// Detects questions about a specific document ("summarise 2027_Syllabus.pdf", "what's in my resume").
// Only documents already in the user's retrieval scope are considered, so a file the user cannot
// read can never be targeted: its name is simply not in the list this function receives.

const SUMMARY_INTENT = /\b(summari[sz]e|summary|summaries|overview|outline|tl;?dr|gist|key points|main points|highlights|describe|what(?:'s| is| are)? (?:in|inside|covered in)|tell me about)\b/i;

// Words too generic to identify a file on their own.
const GENERIC = new Set([
  'file', 'files', 'document', 'documents', 'doc', 'docs', 'copy', 'final', 'draft', 'version', 'new', 'old', 'latest',
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'all', 'part', 'page', 'pages', 'level', 'data', 'report',
  'notes', 'note', 'list', 'info', 'information', 'details', 'summary', 'overview', 'scan', 'scanned', 'image',
  'pdf', 'docx', 'xlsx', 'pptx', 'csv', 'txt', 'json', 'md', 'markdown', 'sheet', 'slides', 'deck',
]);

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
const words = (s) => norm(s).split(/[^a-z0-9]+/).filter(Boolean);

/** Names a user might use for a document: "2027_Syllabus.pdf", "2027_Syllabus", "2027 syllabus". */
function namesOf(doc) {
  const base = String(doc.path || '').split('/').pop();
  const stem = base.replace(/\.[a-z0-9]{1,8}$/i, '');
  const out = new Set();
  for (const n of [base, stem, doc.title]) {
    const v = norm(n).trim();
    if (v.length >= 4) {
      out.add(v);
      out.add(v.replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim());
    }
  }
  return [...out].filter((n) => n.length >= 4);
}

const distinctiveWords = (doc) => {
  const stem = String(doc.path || '').split('/').pop().replace(/\.[a-z0-9]{1,8}$/i, '');
  return [...new Set(words(stem).filter((w) => w.length >= 4 && !GENERIC.has(w) && !/^\d+$/.test(w)))];
};

/**
 * Returns { docs, summary } where docs are scope documents the question explicitly refers to.
 *  - strong match: the question contains the file name (with or without extension / separators)
 *  - weak match: a summary-style question shares a distinctive file-name word with exactly one document
 */
export function findTargetedDocs(question, scopeDocs) {
  const q = norm(question);
  const qSpaced = ` ${q.replace(/[^a-z0-9]+/g, ' ')} `;
  const summary = SUMMARY_INTENT.test(q);
  const strong = scopeDocs.filter((d) => namesOf(d).some((n) => q.includes(n) || qSpaced.includes(` ${n.replace(/[^a-z0-9]+/g, ' ')} `)));
  if (strong.length) return { docs: strong.slice(0, 3), summary, match: 'name' };
  if (!summary) return { docs: [], summary, match: null };
  const qWords = new Set(words(q));
  const weak = scopeDocs.filter((d) => distinctiveWords(d).some((w) => qWords.has(w)));
  return weak.length === 1 ? { docs: weak, summary, match: 'word' } : { docs: [], summary, match: null };
}

/** Picks up to n items spread evenly across a sorted list (beginning, middle and end of a document). */
export function spread(items, n) {
  if (items.length <= n) return items;
  const out = [];
  for (let i = 0; i < n; i++) out.push(items[Math.round((i * (items.length - 1)) / (n - 1 || 1))]);
  return [...new Set(out)];
}
