// Tiny DOM helpers.
export function h(tag, props, ...kids) {
  const [name, ...cls] = tag.split('.'), e = document.createElement(name || 'div');
  if (cls.length) e.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'html') e.innerHTML = v;
    else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'disabled') e[k] = v;
    else if (k === 'style') e.style.cssText = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat(3).filter(k => k != null && k !== false));
  return e;
}
const P = {
  menu: 'M3 6h18M3 12h18M3 18h18', plus: 'M12 5v14M5 12h14', back: 'M15 5l-7 7 7 7', x: 'M6 6l12 12M18 6L6 18',
  more: 'M5 12h.01M12 12h.01M19 12h.01', search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l5 5', zin: 'M12 6v12M6 12h12', zout: 'M6 12h12',
  gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5', sync: 'M20 11a8 8 0 0 0-14-4L4 9M4 4v5h5M4 13a8 8 0 0 0 14 4l2-2M20 20v-5h-5',
  send: 'M12 19V5M6 11l6-6 6 6', stop: 'M7 7h10v10H7z', chat: 'M4 5h16v11H10l-5 4v-4H4z', note: 'M5 4h14v16H5zM8 9h8M8 13h5', pen: 'M4 20h16M7 16l9-12 4 3-9 9zM7 16l4 0',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01', up: 'M6 15l6-6 6 6', down: 'M6 9l6 6 6-6', crop: 'M6 2v16h16M2 6h16v16', star: 'M12 4l2.5 5.2 5.5.7-4 3.9 1 5.6-5-2.8-5 2.8 1-5.6-4-3.9 5.5-.7z', undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
};
export const icon = n => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.classList.add('ic'); const p = document.createElementNS(s.namespaceURI, 'path'); p.setAttribute('d', P[n]); s.append(p); return s; };
export const ib = (n, label, onclick, cls = '') => h('button' + cls, { type: 'button', 'aria-label': label, title: label, onclick }, icon(n));

export function toast(msg, action) {
  const t = h('div.toast', null, h('span', null, msg), action && h('button', { type: 'button', onclick: () => { t.remove(); action[1](); } }, action[0]));
  document.getElementById('toasts').append(t);
  if (!action?.[2]) setTimeout(() => t.remove(), action ? 9000 : 4500);
  return () => t.remove();
}
// A dialog resolves with the pressed button's value, or undefined when dismissed.
export function dialog(title, body, buttons = [], { wide } = {}) {
  return new Promise(res => {
    const d = h('dialog' + (wide ? '.wide' : ''), { 'aria-label': title },
      h('form', { method: 'dialog', onsubmit: e => { e.preventDefault(); const b = e.submitter; finish(b?.value); } },
        h('header', null, h('h2', null, title), ib('x', 'Close', () => finish())),
        h('div.dbody', null, body),
        buttons.length ? h('footer', null, buttons.map(([label, value, cls]) => h('button.btn' + (cls ? '.' + cls : ''), { type: 'submit', value, formnovalidate: cls === 'danger' }, label))) : null));
    let done; const finish = v => { if (done) return; done = true; d.close(); d.remove(); res(v); };
    d.addEventListener('cancel', e => { e.preventDefault(); finish(); });
    d.addEventListener('pointerdown', e => { if (e.target === d) finish(); });
    d.finish = finish;
    document.body.append(d); d.showModal();
  });
}
export const field = (label, input, hint) => h('label.field', null, h('span', null, label), input, hint && h('small', null, hint));
export const debounce = (f, ms) => { let t, a; const g = (...x) => { a = x; clearTimeout(t); t = setTimeout(() => { t = 0; f(...a); }, ms); }; g.flush = () => { if (t) { clearTimeout(t); t = 0; f(...a); } }; return g; };
export async function copy(t) { try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { toast('Copying was blocked by the browser.'); } }
export function download(blob, name) { const u = URL.createObjectURL(blob), a = h('a', { href: u, download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000); }
