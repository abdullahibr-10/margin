// PDF engine: text extraction and a scrolling viewer with selectable text, links and highlights.
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
const V = new URL('../vendor/pdfjs/', import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = V + 'pdf.worker.min.mjs';
export const openPdf = buf => pdfjs.getDocument({
  data: new Uint8Array(buf.slice(0)), cMapUrl: V + 'cmaps/', cMapPacked: true, standardFontDataUrl: V + 'standard_fonts/',
  wasmUrl: V + 'wasm/', iccUrl: V + 'iccs/', isEvalSupported: false,
}).promise;

export async function extract(doc, onPage) {
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const pg = await doc.getPage(i), tc = await pg.getTextContent();
    pages.push(tc.items.map(t => (t.str ?? '') + (t.hasEOL ? '\n' : '')).join('').replace(/([a-z])-\n([a-z])/g, '$1$2').replace(/[ \t]+/g, ' '));
    onPage?.(i, doc.numPages);
  }
  return pages;
}
// Title: the PDF's own metadata if it looks real, otherwise the largest text on page one.
export async function guessMeta(doc, fileName) {
  const base = fileName.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ');
  let info = {}; try { info = (await doc.getMetadata()).info || {}; } catch {}
  let title = (info.Title || '').trim();
  if (title.length < 8 || /^(microsoft word|untitled|arxiv:)|\.(docx?|tex|dvi|pdf)$/i.test(title)) title = '';
  if (!title) {
    const items = (await (await doc.getPage(1)).getTextContent()).items.filter(t => t.str?.trim() && Math.abs(t.transform[1]) < .01);
    const size = t => Math.round(Math.hypot(t.transform[2], t.transform[3]) * 2) / 2;
    const chars = {}; items.forEach(t => { chars[size(t)] = (chars[size(t)] || 0) + t.str.length; });
    const big = Object.keys(chars).map(Number).filter(s => chars[s] >= 8).sort((a, b) => b - a)[0];
    title = items.filter(t => size(t) === big).map(t => t.str).join(' ').replace(/\s+/g, ' ').trim();
    if (title.length < 8 || title.length > 250) title = base;
  }
  return { title, authors: (info.Author || '').trim() };
}

const el = (c, p) => { const e = document.createElement('div'); e.className = c; p?.append(e); return e; };
export class Viewer {
  constructor(root, { onPage, onZoom, onJump, onLink }) {
    Object.assign(this, { root, onPage, onZoom, onJump, onLink });
    this.pages = []; this.page = 1; this.zoom = 1; this.back = []; this.query = '';
    this.io = new IntersectionObserver(es => es.forEach(e => {
      const p = this.pages[e.target.dataset.n - 1]; if (!p) return;
      p.near = e.isIntersecting; p.near ? this.queue(p) : this.drop(p);
    }), { root, rootMargin: '120% 0px' });
    root.addEventListener('scroll', this.scrolled = () => { cancelAnimationFrame(this.raf); this.raf = requestAnimationFrame(() => this.track()); }, { passive: true });
    this.ro = new ResizeObserver(() => { clearTimeout(this.rt); this.rt = setTimeout(() => { if (this.doc && Math.abs(root.clientWidth - this.width) > 2) this.layout(); }, 120); });
    this.ro.observe(root);
    this.gestures();
  }
  async open(buf, { page = 1 } = {}) {
    this.doc = await openPdf(buf);
    if (this.dead) return this.doc.loadingTask.destroy();
    const first = (await this.doc.getPage(1)).getViewport({ scale: 1 });
    this.root.replaceChildren();
    this.pages = Array.from({ length: this.doc.numPages }, (_, i) => {
      const box = el('page', this.root); box.dataset.n = i + 1; box.setAttribute('aria-label', `Page ${i + 1}`);
      return { n: i + 1, box, w: first.width, h: first.height };
    });
    this.page = Math.min(page, this.doc.numPages);
    this.layout({ n: this.page, y: 0, top: 12 });
    this.pages.forEach(p => this.io.observe(p.box));
    // Real sizes of the other pages, in case some differ from page one.
    (async () => { let diff = false; for (const p of this.pages) { const v = (await this.doc.getPage(p.n)).getViewport({ scale: 1 }); if (Math.abs(v.width - p.w) > 1 || Math.abs(v.height - p.h) > 1) { p.w = v.width; p.h = v.height; diff = true; } } if (diff && !this.dead) this.layout(); })().catch(() => {});
  }
  destroy() { this.dead = true; this.io.disconnect(); this.ro.disconnect(); this.root.removeEventListener('scroll', this.scrolled); this.ac.abort(); this.pages.forEach(p => p.task?.cancel()); this.doc?.loadingTask.destroy(); this.doc = null; this.root.replaceChildren(); }
  fit() { return Math.min(this.root.clientWidth - (this.root.clientWidth < 600 ? 8 : 40), 980); }
  layout(anchor) {
    const at = anchor || this.position();
    this.width = this.root.clientWidth;
    if (!this.width) return;
    const base = this.fit();
    for (const p of this.pages) {
      p.scale = base / p.w * this.zoom;
      p.box.style.width = p.w * p.scale + 'px'; p.box.style.height = p.h * p.scale + 'px';
      p.box.style.setProperty('--total-scale-factor', p.scale); p.box.style.setProperty('--scale-factor', p.scale);
      this.drop(p); if (p.near) this.queue(p);
    }
    const p = this.pages[at.n - 1];
    if (p) { this.root.scrollTop = p.box.offsetTop + at.y * p.box.offsetHeight - (at.top || 0); if (at.left != null) this.root.scrollLeft = at.left; }
    this.onZoom?.(this.zoom);
  }
  position() {
    const p = this.pages[this.page - 1]; if (!p?.box.offsetHeight) return { n: this.page, y: 0 };
    return { n: this.page, y: (this.root.scrollTop - p.box.offsetTop) / p.box.offsetHeight };
  }
  track() {
    if (!this.doc) return;
    const mid = this.root.scrollTop + this.root.clientHeight * .35;
    let n = 1; for (const p of this.pages) if (p.box.offsetTop <= mid) n = p.n; else break;
    if (n !== this.page) { this.page = n; this.onPage?.(n); }
  }
  setZoom(z, anchor) { this.zoom = Math.max(.5, Math.min(5, z)); this.layout(anchor); }
  go(n, { y = 0, remember = true, smooth = false } = {}) {
    const p = this.pages[n - 1]; if (!p) return;
    if (remember) { this.back.push(this.position()); this.onJump?.(); }
    this.root.scrollTo({ top: p.box.offsetTop + y * p.box.offsetHeight - 12, behavior: smooth ? 'smooth' : 'auto' });
  }
  goBack() { const b = this.back.pop(); if (b) { const p = this.pages[b.n - 1]; this.root.scrollTop = p.box.offsetTop + b.y * p.box.offsetHeight; } this.onJump?.(); }
  async goDest(dest) {
    const d = typeof dest === 'string' ? await this.doc.getDestination(dest) : dest;
    if (!d) return;
    const i = typeof d[0] === 'object' ? await this.doc.getPageIndex(d[0]) : d[0], p = this.pages[i];
    const top = d[1]?.name === 'XYZ' ? d[3] : d[1]?.name === 'FitH' ? d[2] : null;
    this.go(i + 1, { y: top != null ? Math.max(0, 1 - top / p.h - .03) : 0 });
  }
  queue(p) { if (!p.ready && !p.busy) p.busy = this.paint(p).catch(e => { if (e?.name !== 'RenderingCancelledException') console.error(e); }).finally(() => { p.busy = null; if (p.near && !p.ready && !this.dead && p.again) { p.again = false; this.queue(p); } }); else if (p.busy) p.again = true; }
  drop(p) { p.gen = (p.gen || 0) + 1; p.task?.cancel(); p.ready = false; const cv = p.box.querySelector('canvas'); if (cv) cv.width = cv.height = 0; p.box.replaceChildren(); if (p.busy) p.again = true; }
  async paint(p) {
    const gen = p.gen, pg = await this.doc.getPage(p.n), vp = pg.getViewport({ scale: p.scale });
    if (gen !== p.gen) return;
    // Phones refuse very large canvases, so cap the pixel count.
    const dpr = Math.min(window.devicePixelRatio || 1, 3, Math.sqrt(12e6 / (vp.width * vp.height)));
    const cv = document.createElement('canvas'); cv.width = vp.width * dpr | 0; cv.height = vp.height * dpr | 0;
    p.box.append(cv);
    p.task = pg.render({ canvas: cv, canvasContext: cv.getContext('2d'), viewport: vp, transform: [dpr, 0, 0, dpr, 0, 0] });
    await p.task.promise;
    if (gen !== p.gen) return;
    p.hl = el('hls', p.box);
    const tl = el('textLayer', p.box);
    await new pdfjs.TextLayer({ textContentSource: await pg.getTextContent(), container: tl, viewport: vp }).render();
    if (gen !== p.gen) return;
    const links = el('links', p.box);
    for (const a of await pg.getAnnotations()) {
      if (a.subtype !== 'Link' || !(a.dest || a.url)) continue;
      const [x1, y1, x2, y2] = [...vp.convertToViewportPoint(a.rect[0], a.rect[1]), ...vp.convertToViewportPoint(a.rect[2], a.rect[3])], l = document.createElement('a');
      l.style.cssText = `left:${Math.min(x1, x2)}px;top:${Math.min(y1, y2)}px;width:${Math.abs(x2 - x1)}px;height:${Math.abs(y2 - y1)}px`;
      if (a.url) { l.href = a.url; l.target = '_blank'; l.rel = 'noopener noreferrer'; l.setAttribute('aria-label', a.url); }
      else { l.href = '#'; l.setAttribute('aria-label', 'Go to reference'); l.onclick = e => { e.preventDefault(); this.onLink ? this.onLink(a.dest, e) : this.goDest(a.dest); }; }
      links.append(l);
    }
    if (gen !== p.gen) return;
    p.ready = true; this.drawHighlights(p); this.mark(p);
  }
  setHighlights(list) { this.hl = list; this.pages.forEach(p => p.ready && this.drawHighlights(p)); }
  drawHighlights(p) {
    p.hl.replaceChildren();
    for (const h of this.hl || []) if (h.page === p.n) for (const [x, y, w, k] of h.rects) {
      const d = el('hl' + (h.note ? ' noted' : ''), p.hl); d.style.cssText = `left:${x * 100}%;top:${y * 100}%;width:${w * 100}%;height:${k * 100}%`;
      d.dataset.c = h.color || 'yellow';
    }
  }
  highlightAt(e) {
    const box = e.target.closest('.page'); if (!box) return;
    const r = box.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    return (this.hl || []).find(h => h.page === +box.dataset.n && h.rects.some(([a, b, w, k]) => x >= a && x <= a + w && y >= b && y <= b + k));
  }
  find(q) { this.query = q.toLowerCase(); this.pages.forEach(p => p.ready && this.mark(p)); }
  mark(p) { p.box.querySelectorAll('.textLayer span').forEach(s => s.classList.toggle('hit', !!this.query && s.textContent.toLowerCase().includes(this.query))); }
  selection() {
    const s = getSelection(); if (!s.rangeCount || s.isCollapsed) return;
    const range = s.getRangeAt(0), text = s.toString().replace(/([a-z])-\n([a-z])/g, '$1$2').replace(/\s+/g, ' ').trim();
    const of = n => (n.nodeType === 1 ? n : n.parentElement)?.closest('.page');
    const box = of(range.startContainer) || of(range.endContainer);
    if (!text || !box || !this.root.contains(box)) return;
    const b = box.getBoundingClientRect(), rects = [];
    for (const r of range.getClientRects()) {
      if (r.width < 2 || r.height < 2 || r.height > b.height * .2 || r.bottom < b.top || r.top > b.bottom) continue;
      const q = [(r.left - b.left) / b.width, (r.top - b.top) / b.height, r.width / b.width, r.height / b.height];
      const m = rects.find(o => Math.abs(o[1] + o[3] / 2 - q[1] - q[3] / 2) < Math.min(o[3], q[3]) * .5 && q[0] < o[0] + o[2] + .02 && q[0] + q[2] > o[0] - .02);
      if (m) { const x = Math.min(m[0], q[0]), y = Math.min(m[1], q[1]); m[2] = Math.max(m[0] + m[2], q[0] + q[2]) - x; m[3] = Math.max(m[1] + m[3], q[1] + q[3]) - y; m[0] = x; m[1] = y; } else rects.push(q);
    }
    return { text, page: +box.dataset.n, rects: rects.map(r => r.map(v => +v.toFixed(4))), box: range.getBoundingClientRect() };
  }
  // What an internal link points at: the reference's text, or a picture of the figure or equation.
  async peek(dest) {
    const d = typeof dest === 'string' ? await this.doc.getDestination(dest) : dest; if (!d) return;
    const i = typeof d[0] === 'object' ? await this.doc.getPageIndex(d[0]) : d[0], pg = await this.doc.getPage(i + 1), H = this.pages[i].h;
    const xyz = d[1]?.name === 'XYZ', top = (xyz ? d[3] : d[1]?.name === 'FitH' ? d[2] : H) ?? H, left = (xyz && d[2]) || 0;
    if (typeof dest === 'string' && /^cite\./.test(dest)) {
      this.dests ??= [...((x => x instanceof Map ? x.entries() : Object.entries(x))(await this.doc.getDestinations()))].filter(([k]) => k.startsWith('cite.')).map(x => x[1]);
      const same = []; for (const o of this.dests) if (o?.[1]?.name === 'XYZ' && (typeof o[0] === 'object' ? await this.doc.getPageIndex(o[0]) : o[0]) === i) same.push([o[2], o[3]]);
      const next = Math.max(0, ...same.filter(([x, y]) => Math.abs(x - left) < 30 && y < top - 4).map(o => o[1])), right = Math.min(Infinity, ...same.filter(([x]) => x > left + 90).map(o => o[0] - 4));
      let last = null, text = '';
      for (const t of (await pg.getTextContent()).items) {
        if (!t.str) continue; const x = t.transform[4], y = t.transform[5];
        if (y > top + 1 || y <= next || x < left - 30 || x >= right || (last != null && last - y > 40)) continue;
        last = y; text += t.str + (t.hasEOL ? '\n' : '');
      }
      text = text.replace(/([a-z])-\n([a-z])/g, '$1$2').replace(/\s+/g, ' ').trim();
      if (text.length > 12) return { page: i + 1, text: text.slice(0, 700) };
    }
    const y = Math.max(0, 1 - top / H - .02);
    return { page: i + 1, image: await this.snapshot(i + 1, 1100, [0, Math.min(y, .68), 1, .32]) };
  }
  // The reader drags a box around a figure, table or equation.
  crop(stage) {
    return new Promise(res => {
      const veil = el('veil', stage), box = el('cropbox', veil); let s; veil.dataset.hint = 'Drag a box around a figure, table or equation';
      const done = v => { veil.remove(); removeEventListener('keydown', esc); res(v); }, esc = e => { if (e.key === 'Escape') done(); };
      addEventListener('keydown', esc);
      veil.onpointerdown = e => { const p = this.pages.find(p => { const b = p.box.getBoundingClientRect(); return e.clientY >= b.top && e.clientY <= b.bottom; }); if (!p) return done(); veil.setPointerCapture(e.pointerId); s = { p, b: p.box.getBoundingClientRect(), x: e.clientX, y: e.clientY }; };
      const at = e => { const { b } = s, c = (v, a, z) => Math.max(a, Math.min(z, v)), x1 = c(Math.min(s.x, e.clientX), b.left, b.right), x2 = c(Math.max(s.x, e.clientX), b.left, b.right), y1 = c(Math.min(s.y, e.clientY), b.top, b.bottom), y2 = c(Math.max(s.y, e.clientY), b.top, b.bottom); return [x1, y1, x2, y2]; };
      veil.onpointermove = e => { if (!s) return; const [x1, y1, x2, y2] = at(e), o = veil.getBoundingClientRect(); box.style.cssText = `left:${x1 - o.left}px;top:${y1 - o.top}px;width:${x2 - x1}px;height:${y2 - y1}px`; };
      veil.onpointerup = e => { if (!s) return; const [x1, y1, x2, y2] = at(e), { b, p } = s; if (x2 - x1 < 12 || y2 - y1 < 12) return done(); done({ page: p.n, region: [(x1 - b.left) / b.width, (y1 - b.top) / b.height, (x2 - x1) / b.width, (y2 - y1) / b.height].map(v => +v.toFixed(4)) }); };
      veil.onpointercancel = () => done();
    });
  }
  // Double tap: zoom so the tapped column fills the screen; again to zoom out.
  tapZoom(cx, cy) {
    if (this.zoom > 1.12) return this.setZoom(1);
    const p = this.pages.find(p => { const b = p.box.getBoundingClientRect(); return cy >= b.top && cy <= b.bottom; }); if (!p) return;
    const b = p.box.getBoundingClientRect(), r = this.root.getBoundingClientRect(), fx = (cx - b.left) / b.width, fy = (cy - b.top) / b.height;
    const sp = [...p.box.querySelectorAll('.textLayer span')].map(s => { const q = s.getBoundingClientRect(); return [(q.left - b.left) / b.width, (q.right - b.left) / b.width]; }).filter(([a, z]) => z - a > .18 && a <= fx + .03 && z >= fx - .03).sort((x, y) => x[1] - x[0] - y[1] + y[0]);
    let x0 = Math.max(0, fx - .25), x1 = Math.min(1, fx + .25);
    if (sp.length > 2) { const m = sp[sp.length >> 1]; x0 = m[0]; x1 = m[1]; }
    const z = Math.min(4, r.width / ((x1 - x0 + .03) * this.fit())), w = this.fit() * z;
    this.setZoom(z, { n: p.n, y: fy, top: Math.min(cy - r.top, r.height / 2), left: (x0 - .015) * w });
  }
  async snapshot(n, max = 1500, [x, y, w, k] = [0, 0, 1, 1]) {
    const pg = await this.doc.getPage(n), v = pg.getViewport({ scale: 1 }), scale = Math.min(5, max / Math.max(v.width * w, v.height * k)), vp = pg.getViewport({ scale, offsetX: -x * v.width * scale, offsetY: -y * v.height * scale });
    const cv = document.createElement('canvas'); cv.width = v.width * w * scale | 0; cv.height = v.height * k * scale | 0;
    await pg.render({ canvas: cv, canvasContext: cv.getContext('2d'), viewport: vp, background: '#fff' }).promise;
    return cv.toDataURL('image/jpeg', .85);
  }
  gestures() {
    this.ac = new AbortController(); const o = { passive: false, signal: this.ac.signal }, r = this.root; let g;
    const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const anchor = (cx, cy, k) => { // keep the point under the fingers in place
      const b = r.getBoundingClientRect(), y = r.scrollTop + cy - b.top;
      const p = [...this.pages].reverse().find(p => p.box.offsetTop <= y) || this.pages[0];
      return { n: p.n, y: (y - p.box.offsetTop) / p.box.offsetHeight, top: cy - b.top, left: (r.scrollLeft + cx - b.left) * k - (cx - b.left) };
    };
    r.addEventListener('touchstart', e => { if (e.touches.length === 2) { const t = e.touches; g = { d: dist(t), z: this.zoom, k: 1, x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 }; } }, o);
    r.addEventListener('touchmove', e => {
      if (!g || e.touches.length !== 2) return; e.preventDefault();
      g.k = Math.max(.5 / g.z, Math.min(5 / g.z, dist(e.touches) / g.d));
      const b = r.getBoundingClientRect();
      this.pages.forEach(p => { if (p.near) { p.box.style.transformOrigin = `${r.scrollLeft + g.x - b.left - p.box.offsetLeft}px ${r.scrollTop + g.y - b.top - p.box.offsetTop}px`; p.box.style.transform = `scale(${g.k})`; } });
    }, o);
    const end = () => { if (!g) return; const { z, k, x, y } = g; g = null; const a = anchor(x, y, k); this.pages.forEach(p => { p.box.style.transform = ''; }); if (Math.abs(k - 1) > .03) this.setZoom(z * k, a); };
    let tap;
    r.addEventListener('touchend', e => {
      if (g || e.touches.length || e.changedTouches.length !== 1) { tap = null; return; }
      const t = e.changedTouches[0], now = Date.now();
      if (tap && now - tap.t < 320 && Math.hypot(t.clientX - tap.x, t.clientY - tap.y) < 26) { e.preventDefault(); tap = null; this.tapZoom(t.clientX, t.clientY); }
      else tap = e.target.closest?.('a') ? null : { t: now, x: t.clientX, y: t.clientY };
    }, o);
    r.addEventListener('touchend', end, o); r.addEventListener('touchcancel', end, o);
    r.addEventListener('wheel', e => { if (!e.ctrlKey) return; e.preventDefault(); const k = Math.exp(-e.deltaY * .008), z = Math.max(.5, Math.min(5, this.zoom * k)); const a = anchor(e.clientX, e.clientY, z / this.zoom); this.zoom = z; clearTimeout(this.wt); this.wt = setTimeout(() => this.layout(a), 60); }, o);
  }
}
