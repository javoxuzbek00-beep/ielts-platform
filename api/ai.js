// Vercel serverless funksiya: Gemini AI orqali
//   1) mode: "scan"   — reading sahifasi rasmidan B2/C1 so'zlarni ajratish
//   2) mode: "enrich" — foydalanuvchi ro'yxatidagi so'zlarga ta'rif, misol gap, tarjima qo'shish
// Eski klientlar uchun: body'da faqat { image } bo'lsa, avtomatik "scan" rejimi ishlaydi.
//
// TOKEN TEJASH:
//   - UMUMIY SO'Z BAZASI (Supabase kesh): AI bir marta to'ldirgan so'z barcha foydalanuvchilar
//     uchun qayta ishlatiladi. Bazada bor so'z uchun AI umuman chaqirilmaydi.
//     SUPABASE_URL va SUPABASE_SERVICE_ROLE_KEY o'rnatilmagan bo'lsa, kesh o'chiq va hammasi avvalgidek ishlaydi.
//   - Kesh yoqilganda skanerlash ikki bosqichli: AI rasmdan faqat so'z + asl gapni oladi (arzon),
//     ta'rif/tarjima esa keshdan yoki bitta kichik matnli so'rovdan keladi.
//   - AI "distractors" yozmaydi; "thinking" tokenlari past darajada.
//   - Har bir so'rovning token sarfi Vercel loglariga yoziladi va javobda "_usage" sifatida qaytadi.

// 1-o'rinda: tezkor model, 2-o'rinda: zaxira
const MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];
const MAX_ENRICH_WORDS = 25;

// Qaysi model "thinkingConfig" ni qabul qilmasligini eslab qolamiz
const noThinkingConfig = new Set();
const THINKING_CONFIG = { thinkingLevel: 'low' };

// ==========================================
// PROMPTLAR
// ==========================================
// Skanerlash rejimlari:
//   "auto"   — AI sahifadagi o'rganishga arziydigan BARCHA so'zlarni tanlaydi (qat'iy 10-15 limit yo'q,
//              sahifaga qarab; xavfsizlik uchun ko'pi bilan MAX_SCAN_WORDS)
//   "marked" — faqat o'quvchi highlight qilgan / tagiga chizgan / aylantirgan so'zlar (eng arzon rejim)
const MAX_SCAN_WORDS = 40;

const PICK_RULES = {
  auto: `Extract EVERY word or collocation on the page that is worth learning for IELTS band 6.5-8 (academic, topic-specific or less common words). Do NOT stop at a fixed number: a dense page may give 25-40 items, a short or easy page only a few. Skip basic words a B1 learner already knows, proper nouns, numbers and repeated items. Maximum ${MAX_SCAN_WORDS}.`,
  marked: `Extract ONLY the words or phrases that the reader has visibly MARKED on the page: highlighted with a marker, underlined, circled or boxed by pen/pencil. Ignore every unmarked word, even difficult ones. If a whole phrase is marked, return the phrase. If nothing is marked, return an empty "words" list. Maximum ${MAX_SCAN_WORDS}.`
};

// Kesh o'chiq bo'lganda: bitta so'rovda hammasi
function scanPromptFull(pick) {
  return `Analyze this photo of a book / IELTS Reading page.
1. Create a concise TOPIC TITLE in CAPITAL LETTERS (e.g. "URBAN MIGRATION").
2. ${PICK_RULES[pick]} Give each in its dictionary (base) form.
3. For each: word, British IPA, short English definition (max 12 words), natural Uzbek (Latin) translation, natural Russian translation, and the exact sentence from the text that contains it.

Return ONLY raw JSON:
{"title":"TOPIC TITLE","words":[{"word":"mitigate","phonetic":"/ˈmɪtɪɡeɪt/","en_meaning":"to make something less severe","uz_meaning":"yumshatmoq","ru_meaning":"смягчать","context_sentence":"Exact sentence from the text."}]}`;
}

// Kesh yoqilganda: rasmdan faqat so'z va asl gap (chiquvchi tokenlar ~3 baravar kam)
function scanPromptLight(pick) {
  return `Analyze this photo of a book / IELTS Reading page.
1. Create a concise TOPIC TITLE in CAPITAL LETTERS (e.g. "URBAN MIGRATION").
2. ${PICK_RULES[pick]} Give each in its dictionary (base) form.
3. For each give only the word and the exact sentence from the text that contains it.

Return ONLY raw JSON:
{"title":"TOPIC TITLE","words":[{"word":"mitigate","context_sentence":"Exact sentence from the text."}]}`;
}

// Foydalanuvchining o'z tarjimasi AI'ga yuborilmaydi: umumiy bazaga faqat AI'ning
// o'z natijasi yoziladi (bitta foydalanuvchi boshqalar uchun noto'g'ri tarjima kirita olmasin).
function buildEnrichPrompt(words) {
  return `You are an IELTS vocabulary teacher for Uzbek- and Russian-speaking B1-B2 learners.
For EACH input word return learning data. Rules:
- "word": EXACTLY as given, same order.
- "phonetic": British IPA between slashes.
- "en_meaning": short learner-dictionary definition of its most common academic/IELTS meaning, max 12 words.
- "uz_meaning": natural Uzbek (Latin script) translation of that meaning.
- "ru_meaning": natural Russian (Cyrillic) translation of that meaning.
- "context_sentence": one natural IELTS-style sentence (10-18 words) containing the word EXACTLY as given.

Input: ${JSON.stringify(words)}

Return ONLY raw JSON:
{"words":[{"word":"mitigate","phonetic":"/ˈmɪtɪɡeɪt/","en_meaning":"to make something bad less severe","uz_meaning":"yumshatmoq","ru_meaning":"смягчать","context_sentence":"Governments must act to mitigate the effects of climate change."}]}`;
}

// ==========================================
// YORDAMCHILAR
// ==========================================
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function normalizeWord(w) {
  return {
    word: str(w?.word, 80),
    phonetic: str(w?.phonetic, 80),
    en_meaning: str(w?.en_meaning, 300),
    uz_meaning: str(w?.uz_meaning, 200),
    ru_meaning: str(w?.ru_meaning, 200),
    context_sentence: str(w?.context_sentence, 400)
  };
}

function parseJsonLoose(rawText) {
  try {
    return JSON.parse(rawText);
  } catch (_) {
    const match = rawText.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
    if (match) {
      try { return JSON.parse(match[0]); } catch (_) { /* pastda null */ }
    }
  }
  return null;
}

// Kesh kaliti: kichik harf, bitta probel, to'g'ri apostrof
function wordKey(word) {
  return String(word || '').toLowerCase().replace(/[’‘`]/g, "'").replace(/\s+/g, ' ').trim();
}
// Faqat oddiy inglizcha so'z/iboralar keshga yoziladi (g'alati matnlar bazani buzmasin)
function isCacheable(key) {
  return /^[a-z](?:[a-z' -]{0,58}[a-z])?$/.test(key);
}

function addUsage(a, b) {
  if (!a) return b;
  if (!b) return a;
  return {
    model: b.model || a.model,
    input: a.input + b.input,
    output: a.output + b.output,
    thinking: a.thinking + b.thinking,
    total: a.total + b.total
  };
}

// ==========================================
// SUPABASE KESH (faqat server tomonida, service role kaliti bilan)
// ==========================================
// Kalitlarda hech qachon probel/qator bo'lmaydi — nusxalashda tushib qolganlarini olib tashlaymiz
function cleanSecret(value) {
  return String(value || '').replace(/\s+/g, '').replace(/^["']|["']$/g, '');
}

// Xato xabarlaridan maxfiy kalitlarni o'chirib tashlaydi (loglarga yoki foydalanuvchiga chiqmasin)
function redact(message) {
  let msg = String(message || '');
  [process.env.SUPABASE_SERVICE_ROLE_KEY, process.env.GEMINI_API_KEY].forEach(raw => {
    const k = cleanSecret(raw);
    if (k && k.length > 8) msg = msg.split(k).join('[yashirin]');
  });
  return msg
    .replace(/sb_(secret|publishable)_[A-Za-z0-9_\-\s]+/g, '[yashirin]')
    .replace(/eyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+/g, '[yashirin]')
    .replace(/AIza[A-Za-z0-9_\-]{20,}/g, '[yashirin]')
    .slice(0, 200);
}

function cacheConfig() {
  const url = String(process.env.SUPABASE_URL || '').trim().replace(/^["']|["']$/g, '').replace(/\/+$/, '');
  const key = cleanSecret(process.env.SUPABASE_SERVICE_ROLE_KEY);
  return url && key ? { url, key } : null;
}

async function sbFetch(cfg, path, opts = {}, timeoutMs = 3500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(`${cfg.url}/rest/v1/${path}`, {
      ...opts,
      signal: controller.signal,
      headers: {
        apikey: cfg.key,
        // Eski "service_role" kaliti JWT (eyJ...) — Authorization'da ham yuboriladi.
        // Yangi "sb_secret_..." kaliti JWT emas — faqat apikey sarlavhasi yetarli.
        ...(cfg.key.startsWith('eyJ') ? { Authorization: `Bearer ${cfg.key}` } : {}),
        'Content-Type': 'application/json',
        ...(opts.headers || {})
      }
    });
  } finally {
    clearTimeout(timer);
  }
}

// Bazadan so'zlarni o'qish. Xato bo'lsa — bo'sh natija (sayt baribir ishlaydi, faqat AI chaqiriladi)
async function cacheGet(keys) {
  const cfg = cacheConfig();
  const found = new Map();
  if (!cfg || !keys.length) return found;
  try {
    const list = keys.map(k => `"${k.replace(/"/g, '')}"`).join(',');
    const res = await sbFetch(cfg,
      `word_cache?select=word_key,word,phonetic,en_meaning,uz_meaning,ru_meaning,context_sentence&word_key=in.(${encodeURIComponent(list)})`);
    if (!res.ok) {
      console.warn(JSON.stringify({ tag: 'cache_error', op: 'get', status: res.status }));
      return found;
    }
    const rows = await res.json();
    (Array.isArray(rows) ? rows : []).forEach(r => found.set(r.word_key, normalizeWord(r)));
  } catch (err) {
    console.warn(JSON.stringify({ tag: 'cache_error', op: 'get', error: err.name, message: redact(err.message) }));
  }
  return found;
}

// Yangi so'zlarni bazaga yozish (mavjudlari o'zgartirilmaydi)
async function cachePut(words, source) {
  const cfg = cacheConfig();
  if (!cfg) return;
  const seen = new Set();
  const rows = words
    .map(w => ({ ...normalizeWord(w), word_key: wordKey(w.word), source }))
    .filter(r => isCacheable(r.word_key) && r.en_meaning && r.uz_meaning && !seen.has(r.word_key) && seen.add(r.word_key));
  if (!rows.length) return;
  try {
    const res = await sbFetch(cfg, 'word_cache?on_conflict=word_key', {
      method: 'POST',
      headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify(rows)
    });
    if (!res.ok) console.warn(JSON.stringify({ tag: 'cache_error', op: 'put', status: res.status }));
  } catch (err) {
    console.warn(JSON.stringify({ tag: 'cache_error', op: 'put', error: err.name, message: redact(err.message) }));
  }
}

// Eski yozuvlarga faqat ruscha tarjima qo'shiladi (boshqa ustunlar o'zgarmaydi)
async function cacheFillRu(list) {
  const cfg = cacheConfig();
  if (!cfg || !list.length) return;
  await Promise.all(list.filter(x => isCacheable(x.key)).slice(0, 60).map(async x => {
    try {
      const res = await sbFetch(cfg, `word_cache?word_key=eq.${encodeURIComponent(x.key)}&ru_meaning=is.null`, {
        method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ ru_meaning: str(x.ru, 200) })
      });
      if (!res.ok) console.warn(JSON.stringify({ tag: 'cache_error', op: 'fill_ru', status: res.status }));
    } catch (err) {
      console.warn(JSON.stringify({ tag: 'cache_error', op: 'fill_ru', error: err.name }));
    }
  }));
}

// ==========================================
// GEMINI
// ==========================================
function readUsage(data) {
  const u = data?.usageMetadata || {};
  return {
    input: u.promptTokenCount || 0,          // kiruvchi (prompt + rasm)
    output: u.candidatesTokenCount || 0,     // chiquvchi (javob matni)
    thinking: u.thoughtsTokenCount || 0,     // ichki fikrlash (chiquvchi narxida)
    total: u.totalTokenCount || 0
  };
}

async function requestModel(apiKey, model, parts, useThinking) {
  const generationConfig = { responseMimeType: 'application/json' };
  if (useThinking) generationConfig.thinkingConfig = THINKING_CONFIG;
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig })
    }
  );
  let data = null;
  try { data = await response.json(); } catch (_) { data = null; }
  return { response, data };
}

// Modellarni navbat bilan sinaydi, birinchi muvaffaqiyatli JSON'ni qaytaradi
async function callGemini(apiKey, parts, mode) {
  let lastError = null;
  for (const model of MODELS) {
    try {
      let useThinking = !noThinkingConfig.has(model);
      let { response, data } = await requestModel(apiKey, model, parts, useThinking);

      // Gemini vaqtincha band (503/429) — qisqa kutib, bir marta qayta urinamiz
      if (response.status === 503 || response.status === 429) {
        await new Promise(r => setTimeout(r, 1500));
        ({ response, data } = await requestModel(apiKey, model, parts, useThinking));
      }

      // Model "thinkingConfig" ni tanimasa — eslab qolamiz va usiz qayta so'raymiz
      if (useThinking && response.status === 400 && /think/i.test(data?.error?.message || '')) {
        noThinkingConfig.add(model);
        useThinking = false;
        ({ response, data } = await requestModel(apiKey, model, parts, false));
      }

      const rawText = data?.candidates?.[0]?.content?.parts?.find(p => typeof p.text === 'string' && !p.thought)?.text;
      if (response.ok && rawText) {
        const usage = readUsage(data);
        console.log(JSON.stringify({ tag: 'ai_usage', mode, model, thinkingLow: useThinking, ...usage }));
        const parsed = parseJsonLoose(rawText);
        if (parsed) return { parsed, usage: { model, ...usage } };
        lastError = `Model ${model} noto'g'ri JSON qaytardi`;
      } else {
        lastError = data?.error?.message || `Model ${model} xatosi (${response.status})`;
      }
    } catch (err) {
      lastError = redact(err.message);
    }
  }
  if (/high demand|overloaded|unavailable|try again later|resource.?exhausted|quota/i.test(String(lastError))) {
    throw new Error("AI hozir juda band. Bir daqiqadan keyin qayta urinib ko'ring.");
  }
  throw new Error(redact(lastError) || 'AI serveridan javob olinmadi');
}

// ==========================================
// SO'ZLARNI TO'LDIRISH: avval kesh, keyin faqat yetishmaganlari uchun AI
// ==========================================
async function enrichWithCache(apiKey, words, mode) {
  const items = words.map(w => str(w, 60)).filter(Boolean);
  const keys = [...new Set(items.map(wordKey).filter(isCacheable))];
  const cached = await cacheGet(keys);

  const missing = items.filter(w => !cached.has(wordKey(w)));
  const needRu = items.filter(w => { const c = cached.get(wordKey(w)); return c && !c.ru_meaning; });
  const ask = [...new Set([...missing, ...needRu])];
  const fresh = new Map();
  let usage = null;
  const ruFill = [];

  if (ask.length) {
    const r = await callGemini(apiKey, [{ text: buildEnrichPrompt(ask) }], mode);
    usage = r.usage;
    const list = (Array.isArray(r.parsed) ? r.parsed : r.parsed?.words) || [];
    const normalized = list.map(normalizeWord).filter(w => w.word);
    const byKey = new Map(normalized.map(w => [wordKey(w.word), w]));
    // AI so'z yozilishini o'zgartirgan bo'lsa — tartib bo'yicha moslaymiz
    ask.forEach((w, i) => {
      const hit = byKey.get(wordKey(w)) || (normalized.length === ask.length ? normalized[i] : null);
      if (!hit) return;
      const c = cached.get(wordKey(w));
      if (c) { if (hit.ru_meaning) { c.ru_meaning = hit.ru_meaning; ruFill.push({ key: wordKey(w), ru: hit.ru_meaning }); } }
      else fresh.set(wordKey(w), { ...hit, word: w });
    });
    await Promise.all([cachePut([...fresh.values()], mode), cacheFillRu(ruFill)]);
  }

  const out = items
    .map(w => {
      const k = wordKey(w);
      const hit = cached.get(k) || fresh.get(k);
      return hit ? { ...hit, word: w } : null;
    })
    .filter(Boolean);

  const cache = { enabled: !!cacheConfig(), hits: items.filter(w => cached.has(wordKey(w))).length, misses: missing.length };
  console.log(JSON.stringify({ tag: 'cache_stats', mode, ...cache }));
  return { words: out, usage, cache };
}

// ==========================================
// REJIMLAR
// ==========================================
async function handleScan(apiKey, image, pickRaw, res) {
  const pick = 'marked'; // AI o'zi tanlash rejimi olib tashlangan
  let cleanBase64 = image;
  let mimeType = 'image/jpeg';
  if (image.includes(';base64,')) {
    const parts = image.split(';base64,');
    mimeType = parts[0].replace('data:', '') || 'image/jpeg';
    cleanBase64 = parts[1];
  }
  const imagePart = { inlineData: { mimeType, data: cleanBase64 } };

  // Kesh o'chiq: avvalgidek bitta to'liq so'rov
  if (!cacheConfig()) {
    const { parsed, usage } = await callGemini(apiKey, [{ text: scanPromptFull(pick) }, imagePart], `scan-${pick}`);
    const list = Array.isArray(parsed) ? parsed : parsed?.words;
    if (!Array.isArray(list)) throw new Error("AI javobi kutilgan formatda emas");
    return res.status(200).json({
      title: str(parsed?.title, 80) || 'IELTS READING PASSAGE',
      pick,
      words: list.map(normalizeWord).filter(w => w.word).slice(0, MAX_SCAN_WORDS),
      _usage: usage,
      _cache: { enabled: false, hits: 0, misses: 0 }
    });
  }

  // Kesh yoqilgan: 1) rasmdan faqat so'z + asl gap  2) ta'rif/tarjima keshdan yoki kichik so'rovdan
  const scan = await callGemini(apiKey, [{ text: scanPromptLight(pick) }, imagePart], `scan-${pick}`);
  const list = (Array.isArray(scan.parsed) ? scan.parsed : scan.parsed?.words) || [];
  const extracted = list
    .map(w => ({ word: str(w?.word, 60), context_sentence: str(w?.context_sentence, 400) }))
    .filter(w => w.word)
    .slice(0, MAX_SCAN_WORDS);
  if (!extracted.length) {
    throw new Error(pick === 'marked'
      ? "Rasmda belgilangan (highlight / tagiga chizilgan) so'z topilmadi"
      : "Rasmdan so'z topilmadi");
  }

  const enriched = await enrichWithCache(apiKey, extracted.map(w => w.word), 'scan-enrich');
  const byKey = new Map(enriched.words.map(w => [wordKey(w.word), w]));
  const words = extracted
    .map(e => {
      const info = byKey.get(wordKey(e.word));
      if (!info) return null;
      // Misol gap — kitobdagi asl gap (kontekst eng to'g'ri shunda)
      return { ...info, word: e.word, context_sentence: e.context_sentence || info.context_sentence };
    })
    .filter(Boolean);

  return res.status(200).json({
    title: str(scan.parsed?.title, 80) || 'IELTS READING PASSAGE',
    pick,
    words,
    _usage: addUsage(scan.usage, enriched.usage),
    _cache: enriched.cache
  });
}

async function handleEnrich(apiKey, words, res) {
  if (!Array.isArray(words) || words.length === 0) {
    return res.status(400).json({ error: "So'zlar ro'yxati bo'sh" });
  }
  if (words.length > MAX_ENRICH_WORDS) {
    return res.status(400).json({ error: `Bir so'rovda ko'pi bilan ${MAX_ENRICH_WORDS} ta so'z yuborish mumkin` });
  }
  // Eski klientlar { word, meaning } yuboradi — faqat "word" olinadi
  const input = words.map(w => (typeof w === 'string' ? w : w?.word)).map(w => str(w, 60)).filter(Boolean);
  if (!input.length) return res.status(400).json({ error: "Yaroqli so'z topilmadi" });

  const result = await enrichWithCache(apiKey, input, 'enrich');
  return res.status(200).json({ words: result.words, _usage: result.usage, _cache: result.cache });
}

// Faqat umumiy bazadan o'qish (AI chaqirilmaydi, token sarfi 0).
// Profil bulutda "yengil" saqlanadi: ta'rif/talaffuz/misol gap shu yerdan qayta tiklanadi.
const MAX_LOOKUP_WORDS = 800;
async function handleLookup(words, res) {
  if (!Array.isArray(words) || !words.length) return res.status(200).json({ words: [] });
  const keys = [...new Set(words.slice(0, MAX_LOOKUP_WORDS).map(w => wordKey(str(w, 60))).filter(isCacheable))];
  const out = [];
  for (let i = 0; i < keys.length; i += 80) {
    const found = await cacheGet(keys.slice(i, i + 80));
    found.forEach((v, k) => out.push({ key: k, phonetic: v.phonetic, en_meaning: v.en_meaning, uz_meaning: v.uz_meaning, ru_meaning: v.ru_meaning, context_sentence: v.context_sentence }));
  }
  return res.status(200).json({ words: out });
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Faqat POST qabul qilinadi' });

  const rawKey = process.env.GEMINI_API_KEY;
  if (!rawKey) return res.status(500).json({ error: 'Vercel sozlamalarida GEMINI_API_KEY topilmadi' });
  const apiKey = cleanSecret(rawKey);

  let body = req.body || {};
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (_) { body = {}; }
  }

  const mode = body.mode || (body.image ? 'scan' : null);

  try {
    if (mode === 'scan') {
      if (!body.image || typeof body.image !== 'string') {
        return res.status(400).json({ error: 'Rasm yuborilmadi' });
      }
      return await handleScan(apiKey, body.image, body.pick, res);
    }
    if (mode === 'lookup') {
      return await handleLookup(body.words, res);
    }
    if (mode === 'enrich') {
      return await handleEnrich(apiKey, body.words, res);
    }
    return res.status(400).json({ error: "Noma'lum so'rov turi (mode: scan | enrich)" });
  } catch (error) {
    return res.status(500).json({ error: redact(error.message) || 'Server xatosi' });
  }
}
