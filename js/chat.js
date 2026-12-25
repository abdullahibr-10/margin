// Questions and answers. Questions asked offline wait on the device and are sent when a connection returns.
import * as db from './db.js';
import { h, icon, ib, toast, copy } from './ui.js';
import { active, ready, isLocal, ask, systemPrompt, systemPromptSet, paperContext, QUICK, SET_QUICK, Unreachable } from './ai.js';
import { openPdf, Viewer } from './pdf.js';
import { render } from './md.js';
import { ensureText, editPaper } from './app.js';
import { openSettings } from './settings.js';
const { cfg } = db;
const live = new Map(); // question id -> { ctrl, text }
const watchers = new Set();
const ping = m => watchers.forEach(f => f(m));

async function pageImage(paperId, n, region) {
  const doc = await openPdf(await db.get('files', paperId));
  try { return await Viewer.prototype.snapshot.call({ doc }, n, 1500, region); } finally { doc.loadingTask.destroy(); }
}
const wire = m => (m.region ? `(I marked an area on page ${m.page} of the paper: a figure, table or equation.)\n\n` : '') + (m.quote ? `Selected text on page ${m.page}:\n"""${m.quote}"""\n\n` : '') + m.text + (m.page && !m.quote && !m.region ? `\n\n(I am looking at page ${m.page}.)` : '');

export async function send(paperId, { text, label, quote, page, image, region, thumb, papers }) {
  const m = await db.save({ id: db.uid(), type: 'message', paperId, role: 'user', text, label, quote, page, region, thumb, papers, image: !!image, createdAt: Date.now(), status: 'queued', deviceId: cfg.deviceId });
  answer(m.id); return m;
}
async function setContext(ids, budget, question) {
  const out = [], share = Math.max(2500, budget / ids.length | 0);
  for (const [i, id] of ids.entries()) {
    if (!db.find(id)) continue;
    const mine = [db.find('note-' + id)?.text, ...db.all('highlight', x => x.paperId === id).map(x => `Highlight, p. ${x.page}: ${x.text}${x.note ? ` (my comment: ${x.note})` : ''}`)].filter(Boolean).join('\n').slice(0, share * .2);
    const text = await ensureText(id).then(t => paperContext(t, share - mine.length, { question }), () => '(The text of this paper is not on this device.)');
    out.push(`===== P${i + 1}: ${db.find(id).title} =====\n${text}${mine ? `\n<reader_notes>\n${mine}\n</reader_notes>` : ''}`);
  }
  return out.join('\n\n');
}
export async function answer(id) {
  if (live.has(id)) return;
  const m = db.find(id), p = active(), set = m?.papers?.map(db.find).filter(Boolean), paper = m && !set && db.find(m.paperId); if (!paper && !set?.length) return;
  if (!ready(p) || (!navigator.onLine && !isLocal(p))) { if (m.status !== 'queued') await db.patch(id, { status: 'queued' }); return ping(m); }
  let used = p;
  const job = { ctrl: new AbortController(), text: '' }; live.set(id, job);
  await db.patch(id, { status: 'sending', error: undefined });
  try {
    const question = `${m.text} ${m.quote || ''}`, context = set ? await setContext(m.papers, p.budget, question) : paperContext(await ensureText(m.paperId), p.budget, { page: m.page || 1, question }), past = db.all('message', x => x.paperId === m.paperId).sort((a, b) => a.createdAt - b.createdAt);
    const msgs = past.filter(x => x.role === 'user' && x.id !== id && x.createdAt < m.createdAt).flatMap(u => { const a = past.find(x => x.replyTo === u.id); return a ? [{ role: 'user', text: wire(u) }, { role: 'assistant', text: a.text }] : []; }).slice(p.budget < 50000 ? -6 : -24);
    const image = m.image && p.images ? await pageImage(m.paperId, m.page, m.region).catch(() => null) : null;
    msgs.push({ role: 'user', text: wire(m) + (image ? `\n(An image of ${m.region ? 'the marked area on' : ''} page ${m.page} is attached.)` : m.region ? '\n(No image could be attached. Say that you cannot see the area, and work from the text of that page.)' : ''), image });
    const out = await ask(p, { system: set ? systemPromptSet(m.papers.map(x => db.find(x) || { title: '(deleted)' })) : systemPrompt(paper), paper: context, msgs, onModel: x => { used = x; }, signal: job.ctrl.signal, onText: t => { job.text = t; ping(m); } });
    await finish(m, out, used);
  } catch (e) {
    live.delete(id);
    if (!db.find(id)) return;
    if (e.name === 'AbortError') { if (job.text.trim()) await finish(m, job.text + '\n\n*(Stopped.)*', p); else await db.patch(id, { status: 'failed', error: 'Stopped.' }); }
    else if (e instanceof Unreachable && !isLocal(p) && !navigator.onLine) await db.patch(id, { status: 'queued' });
    else await db.patch(id, { status: 'failed', error: e.message });
  }
  live.delete(id); ping(db.find(id));
}
async function finish(m, text, p) {
  if (!db.find(m.id)) return;
  await db.save({ id: 'a-' + m.id, type: 'message', paperId: m.paperId, role: 'assistant', replyTo: m.id, text, by: `${p.name}, ${p.model}`, createdAt: Date.now() });
  live.delete(m.id); await db.patch(m.id, { status: 'done' });
}
let flushing;
export async function flushQueue() {
  if (flushing) return; flushing = true;
  try {
    for (const m of db.all('message', x => x.status === 'queued' && x.deviceId === cfg.deviceId).sort((a, b) => a.createdAt - b.createdAt)) {
      if (!ready(active()) || (!navigator.onLine && !isLocal(active()))) break;
      await answer(m.id);
    }
  } finally { flushing = false; }
}
// Questions cut off when the app was closed mid-answer.
export const recover = () => db.all('message', m => m.status === 'sending' && m.deviceId === cfg.deviceId && !live.has(m.id)).forEach(m => db.patch(m.id, { status: 'failed', error: 'The app closed before the answer finished.' }));

// papers: a function giving the chosen paper ids when the conversation is about several papers.
export function chatPanel(paperId, viewer, { papers } = {}) {
  let quote = null; const quick = papers ? SET_QUICK : QUICK;
  const log = h('div.log', { onclick: e => { const c = e.target.closest('.cite'); if (!c) return; if (c.dataset.paper) { const pid = db.find(c.closest('[data-q]')?.dataset.q)?.papers?.[c.dataset.paper - 1]; if (db.find(pid)) location.hash = `#/paper/${pid}/${c.dataset.page}`; else toast('That paper is no longer in the library.'); } else viewer()?.jump(+c.dataset.page); } });
  const input = h('textarea', { rows: 1, placeholder: papers ? 'Ask about these papers' : 'Ask about this paper', 'aria-label': 'Your question', enterkeyhint: 'send', oninput: () => grow(), onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); submit(); } } });
  const grow = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 160) + 'px'; };
  const see = h('input', { type: 'checkbox' }), seeLabel = h('label.see', null, see, h('span'));
  const quoteBox = h('div.quoting', { hidden: true }), who = h('select', { 'aria-label': 'AI helper', onchange: async () => { if (who.value === '+') { drawWho(); return openSettings('ai'); } await db.saveCfg({ activeHelper: who.value }); drawWho(); draw(); flushQueue(); } });
  const drawWho = () => { who.replaceChildren(...cfg.helpers.map(p => h('option', { value: p.id, selected: p.id === active()?.id }, p.name + (ready(p) ? '' : ' (not set up)'))), h('option', { value: '+' }, 'Manage helpers…')); seeLabel.hidden = !!papers || !active()?.images; };
  const form = h('form.ask', { onsubmit: e => { e.preventDefault(); submit(); } }, quoteBox, h('div.line', null, input, h('button.send', { type: 'submit', 'aria-label': 'Send question' }, icon('send'))), h('div.opts', null, who, seeLabel));
  function setQuote(q) { quote = q; quoteBox.hidden = !q; if (q) quoteBox.replaceChildren(q.thumb ? h('img', { src: q.thumb, alt: `Marked area on page ${q.page}` }) : h('span', null, q.text), ib('x', 'Remove the selected text', () => setQuote(null))); }
  function submit(text = input.value.trim(), extra = {}) {
    if (!text && quote?.region) { text = 'Explain this figure, table or equation: what it shows, how to read it, and what to take from it.'; extra = { label: 'Explain this' }; }
    if (!text) return;
    if (papers && !papers().length) return toast('Tick at least one paper.');
    if (quote?.region && !active()?.images) toast('This helper cannot see images, so it will only use the page text.');
    send(paperId, { text, quote: quote?.region ? undefined : quote?.text, region: quote?.region, thumb: quote?.thumb, page: papers ? undefined : quote?.page || viewer().page, image: !papers && (see.checked || !!quote), papers: papers?.(), ...extra });
    if (text === input.value.trim()) { input.value = ''; grow(); } setQuote(null); stick = true;
  }
  let stick = true;
  log.addEventListener('scroll', () => { stick = log.scrollHeight - log.scrollTop - log.clientHeight < 60; }, { passive: true });
  const cache = new Map();
  function bubble(a) {
    if (cache.get(a.id)?.src === a.text) return cache.get(a.id).el;
    const e = h('article.answer', { 'data-q': a.replyTo }, h('div.md', { html: render(a.text) }), h('div.acts', null, h('button.link', { type: 'button', onclick: () => copy(a.text) }, 'Copy'), !papers && h('button.link', { type: 'button', onclick: async () => { const n = db.find('note-' + paperId)?.text || ''; await db.save({ id: 'note-' + paperId, type: 'note', paperId, text: (n ? n.trimEnd() + '\n\n' : '') + a.text }); toast('Added to notes'); } }, 'Add to notes'), h('span', null, a.by)));
    cache.set(a.id, { src: a.text, el: e }); return e;
  }
  function draw() {
    const ms = db.all('message', m => m.paperId === paperId).sort((a, b) => a.createdAt - b.createdAt), qs = ms.filter(m => m.role === 'user'), y = log.scrollTop;
    see.nextSibling.textContent = `Show it page ${viewer()?.page || 1}`;
    const setup = !ready(active()) && h('div.setup', null, h('p', null, 'No AI helper is connected on this device. Questions you ask are kept and answered once you connect one.'), h('button.btn.main', { type: 'button', onclick: () => openSettings('ai') }, 'Connect a helper'));
    if (!qs.length) { log.replaceChildren(...[setup, h('div.starters', null, h('p', null, papers ? 'Ask one question across all ticked papers, or start here:' : 'Select any passage to have it explained, or start here:'), quick.map(([l, t]) => h('button', { type: 'button', onclick: () => submit(t, { label: l }) }, l)))].filter(Boolean)); return; }
    log.replaceChildren(...qs.flatMap(q => {
      const a = ms.find(x => x.replyTo === q.id), job = live.get(q.id);
      const out = [h('div.question', null, q.thumb && h('img.thumb', { src: q.thumb, alt: `Marked area on page ${q.page}` }), q.quote && h('blockquote', null, h('button.cite', { type: 'button', 'data-page': q.page }, `p. ${q.page}`), ' ', q.quote), h('p', null, q.label || q.text))];
      if (a) out.push(bubble(a));
      else if (job) out.push(h('article.answer', null, h('div.md', { html: job.text ? render(job.text) : '<p class="wait">Reading the paper…</p>' }), h('div.acts', null, h('button.link', { type: 'button', onclick: () => job.ctrl.abort() }, 'Stop'))));
      else if (q.status === 'queued') out.push(h('p.status', null, q.deviceId !== cfg.deviceId ? 'Waiting on your other device. ' : ready(active()) ? 'Waiting for internet. It will be answered automatically. ' : 'Waiting for an AI helper. ', h('button.link', { type: 'button', onclick: () => navigator.onLine || isLocal(active()) ? answer(q.id) : toast('Still offline') }, 'Try now')));
      else out.push(h('p.status.bad', null, (q.error || 'No answer.') + ' ', h('button.link', { type: 'button', onclick: () => answer(q.id) }, 'Try again')));
      return out;
    }), ...(setup ? [setup] : []), h('details.more', null, h('summary', null, 'More to try'), h('div.starters', null, quick.map(([l, t]) => h('button', { type: 'button', onclick: () => submit(t, { label: l }) }, l)), h('button', { type: 'button', onclick: async () => { for (const m of ms) { live.get(m.id)?.ctrl.abort(); await db.remove(m.id); } } }, 'Clear this conversation'))));
    log.scrollTop = stick ? log.scrollHeight : y;
  }
  let raf; const tick = m => { if (!m || m.paperId === paperId) { cancelAnimationFrame(raf); raf = requestAnimationFrame(draw); } };
  watchers.add(tick); drawWho();
  return { el: h('div.pane.chat', null, log, form), draw, submit, refresh: () => { drawWho(); draw(); },
    quote(q) { setQuote(q); input.focus(); }, pageChanged(n) { see.nextSibling.textContent = `Show it page ${n}`; }, scrollEnd() { stick = true; draw(); }, close() { watchers.delete(tick); cancelAnimationFrame(raf); } };
}
