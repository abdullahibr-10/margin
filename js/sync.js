// Optional laptop <-> phone sync through a private GitHub repository that the user owns.
// library.json holds all records (newest edit of each record wins); pdfs/<id>.pdf holds the papers.
import * as db from './db.js';
const { cfg, recs } = db;
const API = 'https://api.github.com';

async function gh(path, { method = 'GET', body, raw, ok404 } = {}) {
  let r;
  try {
    r = await fetch(API + path, { method, cache: 'no-store', body: body && JSON.stringify(body),
      headers: { Authorization: `Bearer ${cfg.sync.token}`, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } });
  } catch { throw new Error("Can't reach GitHub. Your changes are safe on this device and will sync later."); }
  if (r.ok) return raw ? r.arrayBuffer() : r.status === 204 ? null : r.json();
  if (ok404 && (r.status === 404 || r.status === 409)) return null;
  const e = new Error({ 401: 'GitHub did not accept the token. It may have expired.', 403: 'The token may not write to this repository, or GitHub is limiting requests.', 404: 'Repository not found. Check the name and that the token covers it.' }[r.status] || `GitHub answered with error ${r.status}.`);
  e.status = r.status; throw e;
}
export function toB64(buf) {
  const u = new Uint8Array(buf); let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}
export const configured = () => !!(cfg.sync?.repo && cfg.sync?.token);

let onArrive = async () => {}; export const setArrive = f => { onArrive = f; };
let running = null;
export const run = status => running ||= doSync(status).finally(() => { running = null; });

async function tree(repo, branch) {
  const t = await gh(`${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`, { ok404: true });
  return new Map((t?.tree || []).filter(x => x.type === 'blob').map(x => [x.path, x]));
}
export async function merge(remote) {
  let got = 0;
  for (const r of remote) {
    if (!r?.id) continue;
    const l = recs.get(r.id);
    if (!l || r.updatedAt > l.updatedAt) {
      await db.save(r, { remote: true }); got++;
      if (r.deleted && r.type === 'paper') { await db.del('files', r.id); await db.del('texts', r.id); }
    }
  }
  return got;
}
async function doSync(status = () => {}) {
  const repo = `/repos/${cfg.sync.repo}`;
  status('Checking…');
  const info = await gh(repo);
  if (!info.private) throw new Error('This repository is public. Use a private one, so your notes and PDFs stay yours.');
  let files, got = 0; const skipped = [];
  for (let attempt = 0; ; attempt++) {
    files = await tree(repo, info.default_branch);
    const f = files.get('library.json');
    const remote = f ? JSON.parse(new TextDecoder().decode(await gh(`${repo}/git/blobs/${f.sha}`, { raw: true }))).records : [];
    got += await merge(remote);
    const seen = new Map(remote.map(r => [r.id, r.updatedAt]));
    if (![...recs.values()].some(r => r.updatedAt > (seen.get(r.id) ?? -1))) break;
    status('Sending changes…');
    const lines = [...recs.values()].sort((a, b) => a.id < b.id ? -1 : 1).map(r => JSON.stringify(r)).join(',\n');
    try {
      await gh(`${repo}/contents/library.json`, { method: 'PUT', body: { message: 'Update library', content: toB64(new TextEncoder().encode(`{"version":1,"records":[\n${lines}\n]}\n`)), sha: f?.sha } });
      break;
    } catch (e) { if (![409, 422].includes(e.status) || attempt > 3) throw e; } // the other device wrote first: merge again
  }
  // arXiv blocks web apps, so a small GitHub Action in this repository fetches papers for us (see README).
  for (const w of db.all('want')) {
    const pdf = files.get(`incoming/${w.arxiv}.pdf`), meta = files.get(`incoming/${w.arxiv}.json`), rq = `requests/${w.arxiv}.txt`, bad = files.get(`incoming/${w.arxiv}.error`);
    if (pdf && meta) {
      status(`Getting arXiv ${w.arxiv}…`);
      const m = JSON.parse(new TextDecoder().decode(await gh(`${repo}/git/blobs/${meta.sha}`, { raw: true })));
      await onArrive(await gh(`${repo}/git/blobs/${pdf.sha}`, { raw: true }), w, m); await db.remove(w.id); got++;
      for (const x of [pdf, meta]) await gh(`${repo}/contents/${x.path}`, { method: 'DELETE', ok404: true, body: { message: 'Collected paper', sha: x.sha } });
    } else if (bad) { await db.remove(w.id); await gh(`${repo}/contents/${bad.path}`, { method: 'DELETE', ok404: true, body: { message: 'Clear failed request', sha: bad.sha } }); skipped.push(`arXiv ${w.arxiv} (not found)`); }
    else if (w.deviceId === cfg.deviceId && !files.get(rq) && !w.asked) { if (!files.get('.github/workflows/arxiv.yml')) throw new Error('To add from arXiv, put the arXiv workflow file in your sync repository first (README, step 5).'); await gh(`${repo}/contents/${rq}`, { method: 'PUT', body: { message: `Request arXiv ${w.arxiv}`, content: toB64(new TextEncoder().encode(w.arxiv + '\n')) } }); await db.patch(w.id, { asked: true }); }
  }
  const local = new Set(await db.keys('files')), skipped2 = [];
  for (const p of recs.values()) {
    if (p.type !== 'paper') continue;
    const path = `pdfs/${p.id}.pdf`, there = files.get(path);
    if (p.deleted) {
      if (there) await gh(`${repo}/contents/${path}`, { method: 'DELETE', body: { message: 'Remove paper', sha: there.sha } });
    } else if (local.has(p.id) && !there) {
      const buf = await db.get('files', p.id);
      if (buf.byteLength > 95e6) { skipped2.push(`${p.title} (over 95 MB)`); continue; }
      status(`Sending “${p.title.slice(0, 40)}”…`);
      await gh(`${repo}/contents/${path}`, { method: 'PUT', body: { message: 'Add paper', content: toB64(buf) } });
    } else if (!local.has(p.id) && there) {
      status(`Getting “${p.title.slice(0, 40)}”…`);
      await db.set('files', p.id, await gh(`${repo}/git/blobs/${there.sha}`, { raw: true })); got++;
    }
  }
  await db.saveCfg({ lastSync: Date.now() });
  return { got, skipped: [...skipped, ...skipped2] };
}

// ---- backup: a plain .zip with library.json and the PDFs ----
const T = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = u => { let c = ~0; for (let i = 0; i < u.length; i++) c = T[(c ^ u[i]) & 255] ^ (c >>> 8); return ~c >>> 0; };
export async function backup() {
  const enc = new TextEncoder(), out = [], dir = []; let off = 0;
  const add = (name, data) => {
    const n = enc.encode(name), u = new Uint8Array(data), c = crc(u);
    const head = (sig, extra) => { const b = new DataView(new ArrayBuffer(extra ? 46 : 30)); let o = 0;
      const w2 = v => { b.setUint16(o, v, true); o += 2; }, w4 = v => { b.setUint32(o, v, true); o += 4; };
      w4(sig); if (extra) w2(20); w2(20); w2(0x800); w2(0); w2(0); w2(0x5A21); w4(c); w4(u.length); w4(u.length); w2(n.length); w2(0);
      if (extra) { w2(0); w2(0); w2(0); w4(0); w4(off); } return b.buffer; };
    dir.push(head(0x02014b50, true), n); out.push(head(0x04034b50), n, u); off += 30 + n.length + u.length;
  };
  add('library.json', enc.encode(JSON.stringify({ version: 1, records: [...recs.values()] })));
  let count = 1;
  for (const p of db.all('paper')) { const f = await db.get('files', p.id); if (f) { add(`pdfs/${p.id}.pdf`, f); count++; } }
  const size = dir.reduce((n, x) => n + (x.byteLength ?? x.length), 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, count, true); e.setUint16(10, count, true); e.setUint32(12, size, true); e.setUint32(16, off, true);
  return new Blob([...out, ...dir, e.buffer], { type: 'application/zip' });
}
export async function restore(file) {
  const buf = await file.arrayBuffer(), v = new DataView(buf), dec = new TextDecoder(), found = new Map();
  for (let o = 0; o + 30 < buf.byteLength && v.getUint32(o, true) === 0x04034b50;) {
    if (v.getUint16(o + 8, true) !== 0) break;
    const size = v.getUint32(o + 18, true), nl = v.getUint16(o + 26, true), start = o + 30 + nl + v.getUint16(o + 28, true);
    found.set(dec.decode(new Uint8Array(buf, o + 30, nl)), [start, size]); o = start + size;
  }
  const lib = found.get('library.json');
  if (!lib) throw new Error('This is not a Margin backup. Choose a file made with “Save a backup”.');
  const saved = JSON.parse(dec.decode(new Uint8Array(buf, ...lib))).records;
  // Restoring is a clear request, so it also brings back things deleted since the backup.
  for (const r of saved) if (!r.deleted && recs.get(r.id)?.deleted) await db.save(r);
  await merge(saved);
  for (const p of db.all('paper')) {
    const f = found.get(`pdfs/${p.id}.pdf`);
    if (f && !await db.get('files', p.id)) await db.set('files', p.id, buf.slice(f[0], f[0] + f[1]));
  }
}
