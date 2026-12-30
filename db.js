// Everything the app keeps lives in this phone's own storage (IndexedDB).
const STORES = ['books', 'texts', 'segs', 'images', 'files', 'seen', 'prefs'];
let dbp;
const open = () => dbp ||= new Promise((ok, no) => {
  const r = indexedDB.open('commonplace', 1);
  r.onupgradeneeded = () => STORES.forEach((s) => r.result.createObjectStore(s));
  r.onsuccess = () => ok(r.result); r.onerror = () => { dbp = null; no(r.error); };
});
async function tx(stores, how, fn) {
  const db = await open();
  return new Promise((ok, no) => {
    const t = db.transaction(stores, how); let out;
    const r = fn(...[].concat(stores).map((s) => t.objectStore(s))); if (r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => ok(out); t.onabort = t.onerror = () => no(t.error);
  });
}
export const get = (s, k) => tx(s, 'readonly', (o) => o.get(k));
export const all = (s) => tx(s, 'readonly', (o) => o.getAll());
export const put = (s, k, v) => tx(s, 'readwrite', (o) => { o.put(v, k); });
export const entries = async (s) => {
  const out = [];
  await tx(s, 'readonly', (o) => { o.openCursor().onsuccess = (e) => { const c = e.target.result; if (c) { out.push([c.key, c.value]); c.continue(); } }; });
  return new Map(out);
};
export const saveBook = (b, text, segs) => tx(['books', 'texts', 'segs'], 'readwrite', (x, y, z) => { x.put(b, b.id); y.put(text, b.id); z.put(segs, b.id); });
export const dropBook = (id) => tx(['books', 'texts', 'segs', 'seen'], 'readwrite', (...o) => { o.forEach((x) => x.delete(id)); });
export const saveImage = (m, buf) => tx(['images', 'files'], 'readwrite', (x, y) => { x.put(m, m.id); y.put(buf, m.id); });
export const dropImage = (id) => tx(['images', 'files'], 'readwrite', (...o) => { o.forEach((x) => x.delete(id)); });
