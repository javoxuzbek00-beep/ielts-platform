// enrich: keshdagi ruschasiz so'zlarga ru_meaning qo'shilishi va AI'ga nima so'ralishini tekshiradi
process.argv[1] = 'test'; process.argv[2] = 'D:/IELTS-Vocab-Arena/site'; // devserver http qismini ishga tushirmasin
const { ai, db } = await import('./devserver.mjs');
const fakeFetch = globalThis.fetch;
const asked = [];
const patches = [];
globalThis.fetch = async (url, opts = {}) => {
  url = String(url);
  if (url.includes('generativelanguage')) {
    const prompt = JSON.parse(opts.body).contents[0].parts[0].text;
    const input = JSON.parse(prompt.match(/Input: (\[.*\])/)[1]);
    asked.push(input);
    const RU = { mitigate: 'смягчать', apple: 'яблоко', zebra: 'зебра' };
    const words = input.map(w => ({ word: w, phonetic: '/x/', en_meaning: 'def ' + w, uz_meaning: 'uz ' + w, ru_meaning: RU[w], context_sentence: 'A sentence with ' + w + ' in it.' }));
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ words }) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if ((opts.method || '').toUpperCase() === 'PATCH') patches.push(decodeURIComponent(url.split('?')[1]) + ' ' + opts.body);
  return fakeFetch(url, opts);
};
const call = async body => { let out; const res = { status(c) { this.c = c; return this; }, setHeader() {}, json(o) { out = { status: this.c, ...o }; }, end() {} }; await ai({ method: 'POST', body, headers: {} }, res); return out; };
const r = await call({ mode: 'enrich', words: ['mitigate', 'apple', 'zebra'] });
console.log('status', r.status, 'error', r.error || '-');
console.log('asked AI for:', JSON.stringify(asked));
console.log('result:', r.words.map(w => `${w.word}: uz=${w.uz_meaning} ru=${w.ru_meaning} ctx=${w.context_sentence.slice(0, 22)}`).join(' | '));
console.log('patches:', patches.join(' || ') || 'none');
console.log('cache now:', db.cache.map(c => `${c.word_key}:${c.ru_meaning || '-'}`).join(' '));
const r2 = await call({ mode: 'lookup', words: ['mitigate', 'apple'] });
console.log('lookup:', JSON.stringify(r2.words.map(w => [w.key, w.uz_meaning, w.ru_meaning])));
