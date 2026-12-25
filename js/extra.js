// Library-wide features: arXiv, sorting, BibTeX, questions across papers, review cards.
import * as db from './db.js';
import { h, icon, ib, toast, dialog, field, copy, download } from './ui.js';
import { askJSON } from './ai.js';
import { chatPanel } from './chat.js';
import * as sync from './sync.js';
import { ensureText, placeFor, syncNow } from './app.js';
import { openSettings } from './settings.js';
const { cfg } = db;

// ---- arXiv ----
export const arxivId = s => s.match(/(?:arxiv\.org\/(?:abs|pdf|html)\/|arxiv:|^)\s*(\d{4}\.\d{4,5}(?:v\d+)?)(?!\d)/i)?.[1];
export async function addArxiv(text, place) {
  const id = arxivId(text.trim());
  if (!id) return toast('Paste an arXiv link or number, such as 2403.01234.');
  const have = db.all('paper').find(p => p.arxiv && p.arxiv === id.replace(/v\d+$/, ''));
  if (have) return toast(`“${have.title}” is already in your library.`);
  if (!sync.configured()) return toast('arXiv does not let web apps download papers. Save the PDF and add it here, or set up sync to have it fetched for you.', ['Open the PDF', () => open(`https://arxiv.org/pdf/${id}`, '_blank', 'noopener')]);
  await db.save({ id: 'want-' + id, type: 'want', arxiv: id, deviceId: cfg.deviceId, createdAt: Date.now(), ...place });
  toast(navigator.onLine ? 'Asked GitHub to fetch it. It should appear here within a minute or two.' : 'Saved. It will be fetched when you are online.');
  await syncNow(true, true); poll();
}
let polling;
export async function poll() { // look again a few times while a paper is on its way
  if (polling) return; polling = true;
  for (const s of [25, 20, 20, 30, 45, 60, 90]) { if (!db.all('want').length || !navigator.onLine) break; await new Promise(r => setTimeout(r, s * 1000)); if (db.all('want').length) await syncNow(); }
  polling = false;
}

// ---- BibTeX ----
const tex = s => String(s || '').replace(/[\\{}]/g, '').replace(/([&%$#_])/g, '\\$1');
const names = s => (s || '').split(/\s*;\s*|\s*,\s*|\s+and\s+/).map(x => x.trim()).filter(Boolean);
export function bibtex(papers) {
  const used = new Set();
  return papers.map(p => {
    const a = names(p.authors), base = ((a[0] || 'unknown').split(' ').pop() + (p.year || '') + (p.title.match(/[A-Za-z]{4,}/)?.[0] || '')).normalize('NFD').replace(/[^A-Za-z0-9]/g, '').toLowerCase();
    let key = base; for (let i = 0; used.has(key); i++) key = base + String.fromCharCode(97 + i); used.add(key);
    const f = [['title', `{${tex(p.title)}}`], ['author', a.map(tex).join(' and ')], ['year', p.year], ['eprint', p.arxiv], ['archivePrefix', p.arxiv && 'arXiv'], ['url', p.link || (p.arxiv && `https://arxiv.org/abs/${p.arxiv}`)]].filter(x => x[1]);
    return `@misc{${key},\n${f.map(([k, v]) => `  ${k} = {${v}}`).join(',\n')}\n}`;
  }).join('\n\n') + '\n';
}
export async function showBib(papers, name) {
  const t = h('textarea.mono', { rows: 14, readonly: true, 'aria-label': 'BibTeX' }); t.value = bibtex(papers);
  const gaps = papers.filter(p => !p.authors || !p.year).length;
  const v = await dialog('BibTeX', [t, h('p.hint', null, `Entries point to the preprint, not the published venue.${gaps ? ` ${gaps} of ${papers.length} ${gaps === 1 ? 'is' : 'are'} missing authors or year.` : ''}`)], [['Copy', 'copy'], ['Download .bib', 'dl', 'main']], { wide: true });
  if (v === 'copy') copy(t.value);
  if (v === 'dl') download(new Blob([t.value], { type: 'text/plain' }), `${name.replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase() || 'papers'}.bib`);
}

// ---- sort everything in Unsorted ----
export async function sortWithAI(btn) {
  const papers = db.all('paper', p => !db.find(p.themeId)); if (!papers.length) return;
  btn.disabled = true; const say = s => { btn.textContent = s; };
  const got = new Map(), tree = db.all('theme').map(t => ({ theme: t.name, topics: db.all('topic', x => x.themeId === t.id).map(x => x.name) }));
  try {
    for (let i = 0; i < papers.length; i += 12) {
      const part = papers.slice(i, i + 12); say(`Reading ${Math.min(i + 12, papers.length)} of ${papers.length}…`);
      const list = await Promise.all(part.map(async (p, k) => ({ n: i + k, title: p.title, start: await ensureText(p.id).then(t => t[0]?.slice(0, 1300), () => '') })));
      const chosen = [...got.values()].map(x => ({ theme: x.theme, topics: [x.topic] }));
      for (const x of await askJSON(`Sort these papers into a two-level library: a broad theme, then a narrower topic inside it.\nReuse an existing theme and topic whenever one fits. Create few new ones, and never two that mean the same.\nReturn [{"n":number,"theme":string,"topic":string}] with one entry per paper.\n\nExisting: ${JSON.stringify([...tree, ...chosen])}\n\nPapers: ${JSON.stringify(list)}`)) if (papers[x.n] && typeof x.theme === 'string') got.set(+x.n, { theme: x.theme, topic: String(x.topic || '') });
    }
    const rows = papers.map((p, i) => { const g = got.get(i) || { theme: '', topic: '' }; return { p, on: h('input', { type: 'checkbox', checked: !!g.theme, 'aria-label': `File ${p.title}` }), theme: h('input', { value: g.theme, 'aria-label': 'Theme' }), topic: h('input', { value: g.topic, 'aria-label': 'Topic' }) }; });
    const v = await dialog('Check the suggestions', h('ul.sortlist', null, rows.map(r => h('li', null, h('label.check', null, r.on, h('span', null, r.p.title)), h('div.two', null, r.theme, r.topic)))), [['Cancel', ''], ['File ticked papers', 'ok', 'main']], { wide: true });
    if (v === 'ok') { let n = 0; for (const r of rows) if (r.on.checked && r.theme.value.trim()) { await db.patch(r.p.id, await placeFor(r.theme.value, r.topic.value)); n++; } toast(`${n} ${n === 1 ? 'paper' : 'papers'} filed`); }
  } catch (e) { toast(e.message); }
  btn.disabled = false; say('Sort with AI');
}

// ---- ask across a theme or topic ----
let asking = null;
export function openAsk(app, kind, id) {
  const group = db.find(id), subject = `${kind}:${id}`, papers = db.all('paper', p => p[kind + 'Id'] === id).sort((a, b) => a.addedAt - b.addedAt);
  const off = new Set(), chat = chatPanel(subject, () => null, { papers: () => papers.filter(p => !off.has(p.id)).map(p => p.id) }), count = h('span');
  const tell = () => { count.textContent = `${papers.length - off.size} of ${papers.length} papers`; };
  app.className = 'askset';
  app.replaceChildren(h('header.bar', null, ib('back', 'Back', () => { location.hash = `#/${kind}/${id}`; }), h('div.name', null, h('span.ttl', null, `Ask about ${group.name}`))),
    h('div.askwork', null, h('details.pick', { open: innerWidth > 820 }, h('summary', null, count), h('ul', null, papers.map(p => h('li', null, h('label.check', null, h('input', { type: 'checkbox', checked: true, onchange: e => { e.target.checked ? off.delete(p.id) : off.add(p.id); tell(); } }), h('span', null, p.title))))), h('p.hint', null, 'Fewer papers means more of each one is read, and a better answer.')), chat.el));
  tell(); chat.draw(); asking = { subject, chat };
  return { chat, async close() { chat.close(); asking = null; } };
}
db.onChange(r => { if (asking && r.paperId === asking.subject) asking.chat.draw(); });

// ---- review cards: spaced repetition, works offline once the cards exist ----
const DAY = 864e5;
export const dueCards = () => db.all('card', c => c.due <= Date.now() && db.find(c.paperId)).sort((a, b) => a.due - b.due);
const next = (c, g) => { const i = c.ivl || 0; return { again: 0, hard: Math.max(1, i * 1.2), good: i < 1 ? 1 : i < 3 ? 4 : i * 2.2, easy: i < 1 ? 4 : i * 3.2 }[g]; };
const when = d => d < 1 ? '10 min' : d < 30 ? `${Math.round(d)} d` : `${Math.round(d / 30)} mo`;
const addCard = (paperId, q, a, page) => db.save({ id: db.uid(), type: 'card', paperId, q, a, page: page || null, ivl: 0, due: Date.now() });
export async function editCard(paperId, c) {
  const q = h('textarea', { rows: 2 }), a = h('textarea', { rows: 4 }); q.value = c?.q || ''; a.value = c?.a || '';
  const v = await dialog(c ? 'Edit card' : 'New card', [field('Question', q), field('Answer', a)], [...(c ? [['Delete card', 'del', 'danger']] : []), ['Save', 'ok', 'main']]);
  if (v === 'del') await db.remove(c.id);
  if (v === 'ok' && q.value.trim() && a.value.trim()) c ? await db.patch(c.id, { q: q.value.trim(), a: a.value.trim() }) : await addCard(paperId, q.value.trim(), a.value.trim());
}
export async function makeCards(paperId, btn) {
  const was = btn.textContent; btn.disabled = true; btn.textContent = 'Writing questions…';
  try {
    const p = db.find(paperId), marks = db.all('highlight', x => x.paperId === paperId), note = db.find('note-' + paperId)?.text || '', pages = await ensureText(paperId);
    const src = marks.length || note ? `My highlights:\n${marks.map(m => `p. ${m.page}: ${m.text}${m.note ? ` (${m.note})` : ''}`).join('\n')}\n\nMy notes:\n${note.slice(0, 6000)}\n\nFor context, the start of the paper:\n${pages.slice(0, 2).join('\n').slice(0, 6000)}` : pages.map((t, i) => `[Page ${i + 1}]\n${t}`).join('\n').slice(0, 24000);
    const have = db.all('card', c => c.paperId === paperId).map(c => c.q);
    const list = await askJSON(`Write 4 to 8 review questions that help me remember the paper "${p.title}" for years. Ask about ideas, reasons and trade-offs, not trivia. Each answer has one to three sentences and must be supported by the text. Plain text only, no LaTeX.\nReturn [{"q":string,"a":string,"page":number}].\n${have.length ? `Do not repeat these: ${JSON.stringify(have)}\n` : ''}\n${src}`);
    const rows = list.filter(x => x.q && x.a).map(x => ({ x, on: h('input', { type: 'checkbox', checked: true }) }));
    const v = await dialog('Keep these cards?', h('ul.sortlist', null, rows.map(r => h('li', null, h('label.check', null, r.on, h('span', null, h('b', null, r.x.q), h('br'), r.x.a))))), [['Cancel', ''], ['Keep ticked cards', 'ok', 'main']], { wide: true });
    if (v === 'ok') { let n = 0; for (const r of rows) if (r.on.checked) { await addCard(paperId, String(r.x.q), String(r.x.a), +r.x.page || null); n++; } toast(`${n} cards added to Review`); }
  } catch (e) { toast(e.message); }
  btn.disabled = false; btn.textContent = was;
}
export function openReview(app) {
  const box = h('div.review'); let done = 0;
  app.className = 'askset';
  app.replaceChildren(h('header.bar', null, ib('back', 'Back to library', () => { location.hash = '#/'; }), h('div.name', null, h('span.ttl', null, 'Review'))), box);
  const draw = shown => {
    const q = dueCards(), c = q[0], all = db.all('card', c => db.find(c.paperId));
    if (!c) { const soon = Math.min(...all.map(c => c.due)); return box.replaceChildren(h('div.empty', null, h('p', null, all.length ? `${done ? 'Done for now. ' : 'Nothing is due. '}The next card comes back ${new Date(soon).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.` : 'No cards yet. Open a paper, go to Highlights, and choose “Make review cards”.'), h('a.btn', { href: '#/' }, 'Back to library'))); }
    const p = db.find(c.paperId), rate = g => async () => { const ivl = next(c, g); await db.patch(c.id, { ivl, due: Date.now() + (ivl < 1 ? 6e5 : ivl * DAY) }); if (g !== 'again') done++; draw(); };
    box.replaceChildren(h('p.hint', null, `${q.length} left`), h('h1', null, c.q), shown ? h('div.ans', null, h('p', null, c.a), h('a', { href: `#/paper/${p.id}${c.page ? '/' + c.page : ''}` }, `${p.title}${c.page ? `, page ${c.page}` : ''}`)) : null,
      shown ? h('div.rate', null, [['again', 'Forgot'], ['hard', 'Hard'], ['good', 'Good'], ['easy', 'Easy']].map(([g, l]) => h('button.btn', { type: 'button', onclick: rate(g) }, l, h('small', null, when(next(c, g)))))) : h('button.btn.main', { type: 'button', onclick: () => draw(true) }, 'Show answer'),
      h('button.link', { type: 'button', onclick: async () => { await editCard(p.id, c); draw(shown); } }, 'Edit card'));
    box.querySelector('.rate button:nth-child(3), .btn.main')?.focus();
  };
  draw();
  return { async close() {} };
}

// ---- reading aloud, with the device's own voices ----
export function reader(getPages, v, onEnd) {
  const s = window.speechSynthesis; let stop = false, rate = 1, queue = [], page;
  const load = n => { page = n; const t = getPages()?.[n - 1]; queue = t ? (t.replace(/([^\n.!?])\n(?!\n)/g, '$1 ').replace(/\[[\d,\s–-]+\]/g, '').match(/[^.!?\n]+[.!?]*/g) || []).map(x => x.trim()).filter(x => /[a-z]{3}/i.test(x)) : []; return !!t; };
  const say = () => {
    if (stop) return;
    while (!queue.length) { if (!load(page + 1)) return end(); v.go(page, { remember: false }); }
    const u = new SpeechSynthesisUtterance(queue.shift().slice(0, 600)); u.lang = 'en-US'; u.rate = rate; u.onend = say; u.onerror = e => { if (!stop && e.error !== 'interrupted' && e.error !== 'canceled') { toast('This device could not read aloud.'); end(); } }; s.speak(u);
  };
  const end = () => { if (stop) return; stop = true; s.cancel(); bar.remove(); onEnd?.(); };
  const bar = h('div.speak', null, h('span', null, 'Reading aloud'), h('button', { type: 'button', onclick: e => { rate = { 1: 1.25, 1.25: 1.5, 1.5: .8, .8: 1 }[rate]; e.target.textContent = `${rate}×`; } }, '1×'), h('button', { type: 'button', onclick: end }, 'Stop'));
  s.cancel(); load(v.page); say(); return { bar, end };
}
