import * as db from './db.js';
import { h, ib, toast, dialog, field, download } from './ui.js';
import { PRESETS, ready, listModels, ask, isLocal } from './ai.js';
import * as sync from './sync.js';
import * as app from './app.js';
import * as chat from './chat.js';
import { current } from './reader.js';
const { cfg } = db;
const KINDS = { anthropic: 'Claude API', openai: 'OpenAI-compatible', gemini: 'Gemini API' };

async function editHelper(p) {
  const isNew = !p; p = { id: db.uid(), key: '', ...(p || PRESETS.gemini) };
  const f = {
    preset: h('select', { onchange: () => { fill(PRESETS[f.preset.value]); } }, Object.entries(PRESETS).map(([k, x]) => h('option', { value: k }, x.name))),
    name: h('input', { required: true }), kind: h('select', null, Object.entries(KINDS).map(([k, l]) => h('option', { value: k }, l))), baseUrl: h('input', { type: 'url', required: true }),
    key: h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', value: p.key }), model: h('input', { list: 'dl-model', autocapitalize: 'off', spellcheck: 'false' }), images: h('input', { type: 'checkbox' }), fallback: h('input', { autocapitalize: 'off', spellcheck: 'false', list: 'dl-model' }), budget: h('input', { type: 'number', min: 2000, step: 1000 }),
  };
  const keyHint = h('small'), models = h('datalist', { id: 'dl-model' }), msg = h('p.status', { role: 'status' });
  const fill = x => { Object.assign(p, { note: '', fallback: '', needsKey: false, keyUrl: '' }, x); for (const k of ['name', 'kind', 'baseUrl', 'model', 'fallback', 'budget']) f[k].value = x[k] ?? ''; f.images.checked = !!x.images; keyHint.textContent = (x.keyUrl ? `Create one at ${x.keyUrl}. ${x.note ? x.note + ' ' : ''}` : 'Leave empty if the server needs none. ') + 'It is stored only on this device, never synced or backed up.'; };
  fill(p);
  const read = () => ({ id: p.id, name: f.name.value.trim(), kind: f.kind.value, baseUrl: f.baseUrl.value.trim().replace(/\/+$/, ''), key: f.key.value.trim(), model: f.model.value.trim(), fallback: f.fallback.value.trim(), note: p.note, images: f.images.checked, budget: Math.max(2000, +f.budget.value || 100000), needsKey: !!p.needsKey, keyUrl: p.keyUrl });
  const work = fn => async e => { const b = e.target; b.disabled = true; msg.textContent = 'Connecting…'; try { msg.textContent = await fn(read()); } catch (x) { msg.textContent = x.message; } b.disabled = false; };
  const v = await dialog(isNew ? 'Add a helper' : 'Edit helper', [
    isNew && field('Service', f.preset), field('Name', f.name), h('label.field', null, h('span', null, 'API key'), f.key, keyHint),
    h('label.field', null, h('span', null, 'Model'), h('div.join', null, f.model, h('button.btn', { type: 'button', onclick: work(async x => { const l = await listModels(x); models.replaceChildren(...l.map(m => h('option', { value: m }))); if (!f.model.value && l.length === 1) f.model.value = l[0]; return `${l.length} models found. Pick one in the Model box.`; }) }, 'Find models'))), models,
    h('details', null, h('summary', null, 'Advanced'), field('API type', f.kind), field('Address', f.baseUrl), field('Backup model', f.fallback, 'Used when the first model reaches its free limit.'), h('label.check', null, f.images, 'This model can see images (figures and equations)'), field('Paper text to send, in characters', f.budget, 'Longer papers are cut to the pages that matter most. Lower this for small local models.')),
    h('button.btn', { type: 'button', onclick: work(async x => { if (!x.model) return 'Choose a model first.'; await ask(x, { system: 'Answer with the single word OK.', msgs: [{ role: 'user', text: 'Are you there?' }] }); return 'It works.'; }) }, 'Test'), msg,
  ], [...(!isNew && cfg.helpers.length > 1 ? [['Remove', 'del', 'danger']] : []), ['Save', 'ok', 'main']]);
  if (v === 'del') { const helpers = cfg.helpers.filter(x => x.id !== p.id); await db.saveCfg({ helpers, activeHelper: cfg.activeHelper === p.id ? helpers[0].id : cfg.activeHelper }); }
  if (v === 'ok') { const x = read(), i = cfg.helpers.findIndex(y => y.id === x.id), helpers = [...cfg.helpers]; i < 0 ? helpers.push(x) : helpers[i] = x; await db.saveCfg({ helpers, activeHelper: isNew || !ready(helpers.find(y => y.id === cfg.activeHelper)) ? x.id : cfg.activeHelper }); chat.flushQueue(); }
}

export async function openSettings(section) {
  const helpers = h('ul.helpers');
  const draw = () => { helpers.replaceChildren(...cfg.helpers.map(p => h('li', null, h('label.check', null, h('input', { type: 'radio', name: 'helper', checked: p.id === cfg.activeHelper, onchange: async () => { await db.saveCfg({ activeHelper: p.id }); current?.chat.refresh(); chat.flushQueue(); } }), h('span', null, p.name, h('small', null, ready(p) ? p.model + (isLocal(p) ? ', works offline' : '') : 'Not set up'))), h('button.btn', { type: 'button', onclick: async () => { await editHelper(p); draw(); current?.chat.refresh(); } }, ready(p) ? 'Edit' : 'Set up')))); };
  draw();
  const about = h('textarea', { rows: 3, placeholder: 'e.g. I work on robotics and 3D vision. I know deep learning well but not diffusion theory.', onchange: () => db.saveCfg({ about: about.value.trim() }) }); about.value = cfg.about;
  const repo = h('input', { value: cfg.sync?.repo || '', placeholder: 'yourname/margin-library', autocapitalize: 'off', spellcheck: 'false' }), token = h('input', { type: 'password', value: cfg.sync?.token || '', autocomplete: 'off' });
  const used = h('span'); navigator.storage?.estimate?.().then(e => { used.textContent = `Margin uses ${(e.usage / 1e6).toFixed(0)} MB on this device.`; });
  const file = h('input', { type: 'file', accept: '.zip,application/zip', hidden: true, onchange: async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; try { await sync.restore(f); toast('Backup restored'); } catch (x) { toast(x.message); } } });
  const done = dialog('Settings', [
    h('section', { id: 's-ai' }, h('h3', null, 'AI helper'), helpers, h('button.btn', { type: 'button', onclick: async () => { await editHelper(); draw(); current?.chat.refresh(); } }, 'Add a helper'), field('About you', about, 'Helps explanations start at your level. Sent with each question.')),
    h('section', { id: 's-sync' }, h('h3', null, 'Sync laptop and phone'), h('p', null, 'Uses a private GitHub repository that you own. Set up the same repository on each device.'), field('Repository', repo), field('Access token', token, 'A fine-grained token for that one repository, with Contents set to “Read and write”. Stored only on this device.'),
      h('div.btns', null, h('button.btn', { type: 'button', onclick: async () => { const r = repo.value.trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/*$/, ''); if (!/^[\w.-]+\/[\w.-]+$/.test(r) || !token.value.trim()) return toast('Enter the repository as name/repository, and a token.'); await db.saveCfg({ sync: { repo: r, token: token.value.trim() } }); app.syncNow(true); } }, 'Save and sync'), cfg.sync && h('button.btn', { type: 'button', onclick: async () => { await db.saveCfg({ sync: null, lastSync: null }); repo.value = token.value = ''; toast('Sync turned off'); } }, 'Turn off sync')), h('p.status.syncline', null, '')),
    h('section', { id: 's-look' }, h('h3', null, 'Appearance'), field('Theme', h('select', { onchange: async e => { await db.saveCfg({ look: e.target.value }); app.applyLook(); } }, [['auto', 'Match the device'], ['light', 'Light'], ['dark', 'Dark']].map(([k, l]) => h('option', { value: k, selected: k === cfg.look }, l)))), h('label.check', null, h('input', { type: 'checkbox', checked: cfg.dimPages, onchange: async e => { await db.saveCfg({ dimPages: e.target.checked }); app.applyLook(); } }), 'Invert paper pages for reading at night')),
    h('section', { id: 's-backup' }, h('h3', null, 'Backup'), h('p', null, 'One .zip with your PDFs, notes, highlights and conversations. ', used), h('div.btns', null, h('button.btn', { type: 'button', onclick: async e => { const b = e.target; b.disabled = true; try { download(await sync.backup(), `margin-backup-${new Date().toISOString().slice(0, 10)}.zip`); } catch (x) { toast(x.message); } b.disabled = false; } }, 'Save a backup'), h('button.btn', { type: 'button', onclick: () => file.click() }, 'Restore a backup'), file)),
  ], [], { wide: true });
  if (section) document.getElementById('s-' + section)?.scrollIntoView();
  await done; await db.saveCfg({ about: about.value.trim() });
}
