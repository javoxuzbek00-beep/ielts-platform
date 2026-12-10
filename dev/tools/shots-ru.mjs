// Screenshots of every section with seeded demo data. Usage: node shots.mjs <outDir> [label]
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const pwPath = path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright-core');
const { chromium } = require(pwPath);

const out = process.argv[2];
const label = process.argv[3] || 'v';
fs.mkdirSync(out, { recursive: true });

const seed = () => {
  const key = d => d.toISOString().slice(0, 10);
  const today = new Date();
  const W = [['mitigate','yumshatmoq','to make something less severe','/ˈmɪtɪɡeɪt/'],['abundant',"mo'l",'existing in large quantities','/əˈbʌndənt/'],['scrutinise','sinchiklab tekshirmoq','to examine something carefully','/ˈskruːtɪnaɪz/'],['alleviate','yengillashtirmoq','to make suffering less severe','/əˈliːvieɪt/'],['profound','chuqur','very great or intense','/prəˈfaʊnd/'],['ambiguous','noaniq','open to more than one meaning','/æmˈbɪɡjuəs/'],['meticulous','puxta','very careful and precise','/məˈtɪkjələs/'],['coherent','izchil','logical and consistent','/kəʊˈhɪərənt/'],['reluctant','istamaydigan','unwilling and hesitant','/rɪˈlʌktənt/'],['inevitable','muqarrar','certain to happen','/ɪnˈevɪtəbl/'],['deteriorate','yomonlashmoq','to become progressively worse','/dɪˈtɪəriəreɪt/'],['plausible','ishonarli','seeming reasonable or probable','/ˈplɔːzəbl/']];
  const mk = (i, learned) => ({ id: 'w' + i, word: W[i][0], uz_meaning: W[i][1], ru_meaning: 'перевод ' + W[i][0], en_meaning: W[i][2], phonetic: W[i][3], context_sentence: `Governments must act to ${W[i][0]} the problem quickly.`, userMeaning: true, ease: 2.5, interval: learned ? 3 : 0, repetitions: learned ? 2 : 0, nextDate: Date.now() - (learned ? 3600e3 : 0), lastReviewed: learned ? Date.now() - 3 * 864e5 : null, learnDay: key(today), mastered: false, lapses: 0 });
  const decks = [
    { id: 'd1', title: 'CAMBRIDGE 18 · TEST 2', date: key(today), level: 'B2', words: W.slice(0, 8).map((_, i) => mk(i, true)), review: { stage: 1, next: key(today), custom: false } },
    { id: 'd2', title: "09.12 LUG'AT", date: key(today), level: 'C1', words: W.slice(8).map((_, i) => mk(i + 8, false)) }
  ];
  if (!sessionStorage.getItem('seeded')) {
    sessionStorage.setItem('seeded', '1');
    localStorage.clear();
    localStorage.setItem('ielts_intro_seen', '1');
    localStorage.setItem('ielts_local_owner', 'guest');
    localStorage.setItem('ielts_decks_v2', JSON.stringify(decks));
    localStorage.setItem('ielts_stats_v1', JSON.stringify({ xp: 340, streak: 4, lastStreakDay: key(new Date(Date.now() - 864e5)), answers: { correct: 86, total: 104 }, days: {}, prefs: { lang: 'ru' } })); localStorage.setItem('ielts_lang', 'ru');
  }
};

const browser = await chromium.launch({ channel: 'msedge' });
const views = [['desk', 1280, 800], ['mob', 390, 844]];
const steps = [
  ['home', `switchTab('home')`],
  ['review', `switchTab('review')`],
  ['reviewcard', `switchTab('review'); startReview('d1')`],
  ['games', `switchTab('vocab')`],
  ['learn', `startLearnPath('d2')`],
  ['add', `switchTab('import'); showAddPane('list')`],
  ['scan', `switchTab('import'); showAddPane('scan')`],
  ['auth', `openAuth('signup')`],
];
for (const [vn, w, h] of views) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  await ctx.addInitScript(seed);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto('http://localhost:5600/');
  await page.waitForTimeout(1500);
  for (const [name, js] of steps) {
    await page.reload();
    await page.waitForTimeout(900);
    try { await page.evaluate(js); } catch (e) { errors.push(name + ': ' + e.message); }
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(out, `${label}-${vn}-${name}.png`), fullPage: name !== 'auth' });
  }
  // intro (fresh visitor)
  await page.evaluate(() => { localStorage.clear(); });
  await page.reload(); await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(out, `${label}-${vn}-intro.png`) });
  if (errors.length) console.log(vn, 'errors:', errors.join(' | '));
  await ctx.close();
}
await browser.close();
console.log('done');
