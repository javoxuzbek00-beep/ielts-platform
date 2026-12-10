// Local dev server: serves index.html and runs the real api/auth.js + api/ai.js
// against an in-memory fake Supabase (auth + PostgREST subset). Usage: node devserver.mjs <repoDir> <port>
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = process.argv[2];
const port = Number(process.argv[3] || 5600);
process.env.SUPABASE_URL = 'http://fake.supabase';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'sb_secret_TESTONLY';
process.env.GEMINI_API_KEY = 'test';

// ---------- fake Supabase ----------
const db = { users: [], tokens: new Map(), user_data: [], versions: [], vid: 1, cache: [
  { word_key: 'mitigate', word: 'mitigate', phonetic: '/ˈmɪtɪɡeɪt/', en_meaning: 'to make less severe', uz_meaning: 'yumshatmoq', context_sentence: 'We must mitigate risks.' },
  { word_key: 'apple', word: 'apple', phonetic: '/ˈæp.əl/', en_meaning: 'a round fruit', uz_meaning: 'olma', context_sentence: 'She ate an apple.' }
] };
globalThis.__fakeDb = db;
const realFetch = globalThis.fetch;
const json = (status, body) => new Response(status === 204 || body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let clock = 0;
const nowIso = () => new Date(Date.now() + (clock++)).toISOString();
function issue(u) {
  const t = 'tok_' + Math.random().toString(36).slice(2);
  db.tokens.set(t, u.id);
  return { access_token: t, refresh_token: 'r_' + t, expires_in: 3600, user: u };
}
function parseFilters(sp) {
  const f = [];
  for (const [k, v] of sp) {
    if (['select', 'order', 'limit', 'on_conflict'].includes(k)) continue;
    const m = v.match(/^(eq|in|lt|gte)\.(.*)$/s);
    if (m) f.push([k, m[1], m[2]]);
  }
  return f;
}
const match = (row, f) => f.every(([k, op, v]) => op === 'lt' ? String(row[k]) < v : op === 'gte' ? String(row[k]) >= v : op === 'eq' ? String(row[k]) === v : v.replace(/^\(|\)$/g, '').split(',').map(x => x.replace(/^"|"$/g, '')).includes(String(row[k])));
function project(row, sel) { if (!sel || sel === '*') return row; const o = {}; sel.split(',').forEach(k => { o[k] = row[k]; }); return o; }

globalThis.fetch = async (url, opts = {}) => {
  url = String(url);
  if (!url.startsWith('http://fake.supabase')) {
    if (url.includes('generativelanguage')) return json(503, { error: { message: 'offline test' } });
    if (url.startsWith('https://api.telegram.org/')) { (db.telegram ||= []).push(JSON.parse(opts.body || '{}')); return json(200, { ok: true }); }
    return realFetch(url, opts);
  }
  const u = new URL(url);
  const method = (opts.method || 'GET').toUpperCase();
  const body = opts.body ? JSON.parse(opts.body) : null;
  const auth = (opts.headers?.Authorization || '').replace('Bearer ', '');
  const p = u.pathname;
  if (p === '/auth/v1/settings') return json(200, { external: { google: true } });
  if (p === '/auth/v1/admin/users') {
    if (db.users.find(x => x.email === body.email)) return json(422, { msg: 'already registered' });
    const user = { id: crypto.randomUUID(), email: body.email, pw: body.password, user_metadata: body.user_metadata, app_metadata: { provider: 'email' } };
    db.users.push(user); return json(200, user);
  }
  if (p === '/auth/v1/token') {
    if (u.searchParams.get('grant_type') === 'password') {
      const user = db.users.find(x => x.email === body.email && x.pw === body.password);
      return user ? json(200, issue(user)) : json(400, { error: 'invalid_grant' });
    }
    const uid = db.tokens.get(String(body.refresh_token).slice(2));
    const user = db.users.find(x => x.id === uid);
    return user ? json(200, issue(user)) : json(401, {});
  }
  if (p === '/auth/v1/user') {
    const user = db.users.find(x => x.id === db.tokens.get(auth));
    return user ? json(200, user) : json(401, {});
  }
  const table = p.replace('/rest/v1/', '');
  const rows = table === 'user_data' ? db.user_data : table === 'user_data_versions' ? db.versions : table === 'feedback' ? (db.feedback ||= []) : db.cache;
  const f = parseFilters(u.searchParams);
  const sel = u.searchParams.get('select');
  if (method === 'GET') {
    let out = rows.filter(r => match(r, f));
    if (u.searchParams.get('order')?.startsWith('saved_at.desc')) out = [...out].sort((a, b) => b.saved_at.localeCompare(a.saved_at));
    if (u.searchParams.get('limit')) out = out.slice(0, Number(u.searchParams.get('limit')));
    return json(200, out.map(r => project(r, sel)));
  }
  if (method === 'POST') {
    if (table === 'user_data') {
      if (db.user_data.find(r => r.user_id === body.user_id)) return json(409, { code: '23505' });
      const row = { ...body, updated_at: nowIso() }; db.user_data.push(row); return json(201, [project(row, sel)]);
    }
    if (table === 'feedback') { db.feedback.push({ id: (db.feedback.length + 1), created_at: nowIso(), ...body }); return json(201); }
    if (table === 'user_data_versions') { db.versions.push({ id: db.vid++, saved_at: nowIso(), ...body }); return json(201); } // saved_at berilsa o'shani oladi
    return json(201);
  }
  if (method === 'PATCH') {
    const hit = rows.filter(r => match(r, f));
    hit.forEach(r => Object.assign(r, body, { updated_at: nowIso() }));
    return json(200, hit.map(r => project(r, sel)));
  }
  if (method === 'DELETE') {
    const keep = rows.filter(r => !match(r, f)); rows.splice(0, rows.length, ...keep); return json(204);
  }
  return json(400, {});
};

const auth = (await import(pathToFileURL(path.join(repo, 'api/auth.js')).href)).default;
const ai = (await import(pathToFileURL(path.join(repo, 'api/ai.js')).href)).default;
export { auth, ai, db };

if (process.argv[1] && process.argv[1].endsWith('devserver.mjs')) {
  http.createServer(async (req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', async () => {
      const send = { status(c) { this.c = c; return this; }, setHeader(k, v) { res.setHeader(k, v); }, json(o) { res.writeHead(this.c || 200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); }, end() { res.end(); } };
      if (req.url === '/__db') { res.end(JSON.stringify({ user_data: db.user_data.map(r => ({ user_id: r.user_id, login: r.login, words: r.data.decks?.reduce((n, d) => n + d.words.length, 0), bytes: JSON.stringify(r.data).length })), versions: db.versions.length, users: db.users.length })); return; }
      if (req.url.startsWith('/__offline')) { globalThis.__offline = req.url.endsWith('on'); res.end('ok'); return; }
      if (req.url.startsWith('/api/')) {
        if (globalThis.__offline) { req.socket.destroy(); return; }
        req.body = raw ? JSON.parse(raw) : {};
        const h = req.url.startsWith('/api/auth') ? auth : ai;
        try { await h(req, send); } catch (e) { res.writeHead(500); res.end(String(e)); }
        return;
      }
      const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
      const asset = rel && path.join(repo, rel);
      if (asset && asset.startsWith(path.resolve(repo)) && fs.existsSync(asset) && fs.statSync(asset).isFile()) { const t = { '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.css': 'text/css', '.js': 'text/javascript' }[path.extname(asset)] || 'application/octet-stream'; res.writeHead(200, { 'content-type': t }); res.end(fs.readFileSync(asset)); return; }
      const file = path.join(repo, 'index.html');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(fs.readFileSync(file));
    });
  }).listen(port, () => console.log('dev on ' + port));
}
