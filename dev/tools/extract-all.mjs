// Extract UI strings from index.html: HTML text, attributes, JS string/template literals.
// Template expressions become '#'. Output: sorted unique keys.
import fs from 'node:fs';
const src = fs.readFileSync(process.argv[2], 'utf8').replace(/\r\n/g, '\n');
const out = new Set();
const UZ = /(?:[oOgG]['ʻ‘’`]|\b(?:va|bilan|uchun|yoki|bu|siz|kun|kundan|ta|emas|yo'q|bor|keyin|hali|qo'sh\w*|so'z\w*|kirish|profil\w*|saqla\w*|yana|keyingi|tekshir\w*|bosh\w*|zo'r|afsus|takror\w*|yodla\w*|bugun\w*|hammasi|xato\w*|daraja\w*|natija\w*|qayta|tanlang|kiring|parol|login|yangi|eski|hozir\w*|tayyor|mavjud|kerak|bosing|yozing|oling|chiqish|bekor|tiklash|nusxa|bulut\w*|ichida|soniya\w*|daqiqa|oy|hafta\w*|kunlar|sana\w*|reja\w*|mashq\w*|ball|javob\w*|savol\w*|qoldi|tugadi|boshlash|davom|ortga|orqaga|ro'yxat\w*|mehmon|rejim\w*|ochiq|yopish|o'chir\w*|yuklan\w*|xatolik|server|internet|aloqa|ulan\w*)\b)/i;
const add = raw => {
  let t = raw.replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/\d+(?:[.,]\d+)?/g, '#').replace(/#(?:\s*#)+/g, '#');
  if (t.length < 2 || !/[a-zA-Z]{2}/.test(t)) return;
  if (/[{}]|=>|;\s*$|\(\)|\bfunction\b|\breturn\b|\.\w+\(|^\w+-\w+(\s\w+-\w+)+$/.test(t)) return;
  if (/(^|\s)-?(px|py|pt|pb|pl|pr|mt|mb|ml|mr|mx|my|text|bg|border|rounded|flex|grid|w|h|gap|font|from|to|hover|sm|md|lg)[-:]/.test(t)) return;
  if (/^(fa-|https?:|\/|#\w)/.test(t)) return;
  out.add(t);
};
const fromHtml = h => {
  for (const m of h.matchAll(/(?:placeholder|title|aria-label|alt|data-tip)="([^"]+)"/g)) add(m[1]);
  const text = h.replace(/<[^>]*>/g, '\u0001');
  for (const p of text.split('\u0001')) add(p);
};
// HTML outside scripts
fromHtml(src.replace(/<script[\s\S]*?<\/script>/g, '\u0001').replace(/<style[\s\S]*?<\/style>/g, '\u0001'));
// JS scanner
const js = [...src.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n;\n');
let i = 0;
function readQuoted(q) { let s = ''; i++; while (i < js.length && js[i] !== q) { if (js[i] === '\\') { s += js[i + 1]; i += 2; continue; } if (js[i] === '\n') break; s += js[i++]; } i++; return s; }
function readTemplate() { // at backtick
  let s = ''; i++;
  while (i < js.length && js[i] !== '`') {
    if (js[i] === '\\') { s += js[i + 1]; i += 2; continue; }
    if (js[i] === '$' && js[i + 1] === '{') { i += 2; readExpr('}'); s += '#'; continue; }
    s += js[i++];
  }
  i++; return s;
}
function readExpr(end) {
  let depth = 0;
  while (i < js.length) {
    const c = js[i];
    if (c === '`') { emit(readTemplate()); continue; }
    if (c === '"' || c === "'") { emit(readQuoted(c)); continue; }
    if (c === '/' && js[i + 1] === '/') { while (i < js.length && js[i] !== '\n') i++; continue; }
    if (c === '/' && js[i + 1] === '*') { i = js.indexOf('*/', i + 2) + 2; continue; }
    if (c === '/' && /[=(,:!&|?;{}\[\n]\s*$/.test(js.slice(Math.max(0, i - 20), i))) { // regex literal
      i++; let cls = false; while (i < js.length) { const d = js[i]; if (d === '\\') { i += 2; continue; } if (d === '[') cls = true; else if (d === ']') cls = false; else if (d === '/' && !cls) break; else if (d === '\n') break; i++; } i++; continue; }
    if (c === '{') depth++;
    if (c === '}') { if (depth === 0 && end === '}') { i++; return; } depth--; }
    i++;
  }
}
function emit(s) { if (/[<>]/.test(s)) fromHtml(s); else add(s); }
readExpr(null);
const arr = [...out].sort((a, b) => b.length - a.length);
fs.writeFileSync(process.argv[3], JSON.stringify(arr, null, 1));
console.log(arr.length);
