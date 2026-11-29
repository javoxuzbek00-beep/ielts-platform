// Vercel serverless funksiya: Gemini AI orqali
//   1) mode: "scan"   — reading sahifasi rasmidan B2/C1 so'zlarni ajratish
//   2) mode: "enrich" — foydalanuvchi ro'yxatidagi so'zlarga ta'rif, misol gap, tarjima qo'shish
// Eski klientlar uchun: body'da faqat { image } bo'lsa, avtomatik "scan" rejimi ishlaydi.
//
// TOKEN TEJASH:
//   - AI endi "distractors" yozmaydi: o'yinlar noto'g'ri variantlarni boshqa so'zlarning
//     ma'nolaridan o'zi oladi (chiquvchi tokenlar ~20–30% kam).
//   - "Thinking" (ichki fikrlash) tokenlari past darajaga tushiriladi — ular chiquvchi token
//     sifatida hisoblanadi. Model bu sozlamani qabul qilmasa, avtomatik ravishda usiz qayta so'raladi.
//   - Har bir so'rovning token sarfi Vercel loglariga yoziladi va javobda "_usage" sifatida qaytadi.

// 1-o'rinda: tezkor model, 2-o'rinda: zaxira
const MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];
const MAX_ENRICH_WORDS = 25;

// Qaysi model "thinkingConfig" ni qabul qilmasligini eslab qolamiz (keyingi so'rovlarda vaqt yo'qotmaslik uchun)
const noThinkingConfig = new Set();
const THINKING_CONFIG = { thinkingLevel: 'low' };

const SCAN_PROMPT = `Analyze this IELTS Reading passage page image.
1. Create a concise TOPIC TITLE in CAPITAL LETTERS (e.g. "URBAN MIGRATION").
2. Extract 10 to 14 essential B2/C1 academic words or collocations from the text.
3. For each: word, British IPA, short English definition (max 12 words), natural Uzbek (Latin) translation, and the exact sentence from the text that contains it.

Return ONLY raw JSON:
{"title":"TOPIC TITLE","words":[{"word":"mitigate","phonetic":"/ˈmɪtɪɡeɪt/","en_meaning":"to make something less severe","uz_meaning":"yumshatmoq","context_sentence":"Exact sentence from the text."}]}`;

function buildEnrichPrompt(words) {
  return `You are an IELTS vocabulary teacher for Uzbek-speaking B1-B2 learners.
For EACH input item return learning data. Rules:
- "word": EXACTLY as given, same order.
- "phonetic": British IPA between slashes.
- "en_meaning": short learner-dictionary definition, max 12 words.
- "uz_meaning": natural Uzbek (Latin script). If input "meaning" is Uzbek, keep it (fix spelling only); if English, translate it.
- "context_sentence": one natural IELTS-style sentence (10-18 words) containing the word EXACTLY as given.

Input: ${JSON.stringify(words)}

Return ONLY raw JSON:
{"words":[{"word":"mitigate","phonetic":"/ˈmɪtɪɡeɪt/","en_meaning":"to make something bad less severe","uz_meaning":"yumshatmoq","context_sentence":"Governments must act to mitigate the effects of climate change."}]}`;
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

// Gemini'ga so'rov: modellarni navbat bilan sinaydi, birinchi muvaffaqiyatli JSON'ni qaytaradi
async function callGemini(apiKey, parts, mode) {
  let lastError = null;
  for (const model of MODELS) {
    try {
      let useThinking = !noThinkingConfig.has(model);
      let { response, data } = await requestModel(apiKey, model, parts, useThinking);

      // Model "thinkingConfig" ni tanimasa — eslab qolamiz va usiz qayta so'raymiz
      if (useThinking && response.status === 400 && /think/i.test(data?.error?.message || '')) {
        noThinkingConfig.add(model);
        useThinking = false;
        ({ response, data } = await requestModel(apiKey, model, parts, false));
      }

      const rawText = data?.candidates?.[0]?.content?.parts?.find(p => typeof p.text === 'string' && !p.thought)?.text;
      if (response.ok && rawText) {
        const usage = readUsage(data);
        // Vercel → Logs bo'limida ko'rinadi: qaysi rejim qancha token sarflayotgani
        console.log(JSON.stringify({ tag: 'ai_usage', mode, model, thinkingLow: useThinking, ...usage }));
        const parsed = parseJsonLoose(rawText);
        if (parsed) return { parsed, usage: { model, ...usage } };
        lastError = `Model ${model} noto'g'ri JSON qaytardi`;
      } else {
        lastError = data?.error?.message || `Model ${model} xatosi (${response.status})`;
      }
      // Model band bo'lsa — kutmasdan zaxiradagisiga o'tamiz
    } catch (err) {
      lastError = err.message;
    }
  }
  throw new Error(lastError || 'AI serveridan javob olinmadi');
}

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function normalizeWord(w) {
  return {
    word: str(w?.word, 80),
    phonetic: str(w?.phonetic, 80),
    en_meaning: str(w?.en_meaning, 300),
    uz_meaning: str(w?.uz_meaning, 200),
    context_sentence: str(w?.context_sentence, 400)
  };
}

async function handleScan(apiKey, image, res) {
  let cleanBase64 = image;
  let mimeType = 'image/jpeg';
  if (image.includes(';base64,')) {
    const parts = image.split(';base64,');
    mimeType = parts[0].replace('data:', '') || 'image/jpeg';
    cleanBase64 = parts[1];
  }

  const { parsed, usage } = await callGemini(apiKey, [
    { text: SCAN_PROMPT },
    { inlineData: { mimeType, data: cleanBase64 } }
  ], 'scan');

  const list = Array.isArray(parsed) ? parsed : parsed?.words;
  if (!Array.isArray(list)) throw new Error("AI javobi kutilgan formatda emas");
  return res.status(200).json({
    title: str(parsed?.title, 80) || 'IELTS READING PASSAGE',
    words: list.map(normalizeWord).filter(w => w.word),
    _usage: usage
  });
}

async function handleEnrich(apiKey, words, res) {
  if (!Array.isArray(words) || words.length === 0) {
    return res.status(400).json({ error: "So'zlar ro'yxati bo'sh" });
  }
  if (words.length > MAX_ENRICH_WORDS) {
    return res.status(400).json({ error: `Bir so'rovda ko'pi bilan ${MAX_ENRICH_WORDS} ta so'z yuborish mumkin` });
  }

  const input = words
    .map(w => ({ word: str(w?.word, 60), meaning: str(w?.meaning, 120) }))
    .filter(w => w.word);
  if (!input.length) return res.status(400).json({ error: "Yaroqli so'z topilmadi" });

  const { parsed, usage } = await callGemini(apiKey, [{ text: buildEnrichPrompt(input) }], 'enrich');
  const list = Array.isArray(parsed) ? parsed : parsed?.words;
  if (!Array.isArray(list)) throw new Error("AI javobi kutilgan formatda emas");

  return res.status(200).json({ words: list.map(normalizeWord).filter(w => w.word), _usage: usage });
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Faqat POST qabul qilinadi' });

  const rawKey = process.env.GEMINI_API_KEY;
  if (!rawKey) return res.status(500).json({ error: 'Vercel sozlamalarida GEMINI_API_KEY topilmadi' });
  const apiKey = rawKey.trim().replace(/^["']|["']$/g, '');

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
      return await handleScan(apiKey, body.image, res);
    }
    if (mode === 'enrich') {
      return await handleEnrich(apiKey, body.words, res);
    }
    return res.status(400).json({ error: "Noma'lum so'rov turi (mode: scan | enrich)" });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Server xatosi' });
  }
}
