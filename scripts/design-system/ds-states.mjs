// Button states: every button/link of the static markup AND every class string that changed on a template
// button, old (git ref) vs working tree; ALL computed properties; default/hover/active/focus-visible/disabled;
// light + dark; 390 + 1280 wide.
import { chromium } from 'playwright';
import { readFileSync, mkdirSync, writeFileSync } from 'fs';
import { execSync } from 'child_process';
const REF = process.argv[2] || 'HEAD'; const R = process.cwd();
const FILES = ['index.html','p/index.html','profile/index.html','w/index.html','model-page.js','design-system.css'];
const src = { old: {}, new: {} };
for (const f of FILES) { src.old[f] = execSync(`git show ${REF}:${f}`, { maxBuffer: 1e9 }).toString(); src.new[f] = readFileSync(R + '/' + f, 'utf8'); }
const norm = s => s.replace(/color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)/g, (_, r, g, b2, a) => `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b2 * 255)}, ${a ?? 1})`);
// --- template pairs
const tags = (s) => [...s.matchAll(/<(button|a)\b([^>]*)>/g)].map(m => { const c = m[2].match(/class=\\?["']([^"'\\]*(?:\$\{[^}]*\}[^"'\\]*)*)\\?["']/); return { tag: m[1], cls: c ? c[1].trim() : '' }; });
const pairs = new Map();
for (const f of ['index.html','model-page.js','p/index.html','profile/index.html']) { const o = tags(src.old[f]), n = tags(src.new[f]);
  if (o.length !== n.length) { console.log('TAG COUNT DIFFERS in', f, o.length, n.length); process.exit(1); }
  o.forEach((x, i) => { if (x.cls !== n[i].cls) pairs.set(x.tag + '|' + x.cls + '|' + n[i].cls, { tag: x.tag, o: x.cls, n: n[i].cls, f }); }); }
const strip = c => c.replace(/\$\{[^}]*\}/g, ' ').replace(/\s+/g, ' ').trim();
const WRAP = [['np-thumb-remove', 'np-thumb'], ['card-edit-btn', 'watch-card'], ['card-photo-btn', 'watch-card'], ['photo-clear', 'official-photo-drop'], ['modal-close', 'modal'], ['reminder-banner-close', 'reminder-banner'], ['promo-cta', 'promo-tag promo-tag--nudge']];
const gallery = (side) => { const page = src[side]['index.html']; const head = page.slice(0, page.indexOf('</head>') + 7).replace(/<script[\s\S]*?<\/script>/g, '');
  let body = ''; for (const p of pairs.values()) { const c = strip(side === 'old' ? p.o : p.n); let h = `<${p.tag} class="${c}" id="${(strip(p.o) + '=>' + strip(p.n)).replace(/"/g, '')}">Label</${p.tag}>`;
    const wraps = WRAP.filter(([k]) => c.split(' ').includes(k));
    const variants = wraps.length ? wraps.map(([, w]) => `<div class="${w}">${h}</div>`) : [h, `<div class="modal-actions">${h}</div>`, `<div class="page-header">${h}</div>`, `<div class="empty">${h}</div>`, `<div class="panel">${h}</div>`, `<div class="card"><div class="row">${h}</div></div>`];
    body += variants.join('\n') + '\n'; }
  return head + '<body>' + body + '</body></html>'; };
console.log('changed class strings:', pairs.size);
const b = await chromium.launch(); let bad = 0, checked = 0; const by = {};
async function dump(side, url, w, theme) {
  const ctx = await b.newContext({ javaScriptEnabled: false, viewport: { width: w, height: 844 } }); const p = await ctx.newPage();
  await p.route('http://ds.test/**', r => { const u = new URL(r.request().url()); let f = u.pathname.slice(1); if (f === 'gallery') return r.fulfill({ body: gallery(side), contentType: 'text/html' });
    if (f === '' || f.endsWith('/')) f += 'index.html'; const body = src[side][f]; body == null ? r.fulfill({ status: 404, body: '' }) : r.fulfill({ body, contentType: f.endsWith('.css') ? 'text/css' : f.endsWith('.js') ? 'text/javascript' : 'text/html' }); });
  await p.goto('http://ds.test/' + url); const cdp = await ctx.newCDPSession(p); await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
  await p.evaluate(t => document.documentElement.setAttribute('data-theme', t), theme);
  const { root } = await cdp.send('DOM.getDocument'); const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: 'body button, body a' });
  const grab = () => p.evaluate(() => [...document.querySelectorAll('body button, body a')].map(e => { const out = []; for (const pe of [null, '::before', '::after']) { const cs = getComputedStyle(e, pe); const o = []; for (let i = 0; i < cs.length; i++) if (!cs[i].startsWith('--')) o.push(cs[i] + ':' + cs.getPropertyValue(cs[i])); o.sort(); out.push(o.join(';')); }
    return e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + '§' + out.join('¶'); }));
  const res = {};
  for (const st of ['default', 'hover', 'active', 'focus-visible', 'disabled', 'disabled+hover']) {
    const forced = st === 'default' || st === 'disabled' ? [] : st === 'disabled+hover' ? ['hover'] : st === 'focus-visible' ? ['focus', 'focus-visible'] : [st];
    await p.evaluate(d => document.querySelectorAll('body button').forEach(e => { if (!e.hasAttribute('data-was')) e.setAttribute('data-was', e.disabled ? '1' : '0'); e.disabled = d || e.getAttribute('data-was') === '1'; }), st.startsWith('disabled'));
    for (const nodeId of nodeIds) await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: forced });
    await p.waitForTimeout(700); res[st] = (await grab()).map(norm); }
  await ctx.close(); return res; }
for (const url of ['', 'p/', 'profile/', 'gallery']) for (const w of [390, 1280]) for (const theme of ['light', 'dark']) {
  const [o, n] = [await dump('old', url, w, theme), await dump('new', url, w, theme)];
  for (const st of Object.keys(o)) { if (o[st].length !== n[st].length) { console.log('COUNT DIFFERS', url, st); bad++; continue; }
    o[st].forEach((v, i) => { checked++; const a = v.slice(v.indexOf('§') + 1), c = n[st][i].slice(n[st][i].indexOf('§') + 1); if (a === c) return; bad++;
      const A = a.split(/[;¶]/), C = c.split(/[;¶]/); A.forEach((x, k) => { if (x !== C[k]) { const key = (url || 'index') + ' ' + v.slice(0, v.indexOf('§')); (by[key] ||= new Set()).add(`[${st} ${w} ${theme}] ${x} => ${C[k]}`); } }); }); }
  console.log((url || 'index').padEnd(9), w, theme, 'buttons+links:', o.default.length); }
await b.close();
process.exitCode = bad ? 1 : 0;
console.log(`checked ${checked} element-states; differing: ${bad}`);
for (const [k, s] of Object.entries(by).sort((a, c) => c[1].size - a[1].size).slice(0, 60)) console.log(String(s.size).padStart(5), k.slice(0, 200), '\n        e.g.', [...s].slice(0, 4).join('\n             '));
