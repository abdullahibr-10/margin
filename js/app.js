import * as db from './db.js';
import { h, icon, ib, toast, dialog, field, debounce, copy } from './ui.js';
import { openPdf, extract, guessMeta } from './pdf.js';
import { active, ready, ask, PRESETS } from './ai.js';
import { openReader } from './reader.js';
import { openSettings } from './settings.js';
import * as chat from './chat.js';
import * as sync from './sync.js';
import { addArxiv, poll, showBib, sortWithAI, openAsk, openReview, dueCards } from './extra.js';
const { cfg } = db, app = document.getElementById('app');
export const COLORS = ['#c2412d', '#b86e00', '#4f7a1f', '#0b7a6b', '#1c6fb5', '#5b51c9', '#a03c93', '#5f6b76'];
const STATUS = { unread: 'To read', reading: 'Reading', read: 'Read' };
const byName = (a, b) => a.name.localeCompare(b.name);

// ---- boot ----
await db.load();
await db.loadCfg({ helpers: [{ id: 'gemini', ...PRESETS.gemini, key: '' }], activeHelper: 'gemini', about: '', look: 'auto', dimPages: false, sync: null });
if (cfg.helpers.length === 1 && cfg.helpers[0].id === 'claude' && !cfg.helpers[0].key) await db.saveCfg({ helpers: [{ id: 'gemini', ...PRESETS.gemini, key: '' }], activeHelper: 'gemini' });
export function applyLook() { document.documentElement.dataset.look = cfg.look; document.documentElement.classList.toggle('dim', !!cfg.dimPages); }
applyLook();
const fitHeight = () => { const v = window.visualViewport; document.documentElement.style.setProperty('--h', (v ? v.height : innerHeight) + 'px'); document.documentElement.classList.toggle('kbd', !!v && innerHeight - v.height > 120); scrollTo(0, 0); };
visualViewport?.addEventListener('resize', fitHeight); fitHeight();
navigator.storage?.persist?.();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').then(reg => {
  const offer = w => w && navigator.serviceWorker.controller && toast('A new version of Margin is ready.', ['Update', () => { navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true }); w.postMessage('update'); }, true]);
  offer(reg.waiting);
  reg.addEventListener('updatefound', () => { const w = reg.installing; w.addEventListener('statechange', () => w.state === 'installed' && offer(w)); });
}).catch(() => {});

// ---- sync ----
let syncState = '';
export async function syncNow(loud, quiet) {
  if (!sync.configured()) return loud && openSettings('sync');
  if (!navigator.onLine) { if (loud) toast('You are offline. Changes will sync later.'); return; }
  const show = s => { syncState = s; document.querySelectorAll('.syncline').forEach(e => { e.textContent = s || syncText(); }); };
  try {
    const { skipped } = await sync.run(show);
    show('');
    if (skipped.length) toast(`Not synced: ${skipped.join(', ')}`);
    else if (loud && !quiet) toast('Everything is synced');
    for (const p of db.all('paper')) if (await db.get('files', p.id)) await ensureText(p.id).catch(() => {});
  } catch (e) { show(''); if (loud) toast(e.message); else console.warn(e); }
}
const syncText = () => syncState || (sync.configured() ? cfg.lastSync ? `Synced ${new Date(cfg.lastSync).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}` : 'Not synced yet' : 'Only on this device');
const syncSoon = debounce(() => syncNow(), 15000);
const redraw = debounce(() => { if (!reader) library(); }, 60);
db.onChange((r, remote) => { if (!remote && r.type !== 'pos' && sync.configured()) syncSoon(); redraw(); });
addEventListener('online', () => { chat.flushQueue(); syncNow(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { chat.flushQueue(); syncNow(); } });

// ---- papers ----
export async function ensureText(id, onPage) {
  let t = await db.get('texts', id); if (t) return t;
  const buf = await db.get('files', id); if (!buf) throw new Error('The PDF is not on this device yet. Sync to get it.');
  const doc = await openPdf(buf);
  try { t = await extract(doc, onPage); } finally { doc.loadingTask.destroy(); }
  await db.set('texts', id, t); return t;
}
const here = () => filter.kind === 'topic' ? { themeId: db.find(filter.id)?.themeId, topicId: filter.id } : filter.kind === 'theme' ? { themeId: filter.id } : {};
const plain = s => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
async function addBuffer(buf, name, place, known) {
  const id = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join('');
  if (db.find(id)) { toast(`“${db.find(id).title}” is already in your library.`); if (!await db.get('files', id)) await db.set('files', id, buf); return; }
  const doc = await openPdf(buf), meta = await guessMeta(doc, name), text = await extract(doc), pages = doc.numPages; doc.loadingTask.destroy();
  await db.set('files', id, buf); await db.set('texts', id, text);
  // Papers from arXiv carry their number down the side of page one.
  const arxiv = known?.arxiv || text[0]?.match(/arXiv:\s*(\d{4}\.\d{4,5})(?:v\d+)?\s*\[/)?.[1] || '';
  const p = { id, type: 'paper', ...meta, year: arxiv ? '20' + arxiv.slice(0, 2) : '', link: arxiv ? `https://arxiv.org/abs/${arxiv}` : '', arxiv, status: 'unread', pages, addedAt: Date.now(), ...place };
  for (const k of ['title', 'authors', 'year']) if (known?.[k]) p[k] = known[k];
  const older = db.all('paper').find(o => (arxiv && o.arxiv === arxiv) || plain(o.title) === plain(p.title));
  if (older) toast(`This looks like another version of “${older.title}”. Both are kept.`, ['Open the older one', () => { location.hash = `#/paper/${older.id}`; }]);
  if (text.join('').length < pages * 60) toast('This PDF looks scanned. It opens, but you cannot select its text. Use the box tool to ask about parts of a page.');
  return db.save(p);
}
sync.setArrive(async (buf, w, m) => { const p = await addBuffer(buf, w.arxiv, { ...(db.find(w.themeId) && { themeId: w.themeId }), ...(db.find(w.topicId) && { topicId: w.topicId }) }, { ...m, arxiv: w.arxiv.replace(/v\d+$/, '') }); if (p) toast(`Added “${p.title}”`, ['Open', () => { location.hash = `#/paper/${p.id}`; }]); });
async function addFiles(files) {
  const pdfs = [...files].filter(f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  if (!pdfs.length) return toast('Choose PDF files.');
  const place = here();
  let last, busy;
  for (const f of pdfs) {
    try {
      busy = toast(`Adding ${f.name}…`);
      last = await addBuffer(await f.arrayBuffer(), f.name, place) || last;
    } catch (e) { toast(e.name === 'PasswordException' ? `${f.name} is password-protected. Remove the password first.` : e.name === 'QuotaExceededError' ? 'This device is out of storage.' : `Could not open ${f.name}. ${e.message}`); }
    busy?.();
  }
  if (last && pdfs.length === 1) editPaper(last.id, true);
}
const picker = h('input', { type: 'file', accept: 'application/pdf,.pdf', multiple: true, hidden: true, onchange: e => { const f = [...e.target.files]; e.target.value = ''; addFiles(f); } });
document.body.append(picker);
addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); document.body.classList.add('dropping'); } });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
addEventListener('drop', e => { document.body.classList.remove('dropping'); if (e.dataTransfer.files.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } });

function addDialog() {
  const place = here(), link = h('input', { placeholder: 'https://arxiv.org/abs/…', 'aria-label': 'arXiv link', autocapitalize: 'off', spellcheck: 'false' });
  const close = () => link.closest('dialog').finish(), go = () => { const v = link.value; close(); addArxiv(v, place); };
  link.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  dialog('Add papers', [h('button.btn.main', { type: 'button', onclick: () => { picker.click(); close(); } }, icon('plus'), 'Choose PDF files'), h('div.field', null, h('span', null, 'Or paste an arXiv link'), h('div.join', null, link, h('button.btn', { type: 'button', onclick: go }, 'Fetch')), !sync.configured() && h('small', null, 'Fetching needs sync to be set up, because arXiv blocks direct downloads by web apps.'))]);
}
export async function placeFor(themeName, topicName) {
  themeName = themeName.trim(); topicName = topicName.trim();
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  if (!themeName) return { themeId: undefined, topicId: undefined };
  const theme = db.all('theme').find(t => same(t.name, themeName)) || await db.save({ id: db.uid(), type: 'theme', name: themeName, color: COLORS[db.all('theme').length % COLORS.length] });
  if (!topicName) return { themeId: theme.id, topicId: undefined };
  const topic = db.all('topic', t => t.themeId === theme.id).find(t => same(t.name, topicName)) || await db.save({ id: db.uid(), type: 'topic', themeId: theme.id, name: topicName });
  return { themeId: theme.id, topicId: topic.id };
}
export async function editPaper(id, isNew) {
  const p = db.find(id), theme = db.find(p.themeId), topic = db.find(p.topicId);
  const topics = h('datalist', { id: 'dl-topic' });
  const fillTopics = () => { const t = db.all('theme').find(t => t.name.toLowerCase() === f.theme.value.trim().toLowerCase()); topics.replaceChildren(...db.all('topic', x => x.themeId === t?.id).sort(byName).map(x => h('option', { value: x.name }))); };
  const f = {
    title: h('textarea', { rows: 2, required: true }), authors: h('input', { value: p.authors || '' }), year: h('input', { value: p.year || '', inputmode: 'numeric' }), link: h('input', { value: p.link || '', type: 'url', placeholder: 'https://' }),
    theme: h('input', { value: theme?.name || '', list: 'dl-theme', placeholder: 'e.g. World models', oninput: () => fillTopics() }), topic: h('input', { value: topic?.name || '', list: 'dl-topic', placeholder: 'e.g. Video diffusion' }),
    due: h('input', { type: 'date', value: p.due || '' }), star: h('input', { type: 'checkbox', checked: !!p.star }),
    status: h('select', null, Object.entries(STATUS).map(([v, l]) => h('option', { value: v, selected: v === p.status }, l))),
  };
  f.title.value = p.title; fillTopics();
  const fill = h('button.btn', { type: 'button', onclick: async () => {
    const helper = active(); if (!ready(helper)) return toast('Connect an AI helper in Settings first.');
    fill.disabled = true; fill.textContent = 'Reading the first pages…';
    try {
      const pages = await ensureText(id), have = db.all('theme').map(t => `${t.name}: ${db.all('topic', x => x.themeId === t.id).map(x => x.name).join(', ') || '(no topics)'}`).join('\n');
      const out = await ask(helper, { system: 'You catalogue research papers. Answer with one JSON object and nothing else.', msgs: [{ role: 'user', text: `Return {"title","authors","year","theme","topic"} for this paper. authors is one comma-separated string. year is the publication year, or "" if not shown. theme is a broad area and topic a narrower one inside it. Reuse an existing theme and topic when one fits.\n\nExisting themes and topics:\n${have || '(none)'}\n\nFirst pages:\n${pages.slice(0, 2).join('\n').slice(0, 7000)}` }] });
      const j = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
      for (const k of ['title', 'authors', 'year', 'theme', 'topic']) if (j[k] && !((k === 'theme' || k === 'topic') && p.themeId)) f[k].value = String(j[k]);
      fillTopics();
    } catch (e) { toast(e instanceof SyntaxError ? 'The helper did not return usable details. Fill them in by hand.' : e.message); }
    fill.disabled = false; fill.textContent = 'Fill in with AI';
  } }, 'Fill in with AI');
  const v = await dialog(isNew ? 'File this paper' : 'Paper details', [
    field('Title', f.title), field('Authors', f.authors), h('div.two', null, field('Year', f.year), field('Reading status', f.status)),
    h('div.two', null, field('Theme', f.theme, 'Pick one or type a new name'), field('Topic', f.topic, 'Belongs to the theme')),
    h('div.two', null, field('Read by', f.due), h('label.check.pad', null, f.star, 'High priority')), field('Link', f.link), h('datalist', { id: 'dl-theme' }, db.all('theme').sort(byName).map(t => h('option', { value: t.name }))), topics, fill,
  ], [...(isNew ? [] : [['Delete paper', 'del', 'danger']]), ['Save', 'ok', 'main']]);
  if (v === 'del') {
    if (await dialog('Delete this paper?', h('p', null, `“${p.title}” and its notes, highlights and conversation will be removed${sync.configured() ? ' from all your synced devices' : ''}.`), [['Keep it', ''], ['Delete paper', 'yes', 'danger']]) === 'yes') { await db.deletePaper(id); location.hash = '#/'; toast('Paper deleted'); }
  } else if (v === 'ok') await db.patch(id, { title: f.title.value.trim() || p.title, authors: f.authors.value.trim(), year: f.year.value.trim(), link: /^https?:\/\//.test(f.link.value.trim()) ? f.link.value.trim() : '', due: f.due.value, star: f.star.checked, status: f.status.value, ...await placeFor(f.theme.value, f.topic.value) });
}
async function editGroup(rec, type, themeId) {
  const name = h('input', { value: rec?.name || '', required: true, autofocus: true }); let color = rec?.color || COLORS[db.all('theme').length % COLORS.length];
  const sw = type === 'theme' && h('fieldset.swatches', null, h('legend', null, 'Colour'), COLORS.map((c, i) => h('label', { style: `--c:${c}` }, h('input', { type: 'radio', name: 'c', checked: c === color, 'aria-label': `Colour ${i + 1}`, onchange: () => { color = c; } }))));
  const v = await dialog(rec ? `Edit ${type}` : `New ${type}`, [field('Name', name), sw], [...(rec ? [[`Delete ${type}`, 'del', 'danger']] : []), ['Save', 'ok', 'main']]);
  if (v === 'ok' && name.value.trim()) {
    if (rec) return db.patch(rec.id, { name: name.value.trim(), ...(sw && { color }) });
    const r = await db.save({ id: db.uid(), type, name: name.value.trim(), ...(type === 'theme' ? { color } : { themeId }) });
    location.hash = `#/${type}/${r.id}`;
  }
  if (v === 'del') {
    if (await dialog(`Delete “${rec.name}”?`, h('p', null, type === 'theme' ? 'Its topics go too. The papers stay in your library under Unsorted.' : 'The papers stay in the theme.'), [['Keep it', ''], [`Delete ${type}`, 'yes', 'danger']]) !== 'yes') return;
    for (const p of db.all('paper', p => p[type + 'Id'] === rec.id)) await db.patch(p.id, type === 'theme' ? { themeId: undefined, topicId: undefined } : { topicId: undefined });
    if (type === 'theme') for (const t of db.all('topic', t => t.themeId === rec.id)) await db.remove(t.id);
    for (const m of db.all('message', m => m.paperId === `${type}:${rec.id}`)) await db.remove(m.id);
    await db.remove(rec.id); location.hash = '#/';
  }
}

// ---- library screen ----
let filter = { kind: 'all' }, query = '', hits = null, reader = null;
const match = p => ({ all: true, reading: p.status === 'reading', unread: p.status === 'unread', unsorted: !db.find(p.themeId), theme: p.themeId === filter.id, topic: p.topicId === filter.id })[filter.kind];
const searchText = debounce(async q => {
  const found = new Map(), ql = q.toLowerCase();
  if (ql.length > 2) for (const p of db.all('paper')) {
    const pages = await db.get('texts', p.id); if (q !== query) return;
    const i = pages?.findIndex(t => t.toLowerCase().includes(ql)) ?? -1;
    if (i >= 0) { const at = pages[i].toLowerCase().indexOf(ql); found.set(p.id, { page: i + 1, text: pages[i].slice(Math.max(0, at - 60), at + 90).replace(/\s+/g, ' ') }); }
  }
  hits = found; drawList();
}, 250);

function nav(kind, id, label, n, extra) {
  const on = filter.kind === kind && filter.id === id;
  const a = h('a.row' + (on ? '.on' : ''), { href: kind === 'all' ? '#/' : `#/${kind}${id ? '/' + id : ''}`, 'aria-current': on ? 'page' : null, onclick: () => app.classList.remove('open') }, h('span.t', null, h('span', null, label)), h('span.n', null, n || ''));
  if (kind === 'theme' || kind === 'topic') { // drop a paper here
    a.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('text/paper')) { e.preventDefault(); a.classList.add('drop'); } });
    a.addEventListener('dragleave', () => a.classList.remove('drop'));
    a.addEventListener('drop', e => { const pid = e.dataTransfer.getData('text/paper'); if (!pid) return; e.preventDefault(); db.patch(pid, kind === 'theme' ? { themeId: id, topicId: undefined } : { themeId: db.find(id).themeId, topicId: id }); toast(`Moved to ${label}`); });
  }
  return h('li' + (kind === 'topic' ? '.topic' : ''), null, a, extra);
}
function library() {
  if (['theme', 'topic'].includes(filter.kind) && !db.find(filter.id)) filter = { kind: 'all' };
  const papers = db.all('paper'), n = f => papers.filter(f).length, open = app.classList.contains('open'), y = app.querySelector('.side nav')?.scrollTop, focused = document.activeElement?.id === 'q', caret = focused && document.activeElement.selectionStart, ly = app.querySelector('.list')?.scrollTop;
  app.className = 'lib' + (open ? ' open' : '');
  const themes = db.all('theme').sort(byName), unsorted = n(p => !db.find(p.themeId));
  app.replaceChildren(
    h('aside.side', { 'aria-label': 'Library' }, h('div.brand', null, h('b', null, 'Margin')),
      h('nav', null, h('ul', null, nav('all', undefined, 'All papers', papers.length), nav('reading', undefined, 'Reading now', n(p => p.status === 'reading')), nav('unread', undefined, 'To read', n(p => p.status === 'unread')), unsorted ? nav('unsorted', undefined, 'Unsorted', unsorted) : null, db.all('card').length ? nav('review', undefined, 'Review', dueCards().length) : null),
        h('div.navhead', null, h('h2', null, 'Themes'), h('button.link', { type: 'button', onclick: () => editGroup(null, 'theme') }, 'New theme')),
        themes.length ? themes.map(t => h('ul.theme', { style: `--c:${t.color}` }, nav('theme', t.id, t.name, n(p => p.themeId === t.id), ib('more', `Edit ${t.name}`, () => editGroup(t, 'theme'), '.rowbtn')),
          db.all('topic', x => x.themeId === t.id).sort(byName).map(x => nav('topic', x.id, x.name, n(p => p.topicId === x.id), ib('more', `Edit ${x.name}`, () => editGroup(x, 'topic'), '.rowbtn'))),
          h('li.topic', null, h('button.link.add', { type: 'button', onclick: () => editGroup(null, 'topic', t.id) }, 'Add topic')))) : h('p.hint', null, 'Group papers by broad theme, then by topic inside it.')),
      h('div.foot', null, h('button', { type: 'button', onclick: () => syncNow(true) }, icon('sync'), h('span.syncline', null, syncText())), h('button', { type: 'button', onclick: () => openSettings() }, icon('gear'), 'Settings'))),
    h('div.scrim', { onclick: () => app.classList.remove('open') }),
    h('main.list', null, h('header', null, ib('menu', 'Show themes', () => app.classList.add('open'), '.menu'),
      h('label.search', null, icon('search'), h('input', { id: 'q', type: 'search', placeholder: 'Search titles, notes and full text', value: query, 'aria-label': 'Search the library', oninput: e => { query = e.target.value.trim(); hits = null; drawList(); if (query) searchText(query); } })),
      h('button.btn.main', { type: 'button', onclick: addDialog }, icon('plus'), h('span', null, 'Add papers'))),
      h('div.papers')));
  drawList();
  if (y) app.querySelector('.side nav').scrollTop = y;
  if (ly) app.querySelector('.list').scrollTop = ly;
  if (focused) { const q = document.getElementById('q'); q.focus(); q.setSelectionRange(caret, caret); }
}
function drawList() {
  const box = app.querySelector('.papers'); if (!box) return;
  const ql = query.toLowerCase(), meta = p => [p.title, p.authors, p.year, db.find(p.themeId)?.name, db.find(p.topicId)?.name, db.find('note-' + p.id)?.text].join(' ').toLowerCase();
  const papers = db.all('paper').filter(p => query ? meta(p).includes(ql) || hits?.has(p.id) : match(p)).sort((a, b) => (!query && filter.kind === 'unread' ? (b.star ? 1 : 0) - (a.star ? 1 : 0) || (a.due || '9').localeCompare(b.due || '9') : 0) || b.addedAt - a.addedAt);
  const today = new Date().toLocaleDateString('sv');
  const row = p => {
    const pos = db.find('pos-' + p.id)?.page || 0, hit = query && hits?.get(p.id), topic = db.find(p.topicId), theme = db.find(p.themeId);
    const place = query || !['theme', 'topic', 'all'].includes(filter.kind) ? [theme?.name, topic?.name].filter(Boolean).join(' / ') : '';
    return h('li.paper', { draggable: 'true', style: `--c:${theme?.color || 'var(--line)'}`, ondragstart: e => { e.dataTransfer.setData('text/paper', p.id); e.dataTransfer.effectAllowed = 'move'; } },
      h('a', { href: `#/paper/${p.id}${hit ? '/' + hit.page : ''}` }, h('span.title', null, p.star && p.status !== 'read' ? h('span.star', { role: 'img', 'aria-label': 'High priority' }, icon('star')) : null, p.title),
        h('span.by', null, [p.authors, p.year].filter(Boolean).join(', ') || 'Authors not filled in'), place && h('span.by', null, place), p.due && p.status !== 'read' && h('span.by' + (p.due < today ? '.late' : ''), null, `${p.due < today ? 'Was due' : 'Read by'} ${new Date(p.due + 'T12:00').toLocaleDateString([], { day: 'numeric', month: 'short' })}`),
        hit && h('span.hit', null, `Page ${hit.page}: …${hit.text}…`)),
      h('span.state.' + p.status, null, p.status === 'reading' && pos ? `Page ${pos} of ${p.pages}` : STATUS[p.status]), ib('more', `Details of ${p.title}`, () => editPaper(p.id), '.rowbtn'));
  };
  const group = (title, ps, lvl = 'h3') => ps.length ? h('section', null, h(lvl, null, title), h('ul', null, ps.map(row))) : null;
  const heading = query ? `Results for “${query}”` : filter.kind === 'theme' || filter.kind === 'topic' ? db.find(filter.id).name : { all: 'All papers', reading: 'Reading now', unread: 'To read', unsorted: 'Unsorted' }[filter.kind];
  const topicsOf = (t, ps) => [group('No topic yet', ps.filter(p => !db.find(p.topicId))), ...db.all('topic', x => x.themeId === t.id).sort(byName).map(x => group(x.name, ps.filter(p => p.topicId === x.id)))];
  let body;
  if (!db.all('paper').length) body = h('div.empty', null, h('p', null, 'Your library is empty. Add a PDF and Margin keeps it on this device, ready to read without internet.'), h('button.btn.main', { type: 'button', onclick: addDialog }, icon('plus'), 'Add papers'), !ready(active()) && h('p', null, 'To get explanations while you read, ', h('button.link', { type: 'button', onclick: () => openSettings('ai') }, 'connect an AI helper'), '.'));
  else if (!papers.length) body = h('p.empty', null, query ? hits || query.length < 3 ? 'Nothing matches. Try fewer or different words.' : 'Searching full text…' : 'No papers here yet. Add one, or move one here from its details.');
  else if (!query && filter.kind === 'all' && db.all('theme').length) body = [group('Unsorted', papers.filter(p => !db.find(p.themeId))), ...db.all('theme').sort(byName).map(t => { const ps = papers.filter(p => p.themeId === t.id); return ps.length ? h('div.themeblock', { style: `--c:${t.color}` }, h('h2', null, h('span', null, t.name)), topicsOf(t, ps)) : null; })].filter(Boolean);
  else if (!query && filter.kind === 'theme') body = topicsOf(db.find(filter.id), papers).filter(Boolean);
  else body = h('ul', null, papers.map(row));
  const group2 = ['theme', 'topic'].includes(filter.kind), tools = !query && papers.length ? h('div.btns.tools', null,
    group2 && papers.length > 1 && h('a.btn', { href: `#/ask/${filter.kind}/${filter.id}` }, 'Ask these papers'),
    filter.kind === 'unsorted' && h('button.btn', { type: 'button', onclick: e => sortWithAI(e.target) }, 'Sort with AI'),
    h('button.btn', { type: 'button', onclick: () => showBib(papers, heading) }, 'BibTeX')) : null, want = db.all('want');
  box.replaceChildren(...[h('h1', null, heading), tools, want.length ? h('p.status', null, `Fetching from arXiv: ${want.map(w => w.arxiv).join(', ')} `, h('button.link', { type: 'button', onclick: () => want.forEach(w => db.remove(w.id)) }, 'Cancel')) : null, ...[body].flat()].filter(Boolean));
}

// ---- routing: every screen has an address, so the back button works ----
async function route() {
  document.querySelectorAll('dialog').forEach(d => d.finish?.());
  const [, kind = '', id, page] = location.hash.split('/');
  await reader?.close(); reader = null;
  if (kind === 'paper' && db.find(id)) { reader = await openReader(app, id, +page || 0); return; }
  if (kind === 'ask' && ['theme', 'topic'].includes(id) && db.find(page)) { reader = openAsk(app, id, page); return; }
  if (kind === 'review') { reader = openReview(app); return; }
  filter = ['theme', 'topic', 'reading', 'unread', 'unsorted'].includes(kind) ? { kind, id } : { kind: 'all' };
  library();
}
addEventListener('hashchange', route);
await route();
chat.recover(); chat.flushQueue(); syncNow().then(poll);
