process.argv[1] = 'test'; process.argv[2] = 'D:/IELTS-Vocab-Arena/site';
const { ai } = await import('./devserver.mjs');
const fake = globalThis.fetch;
let calls = [], plan = [];
globalThis.fetch = async (url, opts = {}) => {
  url = String(url);
  if (!url.includes('generativelanguage')) return fake(url, opts);
  const model = url.match(/models\/([^:]+)/)[1];
  const st = plan[calls.length] ?? 200; calls.push(model + ':' + st);
  if (st !== 200) return new Response(JSON.stringify({ error: { message: st === 429 ? 'Resource exhausted' : 'The model is overloaded. Please try again later.' } }), { status: st });
  const input = JSON.parse(JSON.parse(opts.body).contents[0].parts[0].text.match(/Input: (\[.*\])/)[1]);
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ words: input.map(w => ({ word: w, en_meaning: 'd', uz_meaning: 'u', ru_meaning: 'р', context_sentence: 'c ' + w })) }) }] } }] }), { status: 200 });
};
const call = async () => { let out; const res = { status(c) { this.c = c; return this; }, setHeader() {}, json(o) { out = { s: this.c, ...o }; }, end() {} }; await ai({ method: 'POST', body: { mode: 'enrich', words: ['zebrafish' + Math.random().toString(36).slice(2, 6)] }, headers: {} }, res); return out; };
for (const [name, p] of [['all ok', [200]], ['first busy', [503, 200]], ['both busy', [503, 503]], ['both limit', [429, 429]]]) {
  calls = []; plan = p; const r = await call();
  console.log(name.padEnd(11), '| gemini calls:', calls.length, calls.join(' '), '| result:', r.error || 'ok ' + r.words.length);
}
