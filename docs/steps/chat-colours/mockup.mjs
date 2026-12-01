// Mock-ups for docs/steps/chat-colours.md: renders the real manager message with today's Markdown renderer plus a
// prototype of the proposed plugin, in today's styles, then screenshots it with headless Chrome.
// Run: node docs/steps/chat-colours/mockup.mjs  (needs the project's node_modules and Chrome)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { visit, SKIP } from 'unist-util-visit';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, 'shots');
fs.mkdirSync(out, { recursive: true });

// Prototype of the plugin: only these names are recognised; anything else stays text as written.
const MARK = { ok: '✓', warn: '!', bad: '✕︎', info: 'i', skip: '–', violet: '◆', teal: '▲', pink: '●' };
const MEANING = { ok: 'done', warn: 'attention', bad: 'problem', info: 'information', skip: 'skipped' };
const INLINE = /(^|[^\w:\\]):(hl-)?(ok|warn|bad|info|skip|violet|teal|pink)\[([^\[\]\n]+)\]/g;
const ALERT = { NOTE: ['info', 'Note'], TIP: ['ok', 'Tip'], IMPORTANT: ['warn', 'Important'], WARNING: ['warn', 'Warning'], CAUTION: ['bad', 'Caution'] };

const span = (className, children, extra = {}) => ({ type: 'colour', data: { hName: 'span', hProperties: { className, ...extra } }, children });
const marker = (name) => span(['c-mark'], [{ type: 'text', value: MARK[name] }], MEANING[name] ? { title: MEANING[name] } : {});

function remarkColours() {
  return (tree) => {
    visit(tree, 'text', (node, index, parent) => {
      const parts = [];
      let last = 0;
      for (const m of node.value.matchAll(INLINE)) {
        const start = m.index + m[1].length;
        if (start > last) parts.push({ type: 'text', value: node.value.slice(last, start) });
        const [, , hl, name, words] = m;
        parts.push(span([hl ? 'c-hl' : 'c-chip', `c-${name}`], [marker(name), { type: 'text', value: words }]));
        last = m.index + m[0].length;
      }
      if (!parts.length) return;
      if (last < node.value.length) parts.push({ type: 'text', value: node.value.slice(last) });
      parent.children.splice(index, 1, ...parts);
      return [SKIP, index + parts.length];
    });
    visit(tree, 'blockquote', (node) => {
      const first = node.children[0];
      const text = first?.type === 'paragraph' ? first.children[0] : null;
      const m = text?.type === 'text' ? /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(\n|$)/i.exec(text.value) : null;
      if (!m) return;
      const [name, title] = ALERT[m[1].toUpperCase()];
      text.value = text.value.slice(m[0].length);
      if (!text.value) first.children.shift();
      if (!first.children.length) node.children.shift();
      node.data = { hName: 'div', hProperties: { className: ['c-box', `c-${name}`] } };
      node.children.unshift({ type: 'paragraph', data: { hProperties: { className: ['c-box-title'] } }, children: [marker(name), { type: 'text', value: title }] });
    });
  };
}

const css = ['../../../web/src/styles.css', 'colours.css'].map((f) => pathToFileURL(path.join(here, f)).href);
function page(md, { plugin, variant, theme }) {
  const body = renderToStaticMarkup(
    React.createElement('div', { className: 'markdown' },
      React.createElement(ReactMarkdown, { remarkPlugins: plugin ? [remarkGfm, remarkColours] : [remarkGfm] }, md)),
  );
  return `<!doctype html><html data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
${css.map((h) => `<link rel="stylesheet" href="${h}">`).join('\n')}
<style>html,body{height:auto} .frame{display:flex;min-height:100vh} .side{width:260px;flex:none;background:var(--panel);border-right:1px solid var(--border)}
@media (max-width:760px){.side{display:none}} .messages{overflow:visible}</style></head>
<body class="${variant ?? ''}"><div class="frame"><div class="side"></div><div class="messages">
<div class="msg assistant"><div class="msg-meta"><span class="who">Manager: Project Ledung</span><span class="time">22:15</span></div>
<div class="msg-body">${body}</div></div></div></div></body></html>`;
}

const before = fs.readFileSync(path.join(here, 'message-before.md'), 'utf8');
const after = fs.readFileSync(path.join(here, 'message-after.md'), 'utf8');
const variants = {
  today: [before, { plugin: false }],
  text: [after, { plugin: true, variant: 'variant-text' }],
  highlight: [after, { plugin: true }],
};
const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'google-chrome'].find((p) => !p.includes('/') || fs.existsSync(p));
const shoot = (html, png, w, h) => {
  execFileSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--allow-file-access-from-files', `--window-size=${w},${h}`, `--screenshot=${png}`, pathToFileURL(html).href], { stdio: 'ignore' });
};
const shots = [['dark', 1280, 1210], ['dark', 390, 1700], ['light', 1280, 1210]];
for (const [name, [md, opts]] of Object.entries(variants)) {
  for (const theme of ['dark', 'light']) {
    const html = path.join(out, `${name}-${theme}.html`);
    fs.writeFileSync(html, page(md, { ...opts, theme }));
  }
}
for (const [theme, w, h] of shots) {
  for (const name of Object.keys(variants)) {
    if (theme === 'light' && name !== 'highlight') continue;
    shoot(path.join(out, `${name}-${theme}.html`), path.join(out, `${name}-${w}-${theme}.png`), w, h);
  }
}
// Side by side at phone width: three 390 px frames of the real pages, so their narrow-screen rules apply.
const labels = { today: 'Today', text: 'Coloured text', highlight: 'Highlights (proposed)' };
const side = `<!doctype html><html data-theme="dark"><head><meta charset="utf-8">${css.map((h) => `<link rel="stylesheet" href="${h}">`).join('')}
<style>body{margin:0;padding:12px;display:flex;gap:16px;background:#0d0f13} figure{margin:0} figcaption{color:#e3e6eb;font:600 15px system-ui;margin:0 0 6px} iframe{width:390px;height:1600px;border:1px solid #333844}</style></head><body>
${Object.keys(variants).map((n) => `<figure><figcaption>${labels[n]}</figcaption><iframe src="${n}-dark.html"></iframe></figure>`).join('')}</body></html>`;
fs.writeFileSync(path.join(out, 'compare-390.html'), side);
shoot(path.join(out, 'compare-390.html'), path.join(out, 'compare-390-dark.png'), 1240, 1650);
// Every form and colour once, dark and light side by side, to judge readability.
const names = Object.keys(MARK);
const ALL = [
  names.map((n) => `:${n}[${MEANING[n] ?? n}]`).join(' '),
  names.map((n) => `Some words :hl-${n}[highlighted as ${MEANING[n] ?? n}] in a sentence.`).join('  \n'),
  ...Object.keys(ALERT).map((a) => `> [!${a}]\n> A whole paragraph in a ${a.toLowerCase()} box.`),
  'Left as written: :green[unknown name], :ok [space], `:ok[in code]`, time 10:30[x].',
  '> [!DONE]\n> An unknown box stays a plain quote.',
].join('\n\n');
for (const theme of ['dark', 'light']) fs.writeFileSync(path.join(out, `palette-${theme}.html`), page(ALL, { plugin: true, theme }));
const pal = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;display:flex} iframe{width:640px;height:900px;border:0}</style></head><body><iframe src="palette-dark.html"></iframe><iframe src="palette-light.html"></iframe></body></html>`;
fs.writeFileSync(path.join(out, 'palette.html'), pal);
shoot(path.join(out, 'palette.html'), path.join(out, 'palette-dark-light.png'), 1280, 900);
console.log('written to', out);
