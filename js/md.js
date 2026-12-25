// Turns the assistant's Markdown + LaTeX into safe HTML, with [p. 4] made clickable.
import { marked } from '../vendor/marked.mjs';
import DOMPurify from '../vendor/purify.mjs';
import katex from '../vendor/katex/katex.mjs';

marked.use({ gfm: true, breaks: false });
// No images, forms or styles: a paper's text could try to make the assistant emit a tracking link.
const CLEAN = { FORBID_TAGS: ['img', 'style', 'form', 'input', 'iframe', 'video', 'audio', 'svg', 'math', 'button'], FORBID_ATTR: ['style', 'class', 'id'] };

export function render(src) {
  const math = [];
  const stash = (tex, display) => `\uE000${math.push({ tex, display }) - 1}\uE001`;
  const parts = src.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/);
  const text = parts.map((p, i) => i % 2 ? p : p
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, t) => stash(t, true))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, t) => stash(t, true))
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, t) => stash(t, false))
    .replace(/(?<![\\$\w])\$(?!\s)([^$\n]+?)(?<!\s)\$(?![\d$])/g, (_, t) => stash(t, false))
  ).join('');
  let html = DOMPurify.sanitize(marked.parse(text), CLEAN);
  html = html.replace(/\[(P\d+(?:[\s,;]+(?:P\d+|pp?\.|\d+|and|[–-]))*)\]/g, (all, list) => {
    let n = 0; // [P1 p. 4, 7; P2 p. 3]
    const out = [...list.matchAll(/P(\d+)|(\d+)/g)].map((m, i, a) => { if (m[1]) { n = m[1]; return a[i + 1]?.[2] ? '' : `<button type="button" class="cite" data-paper="${n}" data-page="1">P${n}</button>`; } return `<button type="button" class="cite" data-paper="${n}" data-page="${m[2]}">P${n} p. ${m[2]}</button>`; });
    return `<span class="cites">${out.join('')}</span>`;
  });
  html = html.replace(/\[(?:pp?\.|pages?)\s*([\d\s,–-]+(?:and\s*\d+)?)\]/gi, (_, list) =>
    `<span class="cites">${list.replace(/\d+/g, n => `<button type="button" class="cite" data-page="${n}">p. ${n}</button>`)}</span>`);
  html = html.replace(/\uE000(\d+)\uE001/g, (_, i) => {
    const m = math[i];
    try { return katex.renderToString(m.tex, { displayMode: m.display, throwOnError: false, output: 'html', trust: false }); }
    catch { return m.tex.replace(/[<&]/g, c => c === '<' ? '&lt;' : '&amp;'); }
  });
  return html.replace(/<a /g, '<a target="_blank" rel="noopener noreferrer" ');
}
