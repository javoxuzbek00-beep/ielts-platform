// Vercel serverless funksiya: shaxsiy profil (login + parol) va ma'lumotlarni bulutda saqlash.
//
// Supabase Auth ishlatiladi, lekin hammasi SERVER orqali:
//   - Foydalanuvchi faqat login (username) va parol kiritadi. Ichki email "<login>@users.ielts-arena.app"
//     ko'rinishida yaratiladi va darhol tasdiqlangan bo'ladi (pochta yuborilmaydi).
//   - Lug'atlar, XP, statistika public.user_data jadvalida (RLS yoqilgan, brauzer to'g'ridan-to'g'ri kira olmaydi).
//   - Brauzerga faqat foydalanuvchining o'z sessiya tokeni beriladi; service kalit hech qachon chiqmaydi.
//
// action: signup | login | refresh | load | save | check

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

function sessionOut(d) {
  const meta = d?.user?.user_metadata || {};
  return {
    access_token: d.access_token,
    refresh_token: d.refresh_token,
    expires_at: Math.floor(Date.now() / 1000) + (Number(d.expires_in) || 3600),
    user: { id: d.user?.id, login: meta.login || String(d.user?.email || '').split('@')[0], name: meta.name || '' }
  };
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

async function load(cfg, body) {
  const user = await userFromToken(cfg, body.access_token);
  if (!user) return [401, { error: 'Sessiya muddati tugagan. Qayta kiring.' }];
  const r = await sb(cfg, `/rest/v1/user_data?user_id=eq.${encodeURIComponent(user.id)}&select=data,updated_at`, {
    headers: serviceHeaders(cfg)
  });
  if (!r.ok) {
    console.error(JSON.stringify({ tag: 'user_data_load_failed', status: r.status }));
    return [500, { error: "Ma'lumotlarni yuklab bo'lmadi" }];
  }
  const row = Array.isArray(r.data) ? r.data[0] : null;
  return [200, { data: row ? row.data : null, updated_at: row ? row.updated_at : null }];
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

  const login = user.user_metadata?.login || String(user.email || '').split('@')[0];
  const savedAt = new Date().toISOString();
  const r = await sb(cfg, '/rest/v1/user_data?on_conflict=user_id&select=updated_at', {
    method: 'POST',
    headers: serviceHeaders(cfg, { Prefer: 'resolution=merge-duplicates,return=representation' }),
    body: JSON.stringify({ user_id: user.id, login, data, updated_at: savedAt })
  });
  if (!r.ok) {
    console.error(JSON.stringify({ tag: 'user_data_save_failed', status: r.status }));
    return [500, { error: "Bulutga saqlab bo'lmadi" }];
  }
  // Postgres vaqtni o'z formatida qaytaradi — "load" bilan bir xil satr bo'lishi uchun o'shani beramiz
  const row = Array.isArray(r.data) ? r.data[0] : null;
  return [200, { ok: true, saved_at: (row && row.updated_at) || savedAt }];
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Faqat POST qabul qilinadi' });

  const cfg = config();
  let body = req.body || {};
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (_) { body = {}; }
  }
  if (body.action === 'check') return res.status(200).json({ enabled: !!cfg });
  if (!cfg) return res.status(503).json({ error: "Profil xizmati hali sozlanmagan" });

  const actions = { signup, login, refresh, load, save };
  const fn = actions[body.action];
  if (!fn) return res.status(400).json({ error: "Noma'lum amal" });

  try {
    const [status, out] = await fn(cfg, body);
    return res.status(status).json(out);
  } catch (err) {
    console.error(JSON.stringify({ tag: 'auth_error', action: body.action, msg: redact(err.message) }));
    return res.status(500).json({ error: 'Server xatosi. Birozdan keyin qayta urinib ko\'ring.' });
  }
}
