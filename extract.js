// Turns PDF, EPUB, web pages, plain text and pictures into plain paragraphs.
// Everything runs on this device; no file is sent anywhere.
import { HEAD, LB, DOUBT, fromCptext, mark, unmark, settle } from './lib.js';

const loaded = {};
const script = (src) => loaded[src] ||= new Promise((ok, no) => {
  const s = document.createElement('script'); s.src = src; s.onload = ok;
  s.onerror = () => { delete loaded[src]; no(new Error('Part of the app could not be loaded. Check your connection and try again.')); };
  document.head.append(s);
});
export const zipLib = async () => { await script('vendor/jszip.min.js'); return window.JSZip; };

const ext = (f) => (/\.([a-z0-9]+)$/i.exec(f.name || '') || ['', ''])[1].toLowerCase();
export const baseName = (f) => (f.name || '').replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ').trim();
export const isPicture = (f) => /^image\//.test(f.type) || /^(jpe?g|png|webp|gif|heic|heif|bmp|avif)$/.test(ext(f));

/** Returns {title, author, source, text, loose?, editable?, doubts?} */
export async function extractFile(file, opts) {
  const e = ext(file);
  const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
  const sig = String.fromCharCode(...head);
  let r;
  if (sig.startsWith('%PDF')) r = await fromPdf(file, opts);
  else if (sig.startsWith('PK')) r = await fromEpub(file, opts);
  else if (/^(x?html?)$/.test(e) || file.type === 'text/html') r = await fromHtml(await decode(file));
  else if (/^(txt|text|md|cptext|)$/.test(e) || /^text\//.test(file.type)) {
    const raw = await decode(file), own = fromCptext(raw);
    r = own ? { ...own.meta, text: own.text, pages: own.pages, own: true } : fromPlain(raw);
  } else throw new Error(`This app can’t read .${e} files. Use a PDF, EPUB, web page, text file or picture.`);
  r.title ||= baseName(file); r.author ||= '';
  if (!r.text.trim()) throw new Error('No text was found in this file.');
  return r;
}

async function decode(file) {
  const b = await file.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return new TextDecoder('windows-1252').decode(b); }
}

/* ---------- Web pages and EPUB chapters ---------- */

const BLOCK = new Set(('address article aside blockquote body center dd details div dl dt fieldset figure footer form ' +
  'h1 h2 h3 h4 h5 h6 header hgroup hr li main ol p pre section summary ul').split(' '));
const SKIP = new Set(('script style noscript template svg math nav table figcaption button select textarea input ' +
  'iframe object audio video canvas head rt rp').split(' '));
const SKIP_TYPE = /\b(pagebreak|noteref|footnotes?|endnotes?|rearnotes?|toc|landmarks|page-list|copyright-page|titlepage|cover|index|doc-(noteref|pagebreak|footnotes?|endnotes?|toc|index))\b/;

/** The printed page number an element stands for, if it marks the start of a page. */
function pageMark(n, type, ids) {
  const id = n.getAttribute('id') || n.getAttribute('name') || '', cls = n.getAttribute('class') || '';
  const typed = /\b(doc-)?pagebreak\b/.test(type) || (/\b(page-?num(ber)?|page-?break)\b/i.test(cls) && n.textContent.trim().length < 14);
  const empty = () => !n.textContent.trim(), known = ids?.get(id);
  if (known) return { page: known, only: typed || empty() };
  if (!typed && !(/^(page|pg|p)[_-]?(\d+|[ivxlc]+)$/i.test(id) && empty())) return null;
  for (const x of [n.getAttribute('title'), n.getAttribute('aria-label'), n.textContent, id, n.querySelector('[id]')?.id]) {
    const m = /(\d+|\b[ivxlc]+)\W*$/i.exec((x || '').trim()); if (m) return { page: m[1], only: true };
  }
  return { page: '', only: true };
}

export function domBlocks(root, ids) {
  const out = []; let cur = '';
  const flush = (h) => {
    const t = cur.replace(/[ \t\r\n\f]+/g, ' ').replace(/ ?\u2028 ?/g, LB).replace(/^[\s\u2028]+|[\s\u2028]+$/g, '')
      .replace(/\u2028{2,}/g, LB); // eslint-disable-line
    if (t) out.push((h ? HEAD : '') + (h ? t.replaceAll(LB, ' ') : t));
    cur = '';
  };
  const walk = (n, h) => {
    if (n.nodeType === 3 || n.nodeType === 4) { cur += n.data.replace(/[\u00AD\u2063\u2028\u2029\uFEFF]/g, ''); return; }
    if (n.nodeType !== 1) return;
    const tag = n.localName.toLowerCase();
    if (SKIP.has(tag) || n.hasAttribute('hidden')) return;
    const type = `${n.getAttribute('epub:type') || ''} ${n.getAttribute('role') || ''}`;
    const pg = pageMark(n, type, ids);
    if (pg) { if (pg.page) cur += mark(pg.page); if (pg.only) return; }
    if (type.trim() && SKIP_TYPE.test(type)) return;
    if (tag === 'sup' && /^[\s\d*†‡§\[\]]*$/.test(n.textContent)) return;
    if (tag === 'br') { cur += LB; return; }
    const block = BLOCK.has(tag), head = h || /^h[1-6]$/.test(tag);
    if (block) flush(h);
    for (const c of n.childNodes) walk(c, head);
    if (block) flush(head);
  };
  walk(root, false); flush(false);
  return out;
}

async function fromHtml(raw) {
  await script('vendor/Readability.js');
  const doc = new DOMParser().parseFromString(raw, 'text/html');
  const art = new window.Readability(doc.cloneNode(true), { keepClasses: false }).parse();
  const body = art ? new DOMParser().parseFromString(art.content, 'text/html').body : doc.body;
  return { title: art?.title || doc.title, author: art?.byline || art?.siteName || '', source: 'web page', ...settle(domBlocks(body)), editable: true };
}
/** Pasted text: uses the page's own paragraphs when the clipboard has them. */
export function fromPaste(html, plain) {
  if (html) {
    const r = settle(domBlocks(new DOMParser().parseFromString(html, 'text/html').body));
    if (r.text) return r;
  }
  return fromPlain(plain);
}

async function fromEpub(file, { progress }) {
  const JSZip = await zipLib(), zip = await JSZip.loadAsync(file).catch(() => { throw new Error('This file is damaged and could not be opened.'); });
  const read = (p) => zip.file(p)?.async('string');
  const xml = (s) => new DOMParser().parseFromString(s, 'application/xml');
  const el = (d, n) => [...d.getElementsByTagNameNS('*', n)];
  const cont = await read('META-INF/container.xml');
  if (!cont) throw new Error('This isn’t an EPUB book.');
  const opfPath = el(xml(cont), 'rootfile')[0].getAttribute('full-path');
  const opf = xml(await read(opfPath));
  const resolve = (h) => decodeURIComponent(new URL(h, 'http://x/' + opfPath).pathname.slice(1));
  const items = new Map(el(opf, 'item').map((i) => [i.getAttribute('id'), i]));
  const locked = await read('META-INF/encryption.xml') || '';
  const listed = await pageList([...items.values()], read, resolve, el);
  const out = [], spine = el(opf, 'itemref');
  for (let i = 0; i < spine.length; i++) {
    progress?.(`Reading chapter ${i + 1} of ${spine.length}`);
    const it = items.get(spine[i].getAttribute('idref'));
    if (!it || spine[i].getAttribute('linear') === 'no' || /\bnav\b/.test(it.getAttribute('properties') || '')) continue;
    const path = resolve(it.getAttribute('href'));
    if (locked.includes(path)) throw new Error('This book is copy-protected, so its text can’t be read.');
    const src = await read(path); if (!src) continue;
    let d = new DOMParser().parseFromString(src, 'application/xhtml+xml');
    if (d.getElementsByTagName('parsererror').length || !el(d, 'body').length) d = new DOMParser().parseFromString(src, 'text/html');
    const b = domBlocks(el(d, 'body')[0], listed.get(path));
    if (listed.get(path)?.has('')) b.unshift(mark(listed.get(path).get('')));
    const joined = unmark(b.join(' '));
    if (joined.length < 6000 && /all rights reserved|\bISBN\b|copyright ©|© ?\d{4}/i.test(joined)) continue;
    out.push(...b);
  }
  return { title: el(opf, 'title')[0]?.textContent.trim(), author: el(opf, 'creator').map((c) => c.textContent.trim()).slice(0, 2).join(', '),
    source: 'epub', ...settle(trimGutenberg(out)) };
}

/** Page numbers of the printed edition, from the book's own page list: file -> (id -> page). */
async function pageList(items, read, resolve, el) {
  const out = new Map();
  const add = (file, href, page) => {
    if (!href || !page) return;
    const u = new URL(href, 'http://x/' + file), path = decodeURIComponent(u.pathname.slice(1));
    if (!out.has(path)) out.set(path, new Map());
    out.get(path).set(decodeURIComponent(u.hash.slice(1)), page.trim());
  };
  for (const it of items) {
    const nav = /\bnav\b/.test(it.getAttribute('properties') || ''), ncx = /ncx/.test(it.getAttribute('media-type') || '');
    if ((!nav && !ncx) || out.size) continue;
    const file = resolve(it.getAttribute('href')), src = await read(file); if (!src) continue;
    const d = new DOMParser().parseFromString(src, 'application/xml');
    if (nav) for (const n of el(d, 'nav')) {
      if (/page-list/.test(n.getAttribute('epub:type') || '') || n.getAttribute('role') === 'doc-pagelist') for (const a of el(n, 'a')) add(file, a.getAttribute('href'), a.textContent);
    }
    else for (const t of el(d, 'pageTarget')) add(file, el(t, 'content')[0]?.getAttribute('src'), el(t, 'text')[0]?.textContent || t.getAttribute('value'));
  }
  return out;
}

function trimGutenberg(b) {
  const s = b.findIndex((x) => /\*\*\* ?START OF (THE|THIS) PROJECT GUTENBERG/i.test(x));
  const e = b.findIndex((x) => /\*\*\* ?END OF (THE|THIS) PROJECT GUTENBERG/i.test(x));
  return b.slice(s < 0 ? 0 : s + 1, e < 0 ? undefined : e);
}

export function fromPlain(raw) {
  raw = raw.replace(/\r\n?/g, '\n').replace(/[\u00AD\u2063\u2028\u2029\uFEFF]/g, '');
  const paras = raw.split(/\n[ \t]*\n\s*?(?=\S|[ \t]+\S)/);
  const long = raw.split('\n').filter((l) => l.trim()).map((l) => l.length).sort((a, b) => a - b);
  const q = long[Math.floor(long.length * .9)] || 0;
  let out;
  if (paras.length < 3 && q > 100) out = raw.split('\n');           // one paragraph per line
  else out = paras.map((p) => {
    const lines = p.split('\n').map((l) => l.trim()).filter(Boolean);
    // Lines filled to the same width are one paragraph; ragged ones are verse.
    const full = lines.slice(0, -1);
    const wrapped = q >= 50 && q <= 100 && full.every((l) => l.length > q * .72);
    if (!wrapped) return lines.join(LB);
    return lines.reduce((a, l) => a + (/[—-]$/.test(a) ? '' : ' ') + l);
  });
  out = out.map((p) => p.replace(/[ \t]+/g, ' ').trim()).filter(Boolean);
  return { source: 'text', ...settle(trimGutenberg(out)), editable: raw.length < 40000 };
}

/* ---------- PDF ---------- */

const mode = (pairs) => {
  const m = new Map(); let best, n = -1;
  for (const [v, w] of pairs) { const t = (m.get(v) || 0) + w; m.set(v, t); if (t > n) { n = t; best = v; } }
  return best;
};
const letters = (t) => (t.match(/\p{L}/gu) || []).length;

/** Put a word that was split at a line end back together, using the book's own spelling. */
export function joinLines(lines) {
  const words = new Set(), all = lines.map((l) => l.text).join('\n');
  for (const w of all.matchAll(/(?<![\p{L}-])[\p{L}]+(?:-[\p{L}]+)*(?![\p{L}-])/gu)) words.add(w[0].toLowerCase());
  return (a, b) => {
    const m = /([\p{L}]+(?:-[\p{L}]+)*)[-\u00AD\u2010]$/u.exec(a), n = /^([\p{L}]+(?:-[\p{L}]+)*)/u.exec(b);
    if (!m || !n) return /[—–]$/.test(a) ? a + b : a + ' ' + b;
    const x = m[1].toLowerCase(), y = n[1].toLowerCase(), stem = a.slice(0, -1);
    const solid = words.has(x + y), dashed = words.has(x + '-' + y);
    if (solid && !dashed) return stem + b;
    if (dashed && !solid) return a + b;
    // Not settled by the book itself: mark the word, so its sentence is never a post.
    return stem.slice(0, stem.length - m[1].length) + DOUBT + m[1] + b;
  };
}

/**
 * Page numbers as printed in the book. `found` holds the numbers seen at the edge of each
 * page; one is trusted only if a page close by continues the count. Pages without a
 * number of their own (chapter openings, plates) are counted from the nearest one.
 */
export function printedPages(found, count) {
  const sure = [];
  for (let n = 1; n <= count; n++) {
    let best = 0, page;
    for (const v of found[n] || []) {
      let k = 0; for (let m = n - 6; m <= n + 6; m++) if (m !== n && found[m]?.includes(v + m - n)) k++;
      if (k > best) { best = k; page = v; }
    }
    if (best) sure.push([n, page]);
  }
  if (sure.length < Math.max(2, count * .15)) return null;
  const out = {};
  for (let n = 1; n <= count; n++) {
    const [m, v] = sure.reduce((a, b) => (Math.abs(b[0] - n) < Math.abs(a[0] - n) ? b : a));
    if (v + n - m > 0) out[n] = String(v + n - m);
  }
  return out;
}
const numbers = (t) => (t.match(/(?<![\p{L}\d.,])\d{1,4}(?![\p{L}\d]|[.,]\d)/gu) || []).map(Number);

/** lines: {text, x0, x1, y (down the page), size, page} in reading order -> paragraphs */
export function pdfParagraphs(lines, heights, labels) {
  const body = mode(lines.map((l) => [Math.round(l.size * 2) / 2, l.text.length])) || 10;
  const byPage = new Map();
  for (const l of lines) { if (!byPage.has(l.page)) byPage.set(l.page, []); byPage.get(l.page).push(l); }

  // Page numbers and running headers: the same line in the same place on several pages.
  const norm = (t) => t.toLowerCase().replace(/\d+|\b[ivxlc]+\b/g, '#').replace(/\s+/g, ' ').trim();
  const edge = new Map(), found = {};
  for (const [, ls] of byPage) {
    const s = [...ls].sort((a, b) => a.y - b.y);
    const tops = s.slice(0, 2), bots = s.slice(-2);
    for (const l of new Set([...tops, ...bots])) {
      const h = heights[l.page], zone = l.y < h * .14 ? 't' : l.y > h * .86 ? 'b' : ''; if (!zone) continue;
      (found[l.page] ||= []).push(...numbers(l.text));
      l.edge = zone + norm(l.text); edge.set(l.edge, (edge.get(l.edge) || 0) + 1);
    }
  }
  let kept = lines.filter((l) => {
    if (!l.edge) return true;
    const t = l.edge.slice(1);
    return !(/^[\W_]*#?[\W_]*$/.test(t) || edge.get(l.edge) >= 3);
  });
  // Footnotes: small print at the foot of a page.
  for (const [p, ls] of byPage) {
    const s = ls.filter((l) => kept.includes(l)).sort((a, b) => b.y - a.y), h = heights[p];
    for (const l of s) { if (l.size < body * .9 && l.y > h * .5) l.foot = true; else break; }
  }
  kept = kept.filter((l) => !l.foot);

  const left = new Map(), right = new Map(), lead = mode(kept.slice(1).map((l, i) => [Math.round(l.y - kept[i].y), l.y > kept[i].y ? 1 : 0])) || body * 1.2;
  for (const [p, ls] of byPage) {
    const b = ls.filter((l) => !l.foot && Math.abs(l.size - body) < body * .12);
    left.set(p, mode(b.map((l) => [Math.round(l.x0 / 2) * 2, 1])) ?? 0);
    right.set(p, mode(b.map((l) => [Math.round(l.x1 / 4) * 4, l.x1])) ?? 0);
  }
  const own = printedPages(found, Object.keys(heights).length);
  const pageOf = (n) => (own ? own[n] || '' : labels?.[n - 1] || `PDF ${n}`);
  const join = joinLines(kept), out = [];
  let cur = null;
  const flush = () => { if (cur) {
    let t = '', from = 0;
    for (const [pos, p] of cur.marks) { t += cur.text.slice(from, pos) + mark(p); from = pos; }
    out.push((cur.head ? HEAD : '') + t + cur.text.slice(from));
  } cur = null; };
  for (let i = 0; i < kept.length; i++) {
    const l = kept[i], p = kept[i - 1];
    const head = l.size > body * 1.15 || (l.bold && l.text.length < 80 && !/[.,;]$/.test(l.text));
    let brk = !cur || cur.head !== head;
    if (!brk && p) {
      const indent = l.x0 - left.get(l.page), pin = p.x0 - left.get(p.page), em = body;
      const short = p.x1 < right.get(p.page) - em * 2;
      const ended = /[.!?…:]["'”’»)\]]*$/.test(p.text);
      if (l.page === p.page && l.y > p.y) {
        if (l.y - p.y > lead * 1.45) brk = true;
        else if (indent > em * .7 && indent < em * 5 && Math.abs(indent - pin) > em * .5) brk = true;
        else if (short && ended) brk = true;
      } else if ((indent > em * .7 && indent < em * 5 && ended) || (short && ended)) brk = true;
    }
    if (brk) { flush(); cur = { head, text: l.text, marks: [] }; } else cur.text = join(cur.text, l.text);
    if (!p || p.page !== l.page) cur.marks.push([cur.text.length - l.text.length, pageOf(l.page) || ' ']);
  }
  flush();
  return out;
}

async function fromPdf(file, { progress, lang, signal }) {
  const pdfjs = await import('./vendor/pdf.js');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('vendor/pdf.worker.js', document.baseURI).href;
  let doc;
  try { doc = await pdfjs.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false }).promise; }
  catch (e) { throw new Error(e.name === 'PasswordException' ? 'This PDF is locked with a password.' : 'This PDF could not be opened.'); }
  const info = (await doc.getMetadata().catch(() => null))?.info || {};
  const lines = [], heights = {}; let chars = 0;
  for (let n = 1; n <= doc.numPages; n++) {
    if (signal?.aborted) throw new Error('Cancelled');
    if (n % 5 === 1) progress?.(`Reading page ${n} of ${doc.numPages}`);
    const page = await doc.getPage(n), vp = page.getViewport({ scale: 1 });
    heights[n] = vp.height;
    const got = pdfLines((await page.getTextContent()).items, vp, n);
    for (const l of got) chars += letters(l.text);
    lines.push(...got); page.cleanup();
  }
  const title = /^(untitled|microsoft word)/i.test(info.Title || '') || /\.(docx?|indd|qxd|tex|pdf)$/i.test(info.Title || '') ? '' : (info.Title || '').trim();
  const meta = { title, author: (info.Author || '').trim(), source: 'pdf' };
  if (chars / doc.numPages > 40) {
    let labels = await doc.getPageLabels().catch(() => null);
    if (labels?.every((x, i) => !x || x === String(i + 1))) labels = null;   // these only repeat the PDF's own count
    return { ...meta, ...settle(pdfParagraphs(lines, heights, labels)) };
  }

  // No text inside: the pages are pictures, so they have to be recognised.
  const ocr = await startOcr(lang), read = [], found = {}, doubts = [];
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      if (signal?.aborted) throw new Error('Cancelled');
      progress?.(`This PDF is scanned. Recognising page ${n} of ${doc.numPages}`);
      const page = await doc.getPage(n), one = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: Math.min(3, 2200 / Math.max(one.width, one.height)) });
      const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      const r = await ocr.read(c); read.push(r.paras); found[n] = r.edges.flatMap(numbers); doubts.push(...r.doubts); c.width = 0; page.cleanup();
    }
  } finally { ocr.stop(); }
  const own = printedPages(found, doc.numPages);
  const { text, pages } = settle(read.flatMap((ps, i) => [mark(own ? own[i + 1] || ' ' : `PDF ${i + 1}`), ...ps]));
  return { ...meta, source: 'scanned pdf', text, pages, doubts, editable: text.length < 40000 };
}

function pdfLines(items, vp, page) {
  const out = []; let l = null;
  const push = () => { if (l) { l.text = l.text.replace(/[ \t]+/g, ' ').trim(); if (l.text) out.push(l); } l = null; };
  for (const it of items) {
    if (it.str === undefined) continue;
    const [a, b, , , x, y0] = it.transform, size = Math.hypot(a, b) || it.height, y = vp.height - y0;
    if (Math.abs(b) > Math.abs(a)) continue;                       // sideways text
    const s = it.str.replace(/[\u2063\u2028\u2029]/g, '').replace(/\u00AD$/, '-').replace(/\u00AD/g, '');
    if (l && s.trim()) {
      const small = size < l.size * .8, raised = small && y < l.y - l.size * .15 && y > l.y - l.size;
      if (raised && /^[\d*†‡,\s]+$/.test(s) && x >= l.x1 - 2) { l.x1 = x + it.width; continue; } // footnote number
      const same = Math.abs(y - l.y) < Math.max(size, l.size) * .45 && x > l.x1 - l.size * 2;
      if (!same) push();
      else if (x - l.x1 > Math.min(size, l.size) * .18 && !/\s$/.test(l.text) && !/^\s/.test(s)) l.text += ' ';
    }
    if (s.trim()) {
      if (!l) l = { text: '', x0: x, x1: x, y, size, page };
      if (size > l.size) { l.size = size; l.y = y; }
      l.text += s; l.x1 = Math.max(l.x1, x + it.width);
    } else if (l && s && !/\s$/.test(l.text)) l.text += ' ';
    if (it.hasEOL) push();
  }
  push();
  // A large first letter set apart from its line belongs to the next line.
  for (let i = 0; i < out.length - 1; i++) {
    const d = out[i], n = out[i + 1];
    if (/^\p{Lu}$/u.test(d.text) && d.size > n.size * 1.6 && n.x0 > d.x0) { n.text = d.text + n.text; n.x0 = d.x0; out.splice(i, 1); }
  }
  return out;
}

/* ---------- Pictures of text ---------- */

export async function startOcr(lang = 'eng') {
  await script('vendor/tesseract.min.js');
  const at = (p) => new URL('vendor/' + p, document.baseURI).href;
  const w = await window.Tesseract.createWorker(lang.split('+'), 1, {
    workerPath: at('tesseract.worker.js'), corePath: at('tesseract-core-simd-lstm.wasm.js'),
    langPath: at('').replace(/\/$/, ''), workerBlobURL: false, gzip: true });
  return {
    async read(canvas, checked) { // checked: a person will compare the result with the picture
      const { data } = await w.recognize(canvas, {}, { blocks: true });
      const paras = [], doubts = [], lines = [];
      for (const b of data.blocks || []) for (const p of b.paragraphs) {
        const ls = p.lines.map((ln) => ({ text: ln.words.map((x) => {
          if (x.confidence < 80 && /[\p{L}\p{N}]/u.test(x.text)) { doubts.push(x.text); return DOUBT + x.text; }
          return x.text;
        }).join(' ').trim() })).filter((x) => x.text);
        if (ls.length) { lines.push(...ls); paras.push(ls); }
      }
      // A first or last line holding nothing but a number is the page number, not part of the text.
      const edges = [lines[0], lines[lines.length - 1]].map((l) => (l ? l.text.replaceAll(DOUBT, '') : ''));
      const alone = (l) => l && /^\W*\d{1,4}\W*$/.test(l.text);
      let number = '';
      for (const [ls, i] of [[paras[0], 0], [paras[paras.length - 1], -1]]) if (!number && alone(ls?.at(i))) number = ls.splice(i, 1)[0].text;
      const join = joinLines(lines);
      const out = [];
      for (const t of paras.filter((ls) => ls.length).map((ls) => ls.map((x) => x.text).reduce((a, b) => join(a, b)))) {
        const p = out[out.length - 1]; // a slightly tilted page can break a paragraph in two
        if (checked && p && !/[.!?:;…]["'”’»)\]]*$/.test(p) && /^\u2063?\p{Ll}/u.test(t)) out[out.length - 1] = join(p, t); else out.push(t);
      }
      return { paras: out, doubts, edges, number };
    },
    stop: () => w.terminate(),
  };
}

export async function toCanvas(file, max) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url;
    await img.decode().catch(() => { throw new Error(`${file.name || 'This picture'} could not be opened.`); });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally { URL.revokeObjectURL(url); }
}

export async function fromPictures(files, { progress, lang }) {
  progress?.('Getting text recognition ready');
  const ocr = await startOcr(lang), paras = [], doubts = []; let page = '';
  try {
    for (let i = 0; i < files.length; i++) {
      progress?.(files.length > 1 ? `Reading picture ${i + 1} of ${files.length}` : 'Reading the picture');
      const r = await ocr.read(await toCanvas(files[i], 2600), true);
      const ps = r.paras, got = numbers(r.number.replaceAll(DOUBT, ''))[0];
      page = got ? String(got) : page && String(+page + 1);
      paras.push(mark(page || (i ? '?' : ' ')), ...ps); doubts.push(...r.doubts);
    }
  } finally { ocr.stop(); }
  const { text, pages } = settle(paras);
  if (!text) throw new Error('No text was found in this picture.');
  return { title: '', author: '', source: 'picture', text, pages, doubts, loose: true, editable: true };
}
