import * as db from './db.js';
import { segment, textId, toCptext, fromCptext, textToEditable, editableToText, pageLabel, chapterAt, HEAD, LB, DOUBT } from './lib.js';
import { extractFile, fromPaste, fromPictures, isPicture, baseName, toCanvas, zipLib } from './extract.js';

const $ = (id) => document.getElementById(id);
const DAY = 864e5, HIDDEN = -1, IMG = 'images';
const OLD_SHARE = 0.2;            // while new posts remain, about 1 in 5 may be an old one
const COLORS = ['#2F6B4F', '#8A3B2E', '#2C5478', '#B07A1E', '#6A4A7D', '#3E7C86', '#94476A', '#5C6B2C'];

/* ---------- State ---------- */

let books = new Map(), images = new Map(), seen = new Map(), days = 15;
const texts = new Map(), segs = new Map();

const textOf = async (id) => {
  if (!texts.has(id)) texts.set(id, db.get('texts', id));
  return texts.get(id);
};
const segsOf = async (id) => {
  if (!segs.has(id)) segs.set(id, db.get('segs', id));
  return segs.get(id);
};
const seenOf = (id) => { if (!seen.has(id)) seen.set(id, new Map()); return seen.get(id); };

const dirty = new Set(); let flushTimer;
function markSeen(id, key, when = Date.now()) {
  const m = seenOf(id);
  if (m.get(key) === HIDDEN && when !== null) return;
  if (when === null) m.delete(key); else m.set(key, when);
  dirty.add(id); clearTimeout(flushTimer); flushTimer = setTimeout(flushSeen, 300);
}
function flushSeen() {
  clearTimeout(flushTimer);
  for (const id of dirty) db.put('seen', id, seenOf(id)).catch(() => {});
  dirty.clear();
}

/* ---------- Choosing posts ---------- */

const status = (m, key, now) => {
  const t = m.get(key);
  if (t === undefined) return 'fresh';
  if (t === HIDDEN) return '';
  return now - t >= days * DAY ? 'old' : '';
};
const takeRandom = (a) => { const i = Math.floor(Math.random() * a.length), v = a[i]; a[i] = a[a.length - 1]; a.pop(); return v; };
const pickFrom = (p) => takeRandom(p.old.length && (!p.fresh.length || Math.random() < OLD_SHARE) ? p.old : p.fresh);

/** Deck of posts for one feed. `all` ignores the waiting time (on request only). */
async function textDeck(everything) {
  const now = Date.now(), pools = [];
  for (const b of books.values()) {
    if (!b.on) continue;
    const g = await segsOf(b.id); if (!g) continue;
    const m = seenOf(b.id), p = { b, fresh: [], old: [] };
    for (let i = 0; i < g.length; i += 3) {
      if (!g[i + 2]) continue;
      const s = status(m, g[i], now) || (everything && m.get(g[i]) !== HIDDEN ? 'fresh' : '');
      if (s) p[s].push(i);
    }
    pools.push(p);
  }
  let last;
  return () => {
    let open = pools.filter((p) => p.fresh.length + p.old.length);
    if (!open.length) return null;
    // Long books come up more often, but don't drown out short texts.
    if (open.length > 1) open = open.filter((p) => p !== last);
    const w = open.map((p) => Math.sqrt(p.fresh.length + p.old.length));
    let r = Math.random() * w.reduce((a, x) => a + x, 0), k = 0;
    while (k < open.length - 1 && (r -= w[k]) > 0) k++;
    last = open[k];
    return { b: last.b, i: pickFrom(last) };
  };
}
async function imageDeck(everything) {
  const now = Date.now(), m = seenOf(IMG), p = { fresh: [], old: [] };
  for (const im of images.values()) {
    const s = status(m, im.id, now) || (everything && m.get(im.id) !== HIDDEN ? 'fresh' : '');
    if (s) p[s].push(im);
  }
  return () => (p.fresh.length + p.old.length ? pickFrom(p) : null);
}
function nextReturn(kind) {
  let t = Infinity;
  const look = (m, ok) => m.forEach((v, k) => { if (v !== HIDDEN && ok(k)) t = Math.min(t, v); });
  if (kind === 'image') look(seenOf(IMG), (k) => images.has(k));
  else for (const b of books.values()) if (b.on) look(seenOf(b.id), () => true);
  return new Date((t === Infinity ? Date.now() : t) + days * DAY);
}

/* ---------- Small helpers ---------- */

const make = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k != null)); return n;
};
const icon = (d) => { const t = document.createElement('template'); t.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`; return t.content.firstChild; };
const plural = (n, one, many) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
const colorOf = (id) => COLORS[parseInt(id.slice(0, 6), 16) % COLORS.length];
const spine = (id) => { const s = make('span', { className: 'spine' }); s.style.setProperty('--c', colorOf(id)); return s; };
const names = (a, b) => make('div', { className: 'names' }, make('b', { textContent: a }), b ? make('span', { textContent: b }) : null);

/** Shows a piece of the book exactly as stored. */
function words(box, s) {
  for (const p of s.split('\n')) {
    if (!p) continue;
    const el = make('p');
    if (p[0] === HEAD) el.append(make('b', { textContent: p.slice(1) }));
    else p.replaceAll(DOUBT, '').split(LB).forEach((l, i) => { if (i) el.append(document.createElement('br')); el.append(l); });
    box.append(el);
  }
}
let toastTimer;
function toast(msg, action, fn) {
  const t = $('toast'); t.replaceChildren(make('span', { textContent: msg }));
  if (action) t.append(make('button', { textContent: action, onclick: () => { t.hidden = true; fn(); } }));
  t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, action ? 6000 : 4500);
}

/* ---------- Feeds ---------- */

class Feed {
  constructor(kind) {
    this.kind = kind; this.el = $(kind); this.run = 0;
    // A post counts as seen once most of it has been on screen for a moment.
    this.timers = new Map();
    this.watch = new IntersectionObserver((es) => es.forEach((e) => {
      const n = e.target, on = e.isIntersecting && (e.intersectionRatio >= .6 || e.intersectionRect.height > this.el.clientHeight * .5);
      if (!on) { clearTimeout(this.timers.get(n)); this.timers.delete(n); }
      else if (!this.timers.has(n)) this.timers.set(n, setTimeout(() => { this.watch.unobserve(n); n.onSeen(); }, 350));
    }), { root: this.el, threshold: [0, .2, .4, .6, .8, 1] });
    // Pictures are loaded shortly before they appear and dropped once far away.
    this.near = new IntersectionObserver((es) => es.forEach((e) => e.target.near(e.isIntersecting)), { root: this.el, rootMargin: '250% 0px' });
    this.el.addEventListener('scroll', () => { if (this.short()) this.fill(); }, { passive: true });
  }
  /** Fewer than three screens of posts left below. */
  short() { return this.el.scrollHeight - this.el.scrollTop < this.el.clientHeight * 4; }
  async rebuild(everything = false) {
    const run = ++this.run;
    this.watch.disconnect(); this.near.disconnect();
    this.timers.forEach(clearTimeout); this.timers.clear();
    this.el.querySelectorAll('.image-post').forEach((n) => n.near?.(false));
    const next = await (this.kind === 'text' ? textDeck : imageDeck)(everything);
    if (run !== this.run) return;
    this.next = next; this.done = false; this.filling = false; this.el.replaceChildren(); this.el.scrollTop = 0;
    this.tail = make('div'); this.tail.style.height = '1px'; this.el.append(this.tail);
    await this.fill();
  }
  async fill() {
    if (this.filling || this.done) return;
    this.filling = true; const run = this.run;
    do {
      for (let i = 0; i < 6; i++) {
        const x = this.next();
        if (!x) { this.done = true; this.tail.replaceWith(this.note()); break; }
        const n = this.kind === 'text' ? await textPost(x) : imagePost(x, this);
        if (run !== this.run) return;
        this.tail.before(n); this.watch.observe(n);
      }
    } while (!this.done && !this.el.hidden && this.short());
    this.filling = false;
  }
  note() {
    const text = this.kind === 'text', any = text ? [...books.values()].some((b) => b.on) : images.size;
    const add = make('button', { className: 'main', textContent: text ? 'Add text' : 'Add images', onclick: text ? openAdder : () => $('pictures').click() });
    if (!any) {
      const off = text && books.size;
      return make('div', { className: 'note' }, make('h2', { textContent: off ? 'All your texts are switched off' : text ? 'No texts yet' : 'No images yet' }),
        make('p', { textContent: off ? 'Switch one on in the library to see posts from it.' : text ? 'Add a book, an article or a photo of a page. Posts are cut from it word for word.' : 'Add paintings and photos you have saved on your phone.' }),
        off ? make('button', { className: 'main', textContent: 'Open library', onclick: openLibrary }) : add);
    }
    const d = nextReturn(this.kind), what = text ? 'texts' : 'images';
    const when = d > Date.now() ? `on ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}` : 'the next time you open the app';
    return make('div', { className: 'note' }, make('h2', { textContent: `You’ve reached the end of your ${what}` }),
      make('p', { textContent: `The first old posts can return ${when}. Add more to keep scrolling.` }), add,
      make('button', { className: 'plain', textContent: 'Show seen posts now', onclick: () => this.rebuild(true) }));
  }
}

const hideButton = (post, id, key) => make('button', { className: 'icon', ariaLabel: 'Never show this again', title: 'Never show this again', onclick: () => {
  const before = seenOf(id).get(key), next = post.nextSibling, parent = post.parentNode;
  markSeen(id, key, HIDDEN); post.remove(); feeds[tab].fill();
  toast('This post won’t come back.', 'Undo', () => { markSeen(id, key, null); if (before > 0) markSeen(id, key, before); if (next?.parentNode === parent) next.before(post); });
} }, icon('M6 6l12 12M18 6L6 18'));

async function textPost({ b, i }) {
  const g = await segsOf(b.id), text = await textOf(b.id);
  const post = make('article', { className: 'post text-post' }), box = make('div', { className: 'words' });
  words(box, text.slice(g[i], g[i + 1]));
  let last = i;
  // Book, then page. Books without page numbers show the chapter instead.
  const head = names(b.title, ''), where = make('span'); head.append(where);
  const place = () => { where.textContent = [pageLabel(b.pages, g[i], g[last + 1]) || chapterAt(text, g[i]), b.author].filter(Boolean).join(' · '); where.hidden = !where.textContent; };
  place();
  const more = make('button', { className: 'link', textContent: 'Read on', onclick: () => {
    last += 3;
    // Carries on from the same place in the book, headings included.
    const from = g[last - 2], piece = text.slice(from, g[last + 1]);
    if (piece[0] === '\n' || !box.lastChild) words(box, piece); else words2(box, piece);
    if (g[last + 2]) markSeen(b.id, g[last]);
    place();
    if (last + 3 >= g.length) more.remove();
  } });
  if (last + 3 >= g.length) more.hidden = true;
  post.append(make('div', { className: 'who' }, spine(b.id), head, hideButton(post, b.id, g[i])), box, more);
  post.onSeen = () => markSeen(b.id, g[i]);
  return post;
}
/** Continue the paragraph that is already on screen. */
function words2(box, piece) {
  const at = piece.indexOf('\n'), here = at < 0 ? piece : piece.slice(0, at), p = box.lastChild;
  here.replaceAll(DOUBT, '').split(LB).forEach((l, k) => { if (k) p.append(document.createElement('br')); p.append(l); });
  if (at >= 0) words(box, piece.slice(at));
}

function imagePost(im, feed) {
  const post = make('article', { className: 'post image-post' });
  const img = make('img', { width: im.w, height: im.h, alt: im.title || 'Picture from your library' });
  let url, want = false;
  post.near = async (on) => {
    want = on;
    if (!on) { if (url) { URL.revokeObjectURL(url); url = null; img.removeAttribute('src'); } return; }
    if (url) return;
    const buf = await db.get('files', im.id);
    if (want && !url && buf) { url = URL.createObjectURL(new Blob([buf], { type: im.type })); img.src = url; }
  };
  post.append(img, make('div', { className: 'cap' }, names(im.title || '', im.artist), hideButton(post, IMG, im.id)));
  post.onSeen = () => markSeen(IMG, im.id);
  feed.near.observe(post);
  return post;
}

const feeds = { text: new Feed('text'), image: new Feed('image') };
let tab = 'text';
document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.tab === tab) { feeds[tab].rebuild(); return; }     // tapping the open tab brings new posts
  tab = b.dataset.tab;
  document.querySelectorAll('[data-tab]').forEach((x) => (x === b ? x.setAttribute('aria-current', 'page') : x.removeAttribute('aria-current')));
  for (const k in feeds) feeds[k].el.hidden = k !== tab;
  feeds[tab].fill();
}));

let away = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { away = Date.now(); flushSeen(); }
  else if (away && Date.now() - away > 10 * 60e3 && $('library').hidden && !document.querySelector('dialog[open]')) { feeds.text.rebuild(); feeds.image.rebuild(); }
});
addEventListener('pagehide', flushSeen);

/* ---------- Library ---------- */

let changed = false;
function openLibrary() { $('library').hidden = false; drawLibrary(); $('close-library').focus({ preventScroll: true }); }
$('open-library').onclick = openLibrary;
$('close-library').onclick = () => { $('library').hidden = true; if (changed) refresh(); };
function refresh() { changed = false; feeds.text.rebuild(); feeds.image.rebuild(); }
function touched() { changed = true; if ($('library').hidden) refresh(); else drawLibrary(); }

let thumbUrls = [];
async function drawLibrary() {
  $('days').textContent = plural(days, 'day', 'days');
  $('books').replaceChildren(...[...books.values()].sort((a, b) => a.title.localeCompare(b.title)).map((b) => {
    const box = make('input', { type: 'checkbox', checked: b.on, ariaLabel: `Show posts from ${b.title}`, onchange: () => { b.on = box.checked; db.put('books', b.id, b); changed = true; } });
    return make('div', { className: 'book' }, make('button', { onclick: () => bookSheet(b) }, spine(b.id), names(b.title, [b.author, plural(b.count, 'snippet', 'snippets')].filter(Boolean).join(' · '))), make('label', {}, box));
  }));
  if (!books.size) $('books').append(make('p', { textContent: 'Nothing here yet.' }));
  const urls = [];
  const cells = await Promise.all([...images.values()].sort((a, b) => b.added - a.added).map(async (im) => {
    const url = URL.createObjectURL(new Blob([im.thumb], { type: 'image/jpeg' })); urls.push(url);
    return make('button', { ariaLabel: im.title || 'Untitled picture', onclick: () => imageSheet(im) }, make('img', { src: url, alt: '' }));
  }));
  $('thumbs').replaceChildren(...cells); if (!cells.length) $('thumbs').append(make('p', { textContent: 'Nothing here yet.' }));
  thumbUrls.forEach((u) => URL.revokeObjectURL(u)); thumbUrls = urls;
  const e = await navigator.storage?.estimate?.().catch(() => null);
  $('space').textContent = e?.usage ? `Using about ${(e.usage / 1e6).toFixed(0)} MB on this device.` : '';
}
const setDays = (n) => { days = Math.min(90, Math.max(1, n)); db.put('prefs', 'days', days); $('days').textContent = plural(days, 'day', 'days'); changed = true; };
$('less').onclick = () => setDays(days - 1); $('more').onclick = () => setDays(days + 1);

const field = (label, value) => { const i = make('input', { value: value || '', autocomplete: 'off' }); const l = make('label', { className: 'field', textContent: label }, i); l.input = i; return l; };
function bookSheet(b) {
  const s = $('sheet'), title = field('Title', b.title), author = field('Author', b.author);
  const m = seenOf(b.id); let n = 0; m.forEach((v) => { if (v > 0) n++; });
  s.replaceChildren(make('h2', { textContent: b.title }), make('p', { className: 'quiet', textContent: `${plural(b.count, 'snippet', 'snippets')}, ${n.toLocaleString('en')} seen so far.` }), title, author,
    make('div', { className: 'pair' },
      make('button', { className: 'plain', textContent: 'Save as text file', onclick: async () => save(new Blob([toCptext(b, await textOf(b.id))], { type: 'text/plain' }), fileName(b.title) + '.cptext') }),
      make('button', { className: 'plain danger', textContent: 'Delete', onclick: async () => {
        if (!confirm(`Delete “${b.title}” from this device?`)) return;
        await db.dropBook(b.id); books.delete(b.id); texts.delete(b.id); segs.delete(b.id); seen.delete(b.id); dirty.delete(b.id); s.close(); touched();
      } })),
    make('button', { className: 'main wide', textContent: 'Done', onclick: async () => {
      b.title = title.input.value.trim() || b.title; b.author = author.input.value.trim(); await db.put('books', b.id, b); s.close(); touched();
    } }));
  s.showModal();
}
async function imageSheet(im) {
  const s = $('sheet'), title = field('Title', im.title), artist = field('Artist or source', im.artist);
  const url = URL.createObjectURL(new Blob([await db.get('files', im.id)], { type: im.type }));
  s.replaceChildren(make('img', { src: url, alt: im.title || 'Picture' }), title, artist, make('div', { className: 'pair' },
    make('button', { className: 'plain danger', textContent: 'Delete', onclick: async () => {
      if (!confirm('Delete this picture from this device?')) return;
      await db.dropImage(im.id); images.delete(im.id); seenOf(IMG).delete(im.id); dirty.add(IMG); flushSeen(); s.close(); touched();
    } }),
    make('button', { className: 'main', textContent: 'Done', onclick: async () => {
      im.title = title.input.value.trim(); im.artist = artist.input.value.trim(); await db.put('images', im.id, im); s.close(); touched();
    } })));
  s.addEventListener('close', () => URL.revokeObjectURL(url), { once: true });
  s.showModal();
}

/* ---------- Adding things ---------- */

let stop;
async function busy(first, job) {
  stop = new AbortController(); $('busy-text').textContent = first; $('busy').showModal();
  let lock; try { lock = await navigator.wakeLock?.request('screen'); } catch { /* not available */ }
  try {
    const cancelled = new Promise((_, no) => stop.signal.addEventListener('abort', () => no(new Error('Cancelled'))));
    return await Promise.race([job({ progress: (t) => { $('busy-text').textContent = t; }, lang: $('lang').value, signal: stop.signal }), cancelled]);
  } catch (e) { if (e.message !== 'Cancelled') { console.error(e); toast(e.message || 'Something went wrong with this file.'); } return null; }
  finally { $('busy').close(); lock?.release().catch(() => {}); }
}
$('busy-stop').onclick = () => stop.abort();
$('busy').addEventListener('cancel', (e) => { e.preventDefault(); stop.abort(); });
document.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => b.closest('dialog').close(); });

function openAdder() { $('adder').showModal(); }
$('add-text').onclick = openAdder;
$('add-images').onclick = () => $('pictures').click();
$('pick-files').onclick = () => { $('adder').close(); $('files').click(); };
$('load-lib').onclick = () => $('files').click();
$('lang').onchange = () => db.put('prefs', 'lang', $('lang').value);

$('files').onchange = async () => {
  const list = [...$('files').files]; $('files').value = '';
  const pics = list.filter(isPicture), docs = list.filter((f) => !isPicture(f));
  for (const f of docs) {
    if (/\.cplib$/i.test(f.name) || await isLibrary(f)) { await busy('Opening the library file', () => loadLibrary(f)); continue; }
    const r = await busy(`Opening ${f.name}`, (o) => extractFile(f, o));
    if (r?.own) { await addBook(r); toast(`${r.title} added.`); touched(); } else if (r) await review(r);
  }
  if (pics.length) { const r = await busy('Opening the picture', (o) => fromPictures(pics, o)); if (r) await review(r, pics); }
};
$('pick-paste').onclick = () => { $('adder').close(); review({ title: '', author: '', source: 'pasted', text: '', loose: false, editable: true, paste: true }); };

async function addBook(r) {
  const id = await textId(r.text), g = segment(r.text, r.loose), old = books.get(id);
  let count = 0; for (let i = 2; i < g.length; i += 3) count += g[i];
  const b = { id, title: r.title || 'Untitled', author: r.author || '', source: r.source, loose: !!r.loose, on: r.on ?? old?.on ?? true, pages: r.pages || [], count, added: old?.added || Date.now() };
  await db.saveBook(b, r.text, g);
  books.set(id, b); texts.set(id, r.text); segs.set(id, g);
  navigator.storage?.persist?.();
  return b;
}

/** Lets you look at what was read before it goes into the library. */
function review(r, pics) {
  return new Promise((done) => {
    const d = $('review'), body = $('review-body'), title = field('Title', r.title), author = field('Author', r.author);
    const urls = (pics || []).map((f) => URL.createObjectURL(f)); let area;
    // Photos and pasted text: the page can be typed in. Everything else brings its own.
    const first = r.pages?.[0]?.[0] === 0 ? r.pages[0][1] : '', page = (pics || r.paste) && field(pics?.length > 1 ? 'Page number of the first photo' : 'Page number, if it’s from a book', first);
    if (page) page.input.inputMode = 'numeric';
    body.replaceChildren(title, author, ...(page ? [page] : [])); body.scrollTop = 0;
    if (urls.length) body.append(make('div', { className: 'scans' }, ...urls.map((u) => make('img', { src: u, alt: 'The page you photographed' }))));
    if (r.editable) {
      if (pics || r.doubts) {
        const w = [...new Set(r.doubts)];
        body.append(make('p', { className: 'warn', textContent: 'Reading text from a picture can go wrong. Compare it with the page and correct any mistakes.' + (pics?.length > 1 ? ' {{page 13}} marks where the next photo starts; correct the number if it’s wrong.' : '') + (w.length ? ` Least certain: ${w.slice(0, 25).join(', ')}${w.length > 25 ? ' …' : ''}` : '') }));
      }
      area = make('textarea', { value: textToEditable(r.text, page ? r.pages?.filter((p) => p[0]) : r.pages).replaceAll(DOUBT, ''), spellcheck: false, autocapitalize: 'off', placeholder: r.paste ? 'Paste the text here' : '' });
      area.setAttribute('autocorrect', 'off');
      if (r.paste) area.addEventListener('paste', (e) => {
        const c = e.clipboardData, t = fromPaste(c.getData('text/html'), c.getData('text/plain')); if (!t.text) return;
        e.preventDefault(); area.setRangeText(textToEditable(t.text, t.pages), area.selectionStart, area.selectionEnd, 'end');
      });
      body.append(make('label', { className: 'field', textContent: 'Text' }, area));
    } else {
      const g = segment(r.text, r.loose), ok = []; for (let i = 0; i < g.length; i += 3) if (g[i + 2]) ok.push(i);
      const box = make('div');
      const draw = () => { box.replaceChildren(...Array.from({ length: Math.min(5, ok.length) }, () => { const i = ok[Math.floor(Math.random() * ok.length)], x = make('div', { className: 'sample words' }); words(x, r.text.slice(g[i], g[i + 1])); return x; })); };
      draw();
      if (r.doubts) body.append(make('p', { className: 'warn', textContent: 'This is a scan, so its text had to be recognised. Sentences with uncertain words are left out, but mistakes can still slip through.' }));
      body.append(make('p', { textContent: `${plural(ok.length, 'snippet', 'snippets')} found. A few of them:` }), box, make('button', { className: 'link', textContent: 'Show others', onclick: draw }));
    }
    const finish = () => { urls.forEach((u) => URL.revokeObjectURL(u)); d.close(); done(); };
    $('review-no').onclick = finish; d.oncancel = (e) => { e.preventDefault(); };
    $('review-yes').onclick = async () => {
      const { text, pages } = area ? editableToText(area.value) : r;
      if (page?.input.value.trim()) pages.unshift([0, page.input.value.trim()]);
      if (pages) pages.forEach((p, k) => { if (p[1] === '?') p[1] = /^\d+$/.test(pages[k - 1]?.[1]) ? String(+pages[k - 1][1] + 1) : ''; });
      if (!text) { toast('There is no text to add yet.'); return; }
      const loose = r.loose || text.length < 1500;
      const start = text.split('\n')[0].replace(HEAD, '').split(LB)[0].slice(0, 60);
      const b = await addBook({ ...r, loose, text, pages: pages?.filter((p) => p[1]), title: title.input.value.trim() || start, author: author.input.value.trim() });
      finish(); toast(b.count ? `${b.title} added: ${plural(b.count, 'snippet', 'snippets')}.` : `${b.title} was added, but no part of it fits in a post.`); touched();
    };
    d.showModal();
  });
}

const jpeg = (c, q) => new Promise((ok) => c.toBlob(ok, 'image/jpeg', q));
$('pictures').onchange = async () => {
  const list = [...$('pictures').files]; $('pictures').value = ''; if (!list.length) return;
  let n = 0;
  await busy('Adding images', async ({ progress, signal }) => {
    for (const f of list) {
      if (signal.aborted) return;
      progress(`Adding image ${n + 1} of ${list.length}`);
      const c = await toCanvas(f, 2048), big = Math.max(c.width, c.height);
      const blob = await jpeg(c, .9), t = document.createElement('canvas'), k = 300 / Math.min(c.width, c.height);
      t.width = Math.round(c.width * k); t.height = Math.round(c.height * k); t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
      const buf = await blob.arrayBuffer(), h = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
      const id = [...h.slice(0, 10)].map((x) => x.toString(16).padStart(2, '0')).join('');
      const name = baseName(f), camera = /^(img|dsc|image|photo|screenshot|pxl|fullsizerender|[\da-f-]{8,})[\s\d-]*/i.test(name) || !big;
      if (!images.has(id)) {
        const im = { id, title: camera ? '' : name, artist: '', type: 'image/jpeg', w: c.width, h: c.height, added: Date.now() + n, thumb: await (await jpeg(t, .8)).arrayBuffer() };
        await db.saveImage(im, buf); images.set(id, im);
      }
      n++; c.width = 0;
    }
  });
  navigator.storage?.persist?.();
  if (n) { toast(`${plural(n, 'image', 'images')} added.`); touched(); }
};

/* ---------- Library file ---------- */

const fileName = (t) => (t.replace(/[^\p{L}\p{N} ._-]+/gu, '').trim().slice(0, 60) || 'Text');
async function save(blob, name) {
  const f = new File([blob], name, { type: blob.type }), touch = navigator.maxTouchPoints > 1;
  if (touch && navigator.canShare?.({ files: [f] })) {
    try { await navigator.share({ files: [f] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = make('a', { href: URL.createObjectURL(blob), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60e3);
}
$('save-lib').onclick = async () => {
  const blob = await busy('Preparing the library file', async () => {
    const JSZip = await zipLib(), z = new JSZip(), list = [], pics = [];
    for (const b of books.values()) { const file = `texts/${b.id}.cptext`; z.file(file, toCptext(b, await textOf(b.id))); list.push({ ...b, pages: undefined, file }); }
    for (const { thumb, ...im } of images.values()) {
      z.file(`images/${im.id}.jpg`, await db.get('files', im.id), { compression: 'STORE' }); z.file(`thumbs/${im.id}.jpg`, thumb, { compression: 'STORE' }); pics.push(im);
    }
    z.file('library.json', JSON.stringify({ format: 'commonplace-library', v: 1, days, books: list, images: pics, seen: [...seen].map(([k, m]) => [k, [...m]]) }));
    return z.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: 'application/octet-stream' });
  });
  if (!blob) return;
  // iPhones only allow sharing straight after a tap, so ask for one.
  const s = $('sheet');
  s.replaceChildren(make('h2', { textContent: 'Library file ready' }), make('p', { textContent: `${plural(books.size, 'text', 'texts')} and ${plural(images.size, 'image', 'images')}, ${(blob.size / 1e6).toFixed(1)} MB.` }),
    make('div', { className: 'pair' }, make('button', { className: 'plain', textContent: 'Close', onclick: () => s.close() }),
      make('button', { className: 'main', textContent: 'Save file', onclick: async () => { await save(blob, 'My library.cplib'); s.close(); } })));
  s.showModal();
};
async function isLibrary(f) {
  if (/\.(epub|pdf|txt|html?|cptext)$/i.test(f.name)) return false;
  const h = new Uint8Array(await f.slice(0, 2).arrayBuffer()); if (h[0] !== 80 || h[1] !== 75) return false;
  const JSZip = await zipLib(); return !!(await JSZip.loadAsync(f).catch(() => null))?.file('library.json');
}
async function loadLibrary(f) {
  const JSZip = await zipLib(), z = await JSZip.loadAsync(f).catch(() => null), j = z?.file('library.json');
  if (!j) throw new Error('This isn’t a library file from this app.');
  const lib = JSON.parse(await j.async('string'));
  for (const m of lib.books) {
    const r = fromCptext(await z.file(m.file).async('string')); if (!r) continue;
    await addBook({ ...m, text: r.text, pages: r.pages });
  }
  for (const im of lib.images) {
    const file = z.file(`images/${im.id}.jpg`); if (!file) continue;
    const full = { ...im, thumb: await z.file(`thumbs/${im.id}.jpg`).async('arraybuffer') };
    await db.saveImage(full, await file.async('arraybuffer')); images.set(im.id, full);
  }
  for (const [id, list] of lib.seen) { // keep whichever device saw a post last
    const m = seenOf(id);
    for (const [k, t] of list) { const c = m.get(k); m.set(k, c === HIDDEN || t === HIDDEN ? HIDDEN : Math.max(t, c || 0)); }
    dirty.add(id);
  }
  flushSeen();
  toast(`Opened ${plural(lib.books.length, 'text', 'texts')} and ${plural(lib.images.length, 'image', 'images')}.`); touched();
  return true;
}

/* ---------- Start ---------- */

(async () => {
  try {
    books = await db.entries('books'); images = await db.entries('images'); seen = await db.entries('seen');
    days = (await db.get('prefs', 'days')) ?? 15; $('lang').value = (await db.get('prefs', 'lang')) || 'eng';
  } catch (e) { console.error(e); toast('Your library could not be opened. Private browsing may be switched on.'); }
  await feeds.text.rebuild(); await feeds.image.rebuild();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
