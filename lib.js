// Text handling. Nothing in here rewrites a book's words: snippets are stored
// as start/end positions in the text and always cut straight out of it.

export const MAX = 260;          // longest snippet, in characters
export const MIN = 40;           // shorter pieces are never shown on their own
export const HEAD = '\u0002';    // marks a heading paragraph
export const LB = '\u2028';      // a line break inside a paragraph (verse, addresses)
export const DOUBT = '\u2063';   // invisible mark: this word may have been misread

const ABBR = new Set(('mr mrs ms dr prof st sr jr rev hon gen col capt lt sgt gov sen rep messrs mme mlle ' +
  'vs etc cf eg ie viz al ca c no nos vol vols ch chap p pp fig figs ed eds trans dept inc ltd co corp ' +
  'jan feb mar apr jun jul aug sep sept oct nov dec ' +
  'jne jm jms nt s.o s.t st u lk nr hr pr prl dots mag sünd surn saj saj e.m.a m.a.j vt vrd tlk toim ' +
  'usw bzw z.b d.h').split(' '));

const END = /[.!?…]+["'”’»)\]\u2063]*\s+/gu;
const STARTS = /^[\u2063"'“‘„«(\[—–-]*\s?[\p{Lu}\p{Lt}\p{N}]/u;

/** Split text[from, to) into sentences: [start, end] pairs without outer spaces. */
export function sentences(text, from, to) {
  const p = text.slice(from, to), out = [];
  let s = 0;
  END.lastIndex = 0;
  for (let m; (m = END.exec(p));) {
    const next = m.index + m[0].length;
    if (next >= p.length) break;
    if (!STARTS.test(p.slice(next, next + 12))) continue;
    if (/^\.\s/.test(m[0])) {
      const tok = (/[\p{L}\p{N}.]+$/u.exec(p.slice(Math.max(0, m.index - 24), m.index)) || [''])[0];
      if (ABBR.has(tok.toLowerCase()) || /^\p{Lu}$/u.test(tok) || /^\d{1,2}$/.test(tok) ||
          /^(\p{L}\.)+\p{L}$/u.test(tok)) continue;
    }
    out.push([from + s, from + m.index + m[0].trimEnd().length]);
    s = next;
  }
  if (s < p.length) out.push([from + s, to]);
  return out;
}

const JUNK = /\bISBN\b|©|all rights reserved|https?:\/\/|www\.|\.{4,}|(\. ){4,}/i;
const TERMINAL = /[.!?…:;]["'”’»)\]*]*$/u;

/**
 * Cut a whole book into consecutive pieces. Returns an Int32Array of
 * [start, end, ok] triples; ok = 1 means the piece can be shown as a post.
 * Pieces only ever begin and end at the edge of a sentence.
 */
export function segment(text, loose = false) {
  const segs = [], paras = [];
  for (let i = 0; i <= text.length;) {
    let j = text.indexOf('\n', i); if (j < 0) j = text.length;
    if (j > i) paras.push([i, j, text[i] === HEAD]);
    i = j + 1;
  }
  const add = (s, e) => {
    const t = text.slice(s, e), n = e - s;
    const ok = n >= (loose ? 2 : MIN) && n <= MAX && !t.includes(DOUBT) && /\p{L}{2}/u.test(t) &&
      (loose || ((TERMINAL.test(t) || t.includes(LB)) && !/^\p{Ll}/u.test(t) && !JUNK.test(t)));
    segs.push(s, e, ok ? 1 : 0);
  };
  for (let k = 0; k < paras.length; k++) {
    let [s, e, h] = paras[k];
    if (h) continue;
    if (e - s <= MAX) {
      // Short paragraphs, such as dialogue, travel together while they fit.
      while (!loose && e - s < 140 && paras[k + 1] && !paras[k + 1][2] && paras[k + 1][1] - s <= MAX) e = paras[++k][1];
      add(s, e);
      continue;
    }
    // Longer paragraphs: group whole sentences as evenly as possible.
    let run = [];
    const flush = () => {
      const n = run.length; if (!n) return;
      const cost = Array(n + 1).fill(Infinity), cut = Array(n + 1).fill(0); cost[n] = 0;
      for (let i = n - 1; i >= 0; i--) for (let j = i + 1; j <= n; j++) {
        const len = run[j - 1][1] - run[i][0]; if (len > MAX) break;
        const c = cost[j] + (MAX - len) ** 2 / 1000 + (len < 80 ? 60 : 0) + 1;
        if (c < cost[i]) { cost[i] = c; cut[i] = j; }
      }
      for (let i = 0; i < n; i = cut[i]) add(run[i][0], run[cut[i] - 1][1]);
      run = [];
    };
    for (const x of sentences(text, s, e)) {
      if (x[1] - x[0] > MAX) { flush(); add(x[0], x[1]); } else run.push(x);
    }
    flush();
  }
  return Int32Array.from(segs);
}

/* ---- The .cptext format: plain UTF-8 text with a small heading ---- */

const MAGIC = 'COMMONPLACE TEXT 1';
const KEYS = ['title', 'author', 'source', 'loose'];

export function toCptext(meta, text) {
  const head = KEYS.filter((k) => meta[k]).map((k) => `${k}: ${String(meta[k]).replace(/\s+/g, ' ')}`);
  return [MAGIC, ...head, '---', '', textToEditable(text, meta.pages)].join('\n') + '\n';
}
export function fromCptext(raw) {
  raw = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!raw.startsWith(MAGIC)) return null;
  const at = raw.indexOf('\n---\n'); if (at < 0) return null;
  const meta = {};
  for (const l of raw.slice(0, at).split('\n').slice(1)) {
    const i = l.indexOf(': '); if (i > 0 && KEYS.includes(l.slice(0, i))) meta[l.slice(0, i)] = l.slice(i + 2);
  }
  if (meta.loose) meta.loose = true;
  return { meta, ...editableToText(raw.slice(at + 5)) };
}

/* ---- Page numbers ----
   Kept beside the text as [position, page] pairs, so the text itself stays clean.
   While a book is being read in, a page start travels inside the text as a mark. */

export const mark = (page) => `\u0003${page}\u0004`;
const MARKS = /\u0003([^\u0004]*)\u0004/g;
export const unmark = (t) => t.replace(MARKS, '');

/** Paragraphs that may contain marks -> { text, pages } */
export function settle(paras) {
  const out = []; let wait = '';
  for (let p of paras) {
    const h = p[0] === HEAD ? HEAD : ''; if (h) p = p.slice(1);
    if (!unmark(p).trim()) { wait += (p.match(MARKS) || []).join(''); continue; }
    p = (wait + p).replace(/^((?:\u0003[^\u0004]*\u0004)+)\s+/, '$1').replace(/(\s)((?:\u0003[^\u0004]*\u0004)+)\s+/g, '$1$2')
      .replace(/\s+((?:\u0003[^\u0004]*\u0004)+)$/, '$1');
    out.push(h + p); wait = '';
  }
  const pages = []; let cut = 0;
  const text = out.join('\n').replace(MARKS, (m, page, at) => {
    const pos = at - cut; cut += m.length; page = page.trim();
    if (page) { if (pages.length && pages[pages.length - 1][0] === pos) pages.pop(); pages.push([pos, page]); }
    return '';
  });
  return { text, pages };
}
/** "Page 12", "Pages 12–13" or "" for the text between two positions. */
export function pageLabel(pages, from, to) {
  const at = (pos) => {
    let lo = 0, hi = (pages || []).length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (pages[m][0] <= pos) lo = m + 1; else hi = m; }
    return lo ? pages[lo - 1][1] : '';
  };
  const a = at(from), b = at(to - 1), pdf = /^PDF /.test(a) ? 'PDF page' : 'Page', n = (x) => x.replace(/^PDF /, '');
  if (!a) return '';
  return a === b ? `${pdf} ${n(a)}` : `${pdf}s ${n(a)}–${n(b)}`;
}
/** The chapter heading above a position, for books without page numbers. */
export function chapterAt(text, pos) {
  const i = text.lastIndexOf('\n' + HEAD, pos), s = i >= 0 ? i + 2 : text[0] === HEAD ? 1 : -1;
  if (s < 0) return '';
  const e = text.indexOf('\n', s); return text.slice(s, e < 0 ? undefined : e);
}

/** Stored text <-> text with blank lines between paragraphs, ## before headings and {{page 12}} where a page starts. */
export function textToEditable(text, pages = []) {
  let t = '', from = 0;
  for (const [pos, page] of pages) { t += text.slice(from, pos) + mark(page); from = pos; }
  t += text.slice(from);
  return t.split('\n').map((p) => p[0] === HEAD ? '## ' + p.slice(1).replaceAll(LB, ' ')
    : p.split(LB).map((l) => /^(##|\\)/.test(unmark(l)) ? '\\' + l : l).join('\n')).join('\n\n')
    .replace(MARKS, '{{page $1}}');
}
export function editableToText(t) {
  return settle(t.replace(/\r\n?/g, '\n').replace(/\{\{page([^{}\n]*)\}\}/gi, (_, p) => mark(p.trim())).split(/\n[ \t]*\n\s*/).map((p) => p.trim()).filter(Boolean)
    .map((p) => p.startsWith('## ') ? HEAD + p.slice(3).trim()
      : p.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => l[0] === '\\' ? l.slice(1) : l).join(LB)));
}

export async function textId(text) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...h.slice(0, 10)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
