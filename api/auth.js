// Vercel serverless funksiya: shaxsiy profil (login + parol) va ma'lumotlarni bulutda saqlash.
//
// Supabase Auth ishlatiladi, lekin hammasi SERVER orqali:
//   - Foydalanuvchi faqat login (username) va parol kiritadi. Ichki email "<login>@users.ielts-arena.app"
//     ko'rinishida yaratiladi va darhol tasdiqlangan bo'ladi (pochta yuborilmaydi).
//   - Lug'atlar, XP, statistika public.user_data jadvalida (RLS yoqilgan, brauzer to'g'ridan-to'g'ri kira olmaydi).
//   - Brauzerga faqat foydalanuvchining o'z sessiya tokeni beriladi; service kalit hech qachon chiqmaydi.
//
//   - "Google bilan kirish": Supabase OAuth (implicit flow) — token sahifa manziliga (#access_token=...) qaytadi.
//
// Ma'lumot yo'qolmasligi uchun himoyalar (save):
//   - Optimistik versiya: klient oxirgi ko'rgan updated_at ("base") ni yuboradi. Bulut undan keyin
//     o'zgargan bo'lsa — 409 + bulutdagi ma'lumot qaytadi, klient birlashtirib qayta yuboradi.
//   - Bo'sh / keskin kichik ma'lumot bulutdagi to'la ma'lumot ustiga yozilmaydi (aniq tasdiqsiz).
//   - Har 6 soatda oldingi holat user_data_versions jadvaliga nusxalanadi (oxirgi 8 tasi, ko'pi bilan 2 kun saqlanadi).
//   - O'chirilgan to'plam (data.deleted) zaxira nusxalardan ham olib tashlanadi.
//
// O'quvchilarning fikr-mulohazasi: Telegram'ga darhol yuboriladi (TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID)
// va/yoki public.feedback jadvaliga yoziladi. Ikkalasidan biri sozlangan bo'lsa yetarli.
//
// action: check | google_url | me | signup | login | refresh | load | save | versions | version | feedback

import { createHash } from 'node:crypto';

const LOGIN_RE = /^[a-z0-9_.]{3,24}$/;
const EMAIL_DOMAIN = 'users.ielts-arena.app';
const MAX_DATA_BYTES = 3_500_000; // Vercel body limiti 4.5 MB

function cleanSecret(value) {
  return String(value || '').replace(/\s+/g, '').replace(/^['"]+|['"]+$/g, '');
}

function config() {
  const url = cleanSecret(process.env.SUPABASE_URL).replace(/\/+$/, '');
  const key = cleanSecret(process.env.SUPABASE_SERVICE_ROLE_KEY);
  if (!url || !key) return null;
  return { url, key };
}

// Xato matnida kalit yoki token tasodifan chiqib qolmasin
function redact(message) {
  return String(message || '')
    .replace(/sb_(secret|publishable)_[A-Za-z0-9_-]+/g, '[redacted]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted]')
    .slice(0, 300);
}

function serviceHeaders(cfg, extra = {}) {
  const h = { apikey: cfg.key, 'Content-Type': 'application/json', ...extra };
  // Eski JWT ko'rinishidagi kalitlar Authorization sarlavhasini ham talab qiladi
  if (cfg.key.startsWith('eyJ') && !h.Authorization) h.Authorization = `Bearer ${cfg.key}`;
  return h;
}

async function sb(cfg, path, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(cfg.url + path, { ...opts, signal: ctrl.signal });
    let data = null;
    const text = await res.text();
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(t);
  }
}

const loginEmail = login => `${login}@${EMAIL_DOMAIN}`;

function normLogin(v) {
  return String(v || '').trim().toLowerCase();
}

function userOut(u) {
  const meta = u?.user_metadata || {};
  const provider = u?.app_metadata?.provider || 'email';
  return {
    id: u?.id,
    login: meta.login || String(u?.email || '').split('@')[0],
    name: meta.name || meta.full_name || '',
    provider
  };
}

function sessionOut(d) {
  return {
    access_token: d.access_token,
    refresh_token: d.refresh_token,
    expires_at: Math.floor(Date.now() / 1000) + (Number(d.expires_in) || 3600),
    user: userOut(d.user)
  };
}

const countWords = data => (Array.isArray(data?.decks) ? data.decks : [])
  .reduce((n, d) => n + (Array.isArray(d?.words) ? d.words.length : 0), 0);

const VERSION_EVERY_MS = 6 * 3600 * 1000;
const VERSIONS_KEEP = 8;
const VERSION_TTL_MS = 2 * 24 * 3600 * 1000; // zaxira nusxa 2 kun yashaydi, keyin o'chadi
const versionCutoff = () => new Date(Date.now() - VERSION_TTL_MS).toISOString();

// 2 kundan eski nusxalar — barcha foydalanuvchilar uchun (kirmay qo'ygan o'quvchilarniki ham) o'chiriladi.
// Har saqlashda chaqiriladi, lekin bitta server nusxasida 10 daqiqada ko'pi bilan bir marta.
let lastExpire = 0;
async function expireVersions(cfg) {
  if (Date.now() - lastExpire < 10 * 60 * 1000) return;
  lastExpire = Date.now();
  await sb(cfg, `/rest/v1/user_data_versions?saved_at=lt.${encodeURIComponent(versionCutoff())}`, {
    method: 'DELETE',
    headers: serviceHeaders(cfg, { Prefer: 'return=minimal' })
  });
}

async function passwordGrant(cfg, login, password) {
  return sb(cfg, '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: serviceHeaders(cfg),
    body: JSON.stringify({ email: loginEmail(login), password })
  });
}

async function userFromToken(cfg, token) {
  if (!token || typeof token !== 'string') return null;
  const r = await sb(cfg, '/auth/v1/user', {
    headers: { apikey: cfg.key, Authorization: `Bearer ${token}` }
  });
  return r.ok && r.data?.id ? r.data : null;
}

// ---------- action'lar ----------
async function signup(cfg, body) {
  const login = normLogin(body.login);
  const password = String(body.password || '');
  const name = String(body.name || '').trim().slice(0, 40);
  if (!LOGIN_RE.test(login)) return [400, { error: "Login 3–24 belgidan iborat bo'lsin: kichik lotin harflari, raqam, _ yoki ." }];
  if (password.length < 6 || password.length > 72) return [400, { error: "Parol kamida 6 ta belgidan iborat bo'lsin" }];

  const created = await sb(cfg, '/auth/v1/admin/users', {
    method: 'POST',
    headers: serviceHeaders(cfg),
    body: JSON.stringify({ email: loginEmail(login), password, email_confirm: true, user_metadata: { login, name } })
  });
  if (!created.ok) {
    const msg = JSON.stringify(created.data || {});
    if (created.status === 422 || /already|exists|registered/i.test(msg)) return [409, { error: "Bu login band. Boshqasini tanlang." }];
    console.error(JSON.stringify({ tag: 'auth_signup_failed', status: created.status, msg: redact(msg) }));
    return [500, { error: "Profil yaratib bo'lmadi. Birozdan keyin qayta urinib ko'ring." }];
  }

  const s = await passwordGrant(cfg, login, password);
  if (!s.ok) return [500, { error: "Profil yaratildi, lekin kirishda xato. Kirish oynasidan qayta urinib ko'ring." }];
  return [200, sessionOut(s.data)];
}

async function login(cfg, body) {
  const loginName = normLogin(body.login);
  const password = String(body.password || '');
  if (!LOGIN_RE.test(loginName) || !password) return [400, { error: "Login yoki parol noto'g'ri" }];
  const s = await passwordGrant(cfg, loginName, password);
  if (!s.ok) {
    if (s.status === 400 || s.status === 401) return [401, { error: "Login yoki parol noto'g'ri" }];
    if (s.status === 429) return [429, { error: "Juda ko'p urinish. Bir necha daqiqadan keyin qayta urinib ko'ring." }];
    return [500, { error: "Kirishda xato. Birozdan keyin qayta urinib ko'ring." }];
  }
  return [200, sessionOut(s.data)];
}

async function refresh(cfg, body) {
  if (!body.refresh_token) return [400, { error: 'Sessiya topilmadi' }];
  const s = await sb(cfg, '/auth/v1/token?grant_type=refresh_token', {
    method: 'POST',
    headers: serviceHeaders(cfg),
    body: JSON.stringify({ refresh_token: String(body.refresh_token) })
  });
  if (!s.ok) return [401, { error: 'Sessiya muddati tugagan. Qayta kiring.' }];
  return [200, sessionOut(s.data)];
}

async function check(cfg) {
  if (!cfg) return [200, { enabled: false, google: false }];
  let google = false;
  try {
    const r = await sb(cfg, '/auth/v1/settings', { headers: { apikey: cfg.key } });
    google = !!r.data?.external?.google;
  } catch (_) { google = false; }
  return [200, { enabled: true, google }];
}

// Google'dan keyin faqat shu saytning o'ziga qaytish mumkin
function googleUrl(cfg, body, req) {
  let back;
  try { back = new URL(String(body.redirect_to || '')); } catch (_) { return [400, { error: "Manzil noto'g'ri" }]; }
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(back.host);
  if (back.host !== host && !local) return [400, { error: "Manzil noto'g'ri" }];
  const url = `${cfg.url}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(back.origin + back.pathname)}`;
  return [200, { url }];
}

async function me(cfg, body) {
  const user = await userFromToken(cfg, body.access_token);
  if (!user) return [401, { error: 'Sessiya muddati tugagan. Qayta kiring.' }];
  return [200, { user: userOut(user) }];
}

async function readRow(cfg, userId) {
  const r = await sb(cfg, `/rest/v1/user_data?user_id=eq.${encodeURIComponent(userId)}&select=data,updated_at`, {
    headers: serviceHeaders(cfg)
  });
  if (!r.ok) throw new Error(`user_data read ${r.status} ${String(r.data?.code || '')}`.trim());
  return Array.isArray(r.data) ? r.data[0] || null : null;
}

async function load(cfg, body) {
  const user = await userFromToken(cfg, body.access_token);
  if (!user) return [401, { error: 'Sessiya muddati tugagan. Qayta kiring.' }];
  const row = await readRow(cfg, user.id);
  return [200, { data: row ? row.data : null, updated_at: row ? row.updated_at : null }];
}

// Oldingi holatdan nusxa (6 soatda bir marta), eng eskilari o'chiriladi
async function snapshot(cfg, userId, data, force = false) {
  try { await expireVersions(cfg); } catch (_) { /* keyingi safar */ }
  if (!countWords(data)) return;
  const last = await sb(cfg, `/rest/v1/user_data_versions?user_id=eq.${encodeURIComponent(userId)}&select=id,saved_at&order=saved_at.desc&limit=${VERSIONS_KEEP + 5}`, {
    headers: serviceHeaders(cfg)
  });
  const list = Array.isArray(last.data) ? last.data : [];
  if (!force && list[0] && Date.now() - Date.parse(list[0].saved_at) < VERSION_EVERY_MS) return;
  await sb(cfg, '/rest/v1/user_data_versions', {
    method: 'POST',
    headers: serviceHeaders(cfg, { Prefer: 'return=minimal' }),
    body: JSON.stringify({ user_id: userId, data, words: countWords(data) })
  });
  const extra = list.slice(VERSIONS_KEEP - 1).map(v => v.id);
  if (extra.length) {
    await sb(cfg, `/rest/v1/user_data_versions?user_id=eq.${encodeURIComponent(userId)}&id=in.(${extra.join(',')})`, {
      method: 'DELETE',
      headers: serviceHeaders(cfg, { Prefer: 'return=minimal' })
    });
  }
}

// O'chirilgan to'plamlar zaxira nusxalarda ham qolmasin: o'chirildimi, bulutdan butunlay ketadi.
// Nusxadan to'plam olib tashlanadi; bo'sh qolgan nusxa o'chiriladi.
async function purgeDeleted(cfg, userId, ids) {
  const gone = new Set((ids || []).map(String));
  if (!gone.size) return;
  const uid = encodeURIComponent(userId);
  const r = await sb(cfg, `/rest/v1/user_data_versions?user_id=eq.${uid}&select=id,data,saved_at`, { headers: serviceHeaders(cfg) });
  for (const v of Array.isArray(r.data) ? r.data : []) {
    const decks = v && v.data && Array.isArray(v.data.decks) ? v.data.decks : [];
    const keep = decks.filter(d => !gone.has(String(d && d.id)));
    if (keep.length === decks.length) continue;
    const data = { ...v.data, decks: keep, deleted: [...new Set([...(v.data.deleted || []), ...gone])].slice(-200) };
    const words = countWords(data);
    // Jadvalda faqat insert/delete huquqi bor: tozalangan nusxani yangi qator qilib yozamiz (sanasi o'sha), eskisini o'chiramiz
    if (words) {
      const ins = await sb(cfg, '/rest/v1/user_data_versions', {
        method: 'POST',
        headers: serviceHeaders(cfg, { Prefer: 'return=minimal' }),
        body: JSON.stringify({ user_id: userId, data, words, saved_at: v.saved_at })
      });
      if (!ins.ok) continue; // yozilmasa eskisini ham o'chirmaymiz
    }
    await sb(cfg, `/rest/v1/user_data_versions?user_id=eq.${uid}&id=eq.${Number(v.id)}`, {
      method: 'DELETE', headers: serviceHeaders(cfg, { Prefer: 'return=minimal' })
    });
  }
}

async function save(cfg, body) {
  const user = await userFromToken(cfg, body.access_token);
  if (!user) return [401, { error: 'Sessiya muddati tugagan. Qayta kiring.' }];
  const data = body.data;
  if (!data || typeof data !== 'object' || !Array.isArray(data.decks) || typeof data.stats !== 'object') {
    return [400, { error: "Ma'lumot formati noto'g'ri" }];
  }
  const payload = JSON.stringify(data);
  if (payload.length > MAX_DATA_BYTES) return [413, { error: "Ma'lumot hajmi juda katta" }];

  const login = userOut(user).login;
  const savedAt = new Date().toISOString();
  const current = await readRow(cfg, user.id);

  if (current) {
    // 1) Klient eskirgan holatdan yozmoqchi — avval bulutdagisini olsin
    if (String(body.base || '') !== String(current.updated_at)) {
      return [409, { error: 'conflict', reason: 'stale', data: current.data, updated_at: current.updated_at }];
    }
    // 2) Bo'sh yoki keskin kichik ma'lumot to'la ma'lumot ustiga yozilmaydi
    const now = countWords(data), was = countWords(current.data);
    if (was > 0 && now === 0 && !body.confirm_empty) {
      return [409, { error: 'conflict', reason: 'empty', data: current.data, updated_at: current.updated_at }];
    }
    if (was >= 10 && now < was * 0.5 && !body.confirm_shrink) {
      return [409, { error: 'conflict', reason: 'shrink', data: current.data, updated_at: current.updated_at }];
    }
    // Katta o'chirishdan oldin (ataylab bo'lsa ham) — har doim nusxa
    const bigDrop = was > 0 && now < was * 0.5;
    try { await snapshot(cfg, user.id, current.data, bigDrop); } catch (_) { /* nusxa ixtiyoriy */ }

    // Atomar: faqat updated_at hali ham "base" bo'lsa yangilanadi
    const r = await sb(cfg, `/rest/v1/user_data?user_id=eq.${encodeURIComponent(user.id)}&updated_at=eq.${encodeURIComponent(current.updated_at)}&select=updated_at`, {
      method: 'PATCH',
      headers: serviceHeaders(cfg, { Prefer: 'return=representation' }),
      body: JSON.stringify({ login, data, updated_at: savedAt })
    });
    if (!r.ok) {
      console.error(JSON.stringify({ tag: 'user_data_save_failed', status: r.status }));
      return [500, { error: "Bulutga saqlab bo'lmadi" }];
    }
    const row = Array.isArray(r.data) ? r.data[0] : null;
    if (!row) {
      const fresh = await readRow(cfg, user.id);
      return [409, { error: 'conflict', reason: 'stale', data: fresh?.data || null, updated_at: fresh?.updated_at || null }];
    }
    // Yangi o'chirilgan to'plam bo'lsa — zaxiralardan ham tozalaymiz (eski o'chirilganlar bilan birga)
    const before = new Set((current.data && current.data.deleted) || []);
    if ((data.deleted || []).some(id => !before.has(id))) {
      try { await purgeDeleted(cfg, user.id, data.deleted); } catch (e) { console.error(JSON.stringify({ tag: 'purge_deleted_failed', msg: redact(e && e.message) })); }
    }
    return [200, { ok: true, saved_at: row.updated_at }];
  }

  // Birinchi saqlash
  const r = await sb(cfg, '/rest/v1/user_data?select=updated_at', {
    method: 'POST',
    headers: serviceHeaders(cfg, { Prefer: 'return=representation' }),
    body: JSON.stringify({ user_id: user.id, login, data, updated_at: savedAt })
  });
  if (r.status === 409) {
    const fresh = await readRow(cfg, user.id);
    return [409, { error: 'conflict', reason: 'stale', data: fresh?.data || null, updated_at: fresh?.updated_at || null }];
  }
  if (!r.ok) {
    console.error(JSON.stringify({ tag: 'user_data_save_failed', status: r.status }));
    return [500, { error: "Bulutga saqlab bo'lmadi" }];
  }
  const row = Array.isArray(r.data) ? r.data[0] : null;
  return [200, { ok: true, saved_at: (row && row.updated_at) || savedAt }];
}

// ---------- Fikr-mulohaza ----------
// Kirmagan (mehmon) o'quvchi ham yozishi mumkin. IP o'zi saqlanmaydi — faqat tuzli xeshi (soatiga 5 ta xabar chegarasi uchun).
const FEEDBACK_KINDS = ['idea', 'bug', 'other'];
const FEEDBACK_PER_HOUR = 5;
const KIND_LABEL = { idea: '💡 Taklif', bug: '🐞 Xato', other: '💬 Boshqa' };
const feedbackHits = new Map(); // Supabase jadvali bo'lmasa ham ishlaydigan zaxira chegara (bitta server nusxasi ichida)

function telegramConfig() {
  const token = cleanSecret(process.env.TELEGRAM_BOT_TOKEN);
  const chat = cleanSecret(process.env.TELEGRAM_CHAT_ID);
  return token && chat ? { token, chat } : null;
}
const tgEsc = t => String(t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

async function sendTelegram(tg, fb) {
  const stars = fb.rating ? '⭐'.repeat(fb.rating) + '☆'.repeat(5 - fb.rating) + ` ${fb.rating}/5` : '';
  const who = fb.login
    ? `👤 ${fb.name ? tgEsc(fb.name) + ' · ' : ''}@${tgEsc(fb.login)}\n🆔 <code>${tgEsc(fb.user_id)}</code>`
    : `👤 mehmon (ro'yxatdan o'tmagan)${fb.device ? `\n📱 qurilma <code>${tgEsc(fb.device)}</code>` : ''}`;
  const lines = [
    `<b>${KIND_LABEL[fb.kind]}</b> · ${fb.lang.toUpperCase()}${fb.page ? ' · ' + tgEsc(fb.page) : ''}`,
    stars,
    '',
    fb.message ? tgEsc(fb.message) : '<i>(izohsiz, faqat baho)</i>',
    '',
    who,
    fb.contact ? `📞 ${tgEsc(fb.contact)}` : ''
  ].filter((l, i, arr) => l !== '' || (i > 0 && arr[i - 1] !== ''));
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(`https://api.telegram.org/bot${tg.token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: tg.chat, text: lines.join('\n').slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true }),
      signal: ctrl.signal
    });
    if (!res.ok) console.error(JSON.stringify({ tag: 'feedback_telegram_failed', status: res.status }));
    return res.ok;
  } catch (_) {
    console.error(JSON.stringify({ tag: 'feedback_telegram_failed', status: 0 }));
    return false;
  } finally { clearTimeout(t); }
}

async function feedback(cfg, body, req) {
  const message = String(body.message || '').replace(/\u0000/g, '').trim().slice(0, 2000);
  const rating = Number.isInteger(Number(body.rating)) && Number(body.rating) >= 1 && Number(body.rating) <= 5 ? Number(body.rating) : 0;
  // Baho qo'yilgan bo'lsa, izoh ixtiyoriy; bahosiz — kamida 3 belgi
  if (!rating && message.length < 3) return [400, { error: 'Xabar juda qisqa' }];
  if (message && message.length < 3) return [400, { error: 'Xabar juda qisqa' }];
  const device = String(body.device || '').replace(/[^a-z0-9]/gi, '').slice(0, 16);
  const kind = FEEDBACK_KINDS.includes(body.kind) ? body.kind : 'other';
  const contact = String(body.contact || '').trim().slice(0, 80);
  const tg = telegramConfig();
  let user = null;
  if (body.access_token) { try { user = await userFromToken(cfg, body.access_token); } catch (_) { user = null; } }
  const headers = (req && req.headers) || {};
  const ip = String(headers['x-forwarded-for'] || headers['x-real-ip'] || '').split(',')[0].trim();
  const ipHash = createHash('sha256').update(ip + '|' + cfg.key.slice(-16)).digest('hex').slice(0, 32);

  // Chegara: avval shu server nusxasidagi hisob, keyin (jadval bo'lsa) Supabase'dagi hisob
  const now = Date.now();
  const hits = (feedbackHits.get(ipHash) || []).filter(x => now - x < 3600 * 1000);
  const tooMany = [429, { error: "Juda ko'p xabar yubordingiz. Birozdan keyin yozing." }];
  if (hits.length >= FEEDBACK_PER_HOUR) return tooMany;
  const since = new Date(now - 3600 * 1000).toISOString();
  const recent = await sb(cfg, `/rest/v1/feedback?ip_hash=eq.${ipHash}&created_at=gte.${encodeURIComponent(since)}&select=id`, { headers: serviceHeaders(cfg) });
  const hasTable = recent.ok;
  if (!hasTable && !tg) {
    console.error(JSON.stringify({ tag: 'feedback_not_configured', status: recent.status }));
    return [503, { error: "Fikr qabul qilish hali sozlanmagan" }];
  }
  if (hasTable && Array.isArray(recent.data) && recent.data.length >= FEEDBACK_PER_HOUR) return tooMany;
  hits.push(now); feedbackHits.set(ipHash, hits);
  if (feedbackHits.size > 5000) feedbackHits.clear();

  const fb = {
    kind, message, contact, rating: rating || null, device,
    user_id: user ? user.id : null,
    login: user ? userOut(user).login : null,
    lang: body.lang === 'ru' ? 'ru' : 'uz',
    page: String(body.page || '').slice(0, 30),
    ua: String(headers['user-agent'] || '').slice(0, 160),
    ip_hash: ipHash
  };
  const [sent, stored] = await Promise.all([
    tg ? sendTelegram(tg, { ...fb, name: user ? userOut(user).name : '' }) : Promise.resolve(false),
    hasTable
      ? sb(cfg, '/rest/v1/feedback', { method: 'POST', headers: serviceHeaders(cfg, { Prefer: 'return=minimal' }), body: JSON.stringify(fb) })
          .then(r => { if (!r.ok) console.error(JSON.stringify({ tag: 'feedback_save_failed', status: r.status })); return r.ok; })
      : Promise.resolve(false)
  ]);
  if (!sent && !stored) return [500, { error: "Xabarni saqlab bo'lmadi. Birozdan keyin qayta urinib ko'ring." }];
  return [200, { ok: true }];
}

async function versions(cfg, body) {
  const user = await userFromToken(cfg, body.access_token);
  if (!user) return [401, { error: 'Sessiya muddati tugagan. Qayta kiring.' }];
  const r = await sb(cfg, `/rest/v1/user_data_versions?user_id=eq.${encodeURIComponent(user.id)}&select=id,saved_at,words&saved_at=gte.${encodeURIComponent(versionCutoff())}&order=saved_at.desc&limit=${VERSIONS_KEEP}`, {
    headers: serviceHeaders(cfg)
  });
  return [200, { versions: Array.isArray(r.data) ? r.data : [] }];
}

async function version(cfg, body) {
  const user = await userFromToken(cfg, body.access_token);
  if (!user) return [401, { error: 'Sessiya muddati tugagan. Qayta kiring.' }];
  const id = Number(body.id);
  if (!Number.isInteger(id)) return [400, { error: "Nusxa topilmadi" }];
  const r = await sb(cfg, `/rest/v1/user_data_versions?user_id=eq.${encodeURIComponent(user.id)}&id=eq.${id}&saved_at=gte.${encodeURIComponent(versionCutoff())}&select=data,saved_at`, {
    headers: serviceHeaders(cfg)
  });
  const row = Array.isArray(r.data) ? r.data[0] : null;
  if (!row) return [404, { error: "Nusxa topilmadi" }];
  return [200, { data: row.data, saved_at: row.saved_at }];
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Faqat POST qabul qilinadi' });

  const cfg = config();
  let body = req.body || {};
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (_) { body = {}; }
  }
  if (body.action === 'check') {
    const [status, out] = await check(cfg);
    return res.status(status).json(out);
  }
  if (!cfg) return res.status(503).json({ error: "Profil xizmati hali sozlanmagan" });

  const actions = { google_url: googleUrl, me, signup, login, refresh, load, save, versions, version, feedback };
  const fn = actions[body.action];
  if (!fn) return res.status(400).json({ error: "Noma'lum amal" });

  try {
    const [status, out] = await fn(cfg, body, req);
    return res.status(status).json(out);
  } catch (err) {
    console.error(JSON.stringify({ tag: 'auth_error', action: body.action, msg: redact(err.message) }));
    // Diagnostika uchun faqat jadval nomi va status kodi (kalit yoki token emas)
    const code = (String(err.message).match(/user_data[\w ]* \d{3}(?: [A-Z0-9]+)?/) || [''])[0];
    return res.status(500).json({ error: 'Server xatosi. Birozdan keyin qayta urinib ko\'ring.', code });
  }
}
