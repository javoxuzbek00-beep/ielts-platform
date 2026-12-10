import fs from 'node:fs';
const words = fs.readFileSync(new URL(process.argv[2] || './ru-words.txt', import.meta.url), 'utf8').trim().split(',');
const chunks = []; for (let i = 0; i < words.length; i += 10) chunks.push(words.slice(i, i + 10));
let ok = 0, miss = [], fails = 0;
for (const [i, c] of chunks.entries()) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch('https://ielts-platform-livid.vercel.app/api/ai', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'enrich', words: c.map(word => ({ word })) }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || r.status);
      const got = new Set(j.words.filter(w => w.ru_meaning).map(w => w.word));
      c.forEach(w => got.has(w) ? ok++ : miss.push(w));
      break;
    } catch (e) { if (attempt === 2) { fails++; miss.push(...c); console.log('chunk', i, 'failed:', e.message); } else await new Promise(r => setTimeout(r, 4000)); }
  }
  process.stdout.write(`${i + 1}/${chunks.length} `);
}
console.log('\nwith ru:', ok, '| missing:', miss.length, miss.join(','));
