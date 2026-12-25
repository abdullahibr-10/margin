// On-device storage (IndexedDB). Everything the app shows comes from here, so it works offline.
//   records  synced metadata: themes, topics, papers, notes, highlights, messages, positions
//   files    PDF bytes by paper id        texts  extracted text by paper id
//   kv       settings for this device only (AI keys, sync token). Never synced or backed up.
let dbp;
function open() {
  return dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('margin', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('records', { keyPath: 'id' });
      for (const s of ['files', 'texts', 'kv']) r.result.createObjectStore(s);
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const rq = fn(t.objectStore(store));
    t.oncomplete = () => res(rq?.result);
    t.onerror = t.onabort = () => rej(t.error || new Error('Storage failed. The device may be out of space.'));
  });
}
export const get = (s, k) => tx(s, 'readonly', o => o.get(k));
export const set = (s, k, v) => tx(s, 'readwrite', o => o.put(v, k));
export const del = (s, k) => tx(s, 'readwrite', o => o.delete(k));
export const keys = s => tx(s, 'readonly', o => o.getAllKeys());

// ---- records: held in memory, written through ----
export const recs = new Map();
const listeners = new Set();
export const onChange = f => listeners.add(f);
const emit = (r, remote) => listeners.forEach(f => f(r, remote));

export async function load() {
  for (const r of await tx('records', 'readonly', o => o.getAll())) recs.set(r.id, r);
}
export async function save(rec, { remote = false } = {}) {
  if (!remote) {
    const prev = recs.get(rec.id)?.updatedAt || 0;
    rec = { ...rec, updatedAt: Math.max(Date.now(), prev + 1) };
  }
  recs.set(rec.id, rec);
  await tx('records', 'readwrite', o => o.put(rec));
  emit(rec, remote);
  return rec;
}
export const patch = (id, p) => save({ ...recs.get(id), ...p });
// Deletions leave a small marker so the other device learns about them.
export const remove = id => {
  const r = recs.get(id);
  if (r) return save({ id, type: r.type, paperId: r.paperId, deleted: true });
};
export const all = (type, f = () => true) =>
  [...recs.values()].filter(r => r.type === type && !r.deleted && f(r));
export const find = id => { const r = recs.get(id); return r && !r.deleted ? r : undefined; };
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

export async function deletePaper(id) {
  for (const r of [...recs.values()]) if (r.paperId === id && !r.deleted) await remove(r.id);
  await remove(id);
  await del('files', id); await del('texts', id);
}

// ---- device settings ----
export const cfg = {};
export async function loadCfg(defaults) {
  Object.assign(cfg, defaults, await get('kv', 'settings') || {});
  if (!cfg.deviceId) { cfg.deviceId = uid(); await saveCfg(); }
}
export const saveCfg = p => { Object.assign(cfg, p); return set('kv', 'settings', JSON.parse(JSON.stringify(cfg))); };
