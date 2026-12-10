// Rus rejimida barcha ekranlarni ochib, tarjima qilinmagan o'zbekcha matnlarni yig'adi
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright-core'));
const src = fs.readFileSync(new URL('./shots-ru.mjs', import.meta.url), 'utf8');
const seedSrc = src.slice(src.indexOf('const seed = () =>'), src.indexOf('const browser'));
const seed = new Function(seedSrc + '; return seed;')();
const UZ = /(?:[oOgG]['ʻ‘’]\w|\b(?:va|bilan|uchun|yoki|bu|siz|kun|ta|emas|yo'q|bor|keyin|hali|so'z\w*|kirish|saqla\w*|yana|keyingi|tekshir\w*|takror\w*|yodla\w*|bugun\w*|hammasi|xato\w*|daraja\w*|natija\w*|qayta|tanlang|yangi|hozir\w*|tayyor|kerak|bosing|yozing|oling|reja\w*|mashq\w*|javob\w*|tugadi|boshlash|ro'yxat\w*|mehmon|o'yin\w*|to'plam\w*|ma'no\w*|tarjima\w*|sahifa\w*|kitob\w*|ustoz|profil\w*)\b)/i;
const browser = await chromium.launch({ channel: 'msedge' });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.addInitScript(seed);
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
const found = new Map();
const collect = async label => {
  const list = await page.evaluate(() => {
    const out = [];
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n; while ((n = w.nextNode())) { if (n.parentElement.closest('script,style,[data-no-i18n]')) continue; const t = n.nodeValue.replace(/\s+/g, ' ').trim(); if (t) out.push(t); }
    document.querySelectorAll('[placeholder],[title],[aria-label]').forEach(e => ['placeholder', 'title', 'aria-label'].forEach(a => { const v = e.getAttribute(a); if (v) out.push(v); }));
    return out;
  });
  list.filter(t => UZ.test(t)).forEach(t => { if (!found.has(t)) found.set(t, label); });
};
await page.goto('http://localhost:5600/'); await page.waitForTimeout(1500);
const steps = [
  ['home', `switchTab('home')`], ['review', `switchTab('review')`], ['reviewcard', `switchTab('review'); startReview('d1')`],
  ['games', `switchTab('vocab')`], ['learn', `startLearnPath('d2')`], ['add', `switchTab('import'); showAddPane('list')`],
  ['scan', `switchTab('import'); showAddPane('scan')`], ['auth', `openAuth('signup')`], ['login', `openAuth('login')`],
  ...['flashcards', 'matching', 'multiple-choice', 'fill-gap', 'typing-race', 'sentence-builder', 'word-rush'].map(g => ['game-' + g, `switchTab('vocab'); startGame('${g}')`]),
];
for (const [name, js] of steps) {
  await page.reload(); await page.waitForTimeout(700);
  try { await page.evaluate(js); } catch (e) { errors.push(name + ': ' + e.message); }
  await page.waitForTimeout(900);
  await collect(name);
  if (name.startsWith('game-')) { // bir-ikki javob bosib natija holatlarini ham ko'ramiz
    try { await page.evaluate(() => { const b = [...document.querySelectorAll('#game-area button, main button')].filter(x => x.offsetParent).slice(0, 3); b.forEach(x => x.click()); }); } catch (_) {}
    await page.waitForTimeout(600); await collect(name + '+click');
  }
}
await page.evaluate(() => { localStorage.clear(); localStorage.setItem('ielts_lang', 'ru'); });
await page.reload(); await page.waitForTimeout(1500); await collect('intro');
console.log('errors:', errors.length ? errors : 'none');
console.log([...found].map(([t, l]) => `[${l}] ${t}`).join('\n'));
await browser.close();
