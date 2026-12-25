// The reading screen: PDF on one side; assistant, notes, highlights and contents on the other.
import * as db from './db.js';
import { h, icon, ib, toast, dialog, field, debounce, copy } from './ui.js';
import { Viewer } from './pdf.js';
import { chatPanel } from './chat.js';
import { ensureText, editPaper } from './app.js';
import { showBib, makeCards, editCard, reader as speaker } from './extra.js';
const { cfg } = db;
export let current = null;

export async function openReader(app, id, startPage) {
  const paper = () => db.find(id), narrow = matchMedia('(max-width: 820px)');
  let closed = false, tab = 'chat', outline = null, sel = null, texts = null;
  const pdf = h('div.pdf', { tabindex: '0', 'aria-label': 'Paper' }), title = h('span.ttl'), pageIn = h('input', { inputmode: 'numeric', 'aria-label': 'Page number', onchange: () => { const n = +pageIn.value; if (n >= 1 && n <= paper().pages) v.go(n); else pageIn.value = v.page; }, onfocus: () => pageIn.select() });
  const back = ib('undo', 'Back to where you were', () => v.goBack(), '.jumpback'); back.hidden = true;
  const savePos = debounce(n => { if (db.find(id)) db.save({ id: 'pos-' + id, type: 'pos', paperId: id, page: n }); }, 1200);
  const v = new Viewer(pdf, { onPage: n => { pageIn.value = n; savePos(n); chat.pageChanged(n); }, onJump: () => { back.hidden = !v.back.length; }, onLink: (d, e) => peek(d, e) });
  v.jump = n => { if (narrow.matches) show(null); v.go(n); };
  const chat = chatPanel(id, () => v);

  // ---- panel ----
  const note = h('textarea.note', { placeholder: 'Write notes here. They save as you type.', 'aria-label': 'Notes', oninput: () => saveNote() });
  const saveNote = debounce(() => db.save({ id: 'note-' + id, type: 'note', paperId: id, text: note.value }), 500);
  note.addEventListener('blur', () => saveNote.flush());
  const asMarkdown = () => { const p = paper(); return `# ${p.title}\n\n${[p.authors, p.year, p.link].filter(Boolean).join(', ')}\n\n${note.value}\n\n## Highlights\n\n${hls().map(x => `- p. ${x.page}: “${x.text}”${x.note ? `\n  ${x.note}` : ''}`).join('\n')}\n`; };
  const hls = () => db.all('highlight', x => x.paperId === id).sort((a, b) => a.page - b.page || (a.rects[0]?.[1] || 0) - (b.rects[0]?.[1] || 0));
  const notes = h('div.pane.notes', null, note, h('div.acts', null, h('button.link', { type: 'button', onclick: () => copy(asMarkdown()) }, 'Copy notes and highlights as Markdown')));
  const marks = h('div.pane.marks'), toc = h('div.pane.toc');
  const TABS = { chat: ['Assistant', 'chat', chat.el], notes: ['Notes', 'note', notes], marks: ['Highlights', 'pen', marks], toc: ['Contents', 'list', toc] };
  const body = h('div.pbody', null, Object.values(TABS).map(t => t[2]));
  const tabs = h('div.tabs', { role: 'tablist' }, Object.entries(TABS).map(([k, [l, i]]) => h('button', { type: 'button', role: 'tab', 'data-k': k, onclick: () => show(narrow.matches && tab === k && app.classList.contains('sheet') ? null : k) }, icon(i), h('span', null, l))));
  const grip = h('button.grip', { type: 'button', 'aria-label': 'Make the panel taller or shorter', onclick: () => app.classList.toggle('tall') });
  const panel = h('section.panel', { 'aria-label': 'Study panel' }, grip, body);
  const split = h('div.split', { role: 'separator', 'aria-label': 'Resize panel', onpointerdown: e => { split.setPointerCapture(e.pointerId); const mv = m => app.style.setProperty('--pw', Math.max(300, Math.min(innerWidth * .65, innerWidth - m.clientX)) + 'px'); split.addEventListener('pointermove', mv); split.addEventListener('pointerup', () => { split.removeEventListener('pointermove', mv); db.saveCfg({ panelWidth: app.style.getPropertyValue('--pw') }); }, { once: true }); } });
  function show(k) {
    app.classList.toggle('sheet', !!k); if (!k) app.classList.remove('tall');
    if (k) tab = k;
    tabs.querySelectorAll('button').forEach(b => b.setAttribute('aria-selected', b.dataset.k === tab && (!narrow.matches || !!k)));
    Object.entries(TABS).forEach(([n, t]) => { t[2].hidden = n !== tab; });
    if (tab === 'marks') drawMarks(); if (tab === 'toc') drawToc(); if (k === 'chat') chat.scrollEnd();
  }
  function drawMarks() {
    const list = hls();
    const cards = db.all('card', c => c.paperId === id);
    marks.replaceChildren(h('div.btns', null, h('button.btn', { type: 'button', onclick: e => makeCards(id, e.target) }, 'Make review cards'), h('button.btn', { type: 'button', onclick: () => editCard(id) }, 'Add a card')), list.length ? h('ul', null, list.map(x => h('li', { 'data-c': x.color }, h('button', { type: 'button', onclick: () => { v.jump(x.page); } }, h('q', null, x.text), x.note && h('span', null, x.note), h('small', null, `Page ${x.page}`)), ib('more', 'Edit highlight', () => editMark(x), '.rowbtn')))) : h('p.hint', null, 'Select text in the paper and choose Highlight. Your highlights and their comments collect here.'), cards.length ? h('details.cards', null, h('summary', null, `Review cards (${cards.length})`), h('ul', null, cards.map(c => h('li', null, h('button', { type: 'button', onclick: () => editCard(id, c) }, h('b', null, c.q), h('span', null, c.a)))))) : '');
  }
  // ---- reference popup, box tool, reading aloud ----
  let pop = null, speech = null;
  const closePop = () => { pop?.remove(); pop = null; };
  async function peek(dest, e) {
    closePop(); const at = [e.clientX, e.clientY], r = await v.peek(dest).catch(() => null); if (closed) return;
    if (!r) return v.goDest(dest);
    pop = h('div.peek', { role: 'dialog', 'aria-label': 'Reference' }, r.text ? h('p', null, r.text) : h('img', { src: r.image, alt: `Page ${r.page}` }), h('div.acts', null, h('button.link', { type: 'button', onclick: () => { closePop(); v.goDest(dest); } }, `Go to page ${r.page}`), r.text && h('a.link', { href: 'https://scholar.google.com/scholar?q=' + encodeURIComponent(r.text.replace(/^\[\d+\]\s*/, '').slice(0, 250)), target: '_blank', rel: 'noopener noreferrer' }, 'Find it'), r.text && h('button.link', { type: 'button', onclick: () => copy(r.text) }, 'Copy'), h('button.link', { type: 'button', onclick: closePop }, 'Close')));
    document.body.append(pop);
    if (!narrow.matches) { const b = pdf.getBoundingClientRect(); pop.style.left = Math.max(b.left + 8, Math.min(at[0] - pop.offsetWidth / 2, b.right - pop.offsetWidth - 8)) + 'px'; pop.style.top = (at[1] + 16 + pop.offsetHeight > b.bottom ? Math.max(b.top + 8, at[1] - pop.offsetHeight - 14) : at[1] + 16) + 'px'; }
  }
  const outside = e => { if (pop && !pop.contains(e.target)) closePop(); };
  document.addEventListener('pointerdown', outside);
  async function box() {
    if (!v.doc) return; if (narrow.matches) show(null); closePop();
    const r = await v.crop(stage); if (!r) return;
    r.thumb = await v.snapshot(r.page, 420, r.region); show('chat'); chat.quote(r);
  }
  function listen() { if (speech) return speech.end(); if (!texts) return toast('The text is still loading.'); if (!window.speechSynthesis) return toast('This browser cannot read aloud.'); speech = speaker(() => texts, v, () => { speech = null; }); if (speech) stage.append(speech.bar); }
  const explainPage = () => { show('chat'); chat.submit('Explain this page: its main point, any figure, table or equation on it, and what to take from it.', { label: `Explain page ${v.page}`, page: v.page, image: true }); };
  async function setStatus(s) {
    await db.patch(id, { status: s }); if (s !== 'read') return;
    const t = h('textarea', { rows: 4, placeholder: 'The idea, what convinced you, and what you doubt' });
    const r = await dialog('What did you take from it?', [h('p', null, 'Three lines in your own words help you remember it.'), t], [['Skip', ''], ['Save', 'ok'], ['Save and check with AI', 'ai', 'main']]);
    const x = t.value.trim(); if (!r || !x) return;
    const n = note.value; await db.save({ id: 'note-' + id, type: 'note', paperId: id, text: `${n ? n.trimEnd() + '\n\n' : ''}## What I took from it\n\n${x}` });
    if (r === 'ai') { show('chat'); chat.submit(`I finished the paper. This is my summary:\n\n${x}\n\nCheck it against the paper. What is right, what is wrong or too strong, and what is the most important thing I missed? Be direct.`, { label: 'Check my summary: ' + x }); }
  }
  async function more() {
    const s = paper().status, r = await dialog('Tools', h('div.menu2', null, [['explain', `Explain page ${v.page}`], ['listen', speech ? 'Stop reading aloud' : 'Read aloud from this page'], ['find', 'Find in paper'], s !== 'read' ? ['read', 'Mark as read'] : ['reading', 'Mark as still reading'], ['bib', 'BibTeX'], ['details', 'Paper details']].map(([k, l]) => h('button', { type: 'submit', value: k }, l))));
    ({ explain: explainPage, listen, find: () => findBar(true), read: () => setStatus('read'), reading: () => setStatus('reading'), bib: () => showBib([paper()], paper().title), details: () => editPaper(id) })[r]?.();
  }
  async function drawToc() {
    if (!v.doc) return;
    outline ??= await v.doc.getOutline().catch(() => null) || [];
    const items = o => h('ul', null, o.map(i => h('li', null, h('button', { type: 'button', onclick: () => { if (narrow.matches) show(null); i.dest && v.goDest(i.dest); } }, i.title), i.items?.length ? items(i.items) : null)));
    toc.replaceChildren(outline.length ? items(outline) : h('p.hint', null, 'This PDF has no built-in contents. Ask the assistant to “walk me through it” instead.'));
  }
  async function editMark(x) {
    const n = h('textarea', { rows: 3 }); n.value = x.note || ''; let color = x.color;
    const r = await dialog('Highlight', [h('blockquote', null, x.text), field('Comment', n), h('fieldset.swatches', null, h('legend', null, 'Colour'), [['yellow', '#ffd83d'], ['green', '#8fdc8a'], ['blue', '#8cc8ff'], ['pink', '#ffa6c9']].map(([k, c]) => h('label', { style: `--c:${c}` }, h('input', { type: 'radio', name: 'c', checked: k === color, 'aria-label': k, onchange: () => { color = k; } }))))], [['Remove', 'del', 'danger'], ['Ask about it', 'ask'], ['Save', 'ok', 'main']]);
    if (r === 'del') await db.remove(x.id);
    if (r === 'ok') await db.patch(x.id, { note: n.value.trim(), color });
    if (r === 'ask') { show('chat'); chat.quote(x); }
  }

  // ---- selecting text ----
  const act = f => () => { if (!sel) return; const s = sel; getSelection().removeAllRanges(); hideBar(); f(s); };
  const askSel = (text, label) => act(s => { show('chat'); chat.submit(text, { label, quote: s.text, page: s.page, image: true }); });
  const bar = h('div.selbar', { hidden: true, role: 'toolbar', 'aria-label': 'Selected text', onpointerdown: e => e.preventDefault() },
    h('button', { type: 'button', onclick: askSel('Explain this passage: what it says, why it is here, and how it connects to the rest of the paper.', 'Explain this passage') }, 'Explain'),
    h('button', { type: 'button', onclick: askSel('Say this in simple words, with a small concrete example.', 'Say it in simple words') }, 'Simplify'),
    h('button', { type: 'button', onclick: askSel('Explain every symbol and term in this, one by one, then say what the whole thing means.', 'Explain the symbols') }, 'Symbols'),
    h('button', { type: 'button', onclick: act(s => { show('chat'); chat.quote(s); }) }, 'Ask…'),
    h('button.mark', { type: 'button', onclick: act(s => db.save({ id: db.uid(), type: 'highlight', paperId: id, page: s.page, text: s.text, rects: s.rects, color: 'yellow', note: '', createdAt: Date.now() })) }, 'Highlight'));
  const hideBar = () => { bar.hidden = true; sel = null; };
  const onSel = debounce(() => {
    const s = v.doc && v.selection(); if (!s) return hideBar();
    sel = s; bar.hidden = false;
    if (narrow.matches || matchMedia('(pointer: coarse)').matches) { bar.classList.add('dock'); bar.style.cssText = ''; return; }
    bar.classList.remove('dock');
    const w = bar.offsetWidth, r = pdf.getBoundingClientRect(); let top = s.box.top - bar.offsetHeight - 8; if (top < r.top + 4) top = Math.min(s.box.bottom + 8, r.bottom - bar.offsetHeight - 8);
    bar.style.left = Math.max(r.left + 6, Math.min(s.box.left + s.box.width / 2 - w / 2, r.right - w - 6)) + 'px'; bar.style.top = top + 'px';
  }, 200);
  document.addEventListener('selectionchange', onSel);
  pdf.addEventListener('scroll', () => { if (!bar.hidden && !bar.classList.contains('dock')) onSel(); }, { passive: true });
  pdf.addEventListener('click', e => { if (!getSelection().isCollapsed || e.target.closest('a')) return; const x = v.highlightAt(e); if (x) editMark(x); });

  // ---- find in paper ----
  let found = [], at = 0;
  const fIn = h('input', { type: 'search', placeholder: 'Find in paper', 'aria-label': 'Find in paper', oninput: debounce(() => doFind(), 200), onkeydown: e => { if (e.key === 'Enter') step(e.shiftKey ? -1 : 1); if (e.key === 'Escape') { e.preventDefault(); findBar(false); } } }), fN = h('span', { role: 'status' });
  const finder = h('div.finder', { hidden: true }, fIn, fN, ib('up', 'Previous', () => step(-1)), ib('down', 'Next', () => step(1)), ib('x', 'Close find', () => findBar(false)));
  function findBar(on) { finder.hidden = !on; if (on) fIn.focus(); else { v.find(''); fIn.value = ''; fN.textContent = ''; found = []; } }
  async function doFind() { const q = fIn.value.trim().toLowerCase(); texts ??= await ensureText(id); v.find(q.length > 1 ? q : ''); found = q.length > 1 ? texts.flatMap((t, i) => t.toLowerCase().replace(/\s+/g, ' ').includes(q) ? [i + 1] : []) : []; at = Math.max(0, found.findIndex(n => n >= v.page)); if (found.length) step(0); else fN.textContent = q.length > 1 ? 'Not found' : ''; }
  function step(d) { if (!found.length) return; at = (at + d + found.length) % found.length; fN.textContent = `Page ${found[at]} (${at + 1} of ${found.length})`; v.go(found[at], { remember: false }); }

  const status = h('select.st', { 'aria-label': 'Reading status', onchange: () => setStatus(status.value) }, [['unread', 'To read'], ['reading', 'Reading'], ['read', 'Read']].map(([k, l]) => h('option', { value: k }, l)));
  const thisPage = h('button.btn.explain', { type: 'button', onclick: explainPage }, 'Explain page');
  const stage = h('div.stage', null, finder, pdf, back);
  app.className = 'read'; if (cfg.panelWidth) app.style.setProperty('--pw', cfg.panelWidth);
  app.replaceChildren(
    h('header.bar', null, ib('back', 'Back to library', () => { location.hash = '#/' + (paper()?.topicId ? `topic/${paper().topicId}` : paper()?.themeId ? `theme/${paper().themeId}` : ''); }), h('button.name', { type: 'button', title: 'Paper details', onclick: () => editPaper(id) }, title), status,
      h('span.pg', null, pageIn, h('span', null, `of ${paper().pages}`)), h('span.zoom', null, ib('zout', 'Smaller', () => v.setZoom(v.zoom / 1.2)), ib('zin', 'Larger', () => v.setZoom(v.zoom * 1.2))), ib('search', 'Find in paper', () => findBar(finder.hidden), '.findbtn'), ib('crop', 'Ask about a figure, table or equation', box), thisPage, ib('more', 'More tools', more)),
    h('div.work', null, stage, split, h('div.side2', null, tabs, panel)), bar);
  const refresh = () => { const p = paper(); if (!p) return; title.textContent = p.title; status.value = p.status; v.setHighlights(hls()); if (tab === 'marks') drawMarks(); if (document.activeElement !== note) note.value = db.find('note-' + id)?.text || ''; };
  const keys = e => { if ((e.ctrlKey || e.metaKey) && e.key === 'f' && !document.querySelector('dialog')) { e.preventDefault(); findBar(true); } };
  addEventListener('keydown', keys);
  refresh(); show(narrow.matches ? null : 'chat'); chat.draw();
  const page = startPage || db.find('pos-' + id)?.page || 1; pageIn.value = page;
  current = { id, chat, refresh, async close() { closed = true; closePop(); speech?.end(); document.removeEventListener('pointerdown', outside); current = null; removeEventListener('keydown', keys); document.removeEventListener('selectionchange', onSel); saveNote.flush(); savePos.flush(); chat.close(); v.destroy(); app.style.removeProperty('--pw'); } };
  const mine = current;
  (async () => {
    const buf = await db.get('files', id);
    if (closed) return;
    if (!buf) return pdf.replaceChildren(h('p.empty', null, 'This PDF is not on this device yet. Connect to the internet and sync to get it. Your notes and conversation are here already.'));
    try { await v.open(buf, { page }); chat.pageChanged(v.page); refresh(); ensureText(id).then(t => { texts = t; }, () => {}); if (tab === 'toc') drawToc(); if (paper().status === 'unread') db.patch(id, { status: 'reading' }); }
    catch (e) { console.error(e); if (!closed) pdf.replaceChildren(h('p.empty', null, `This PDF could not be opened. ${e.message}`)); }
  })();
  return mine;
}
db.onChange(r => {
  if (!current || (r.paperId !== current.id && r.id !== current.id)) return;
  if (r.type === 'message') current.chat.draw(); else if (r.type !== 'pos') current.refresh();
});
