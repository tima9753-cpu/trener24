// Тренер 24 — сервер в России: мини-приложение, бот, база пользователей.
// ИИ — только российский (Cloud.ru, см. api/ai.js), зарубежный выключен. Все данные пользователей лежат только здесь, в SQLite.
//
// Переменные окружения (.env рядом с этим файлом):
//   BOT_TOKEN      — токен бота от @BotFather (обязательно)
//   APP_URL        — адрес мини-приложения, например https://trener24app.ru/app/
//   CLOUDRU_KEY    — ключ Cloud.ru Foundation Models (ИИ); FOREIGN_AI=1 — аварийно разрешить OpenAI через Vercel (AI_PROXY)
//   CRON_SECRET    — случайная строка для ежедневных постов
//   DB_PATH        — путь к базе, по умолчанию ./data/trener24.sqlite
//   PORT           — порт, по умолчанию 3000
//   ADMIN_IDS      — Telegram ID владельцев через запятую: им в профиле видна «База клиентов»
//   NOTIFY_BM      — 0, чтобы выключить разовое напоминание о замерах
//   RK_LOGIN, RK_PASS1, RK_PASS2 (+RK_TEST, RK_HASH) — Robokassa, основная оплата; YK_SHOP_ID, YK_SECRET — ЮKassa, запасная (server/pay.js)
//   PAYWALL        — 1, чтобы после пробных 3 дней закрыть дневники для бесплатных (включать вместе с оплатой)
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const Database = require('better-sqlite3');

(() => { // простой загрузчик .env без зависимостей
  const f = path.join(__dirname, '.env');
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
})();

const ROOT = path.join(__dirname, '..');
const PORT = +process.env.PORT || 3000;
const AI_PROXY = process.env.AI_PROXY || 'https://trener24.vercel.app/api/ai';
const TOKEN = process.env.BOT_TOKEN || '';
const PROXY_SIG = crypto.createHmac('sha256', TOKEN).update('t24-proxy').digest('hex');

// С 03.12.2026 ИИ только российский: Cloud.ru (CLOUDRU_KEY в .env), запасные модели — тоже на Cloud.ru (см. api/ai.js).
// Зарубежный ИИ (OpenAI через Vercel) выключен по решению владельца. Аварийно вернуть запасной путь в OpenAI — FOREIGN_AI=1 в .env
// (только после уведомления РКН о трансграничной передаче). AI_LOCAL=0 — всё через Vercel (тоже только с FOREIGN_AI=1).
const FOREIGN_AI = process.env.FOREIGN_AI === '1';
const AI_LOCAL = !!process.env.CLOUDRU_KEY && !(process.env.AI_LOCAL === '0' && FOREIGN_AI);
if (!process.env.CLOUDRU_KEY) console.error('Нет CLOUDRU_KEY: ИИ не работает (зарубежный ИИ выключен)');
const aiHandler = require(path.join(ROOT, 'api', 'ai.js'));
const AI_STAT = { local: 0, fail: 0, foreign: 0, lastErr: '' };
function aiLocal(body) {
  return new Promise(resolve => {
    let code = 200;
    const res = { status(c) { code = c; return res; }, json(o) { resolve({ status: code, text: JSON.stringify(o) }); return res; } };
    Promise.resolve(aiHandler({ method: 'POST', headers: { 'x-t24-proxy': PROXY_SIG }, body }, res))
      .catch(e => resolve({ status: 502, text: JSON.stringify({ error: String(e && e.message || e) }) }));
  });
}
// один запрос к ИИ: Cloud.ru (внутри api/ai.js — основная и запасная российские модели)
async function aiCall(body, signal) {
  if (AI_LOCAL || !FOREIGN_AI) {
    const r = await aiLocal(body);
    if (r.status < 500) { AI_STAT.local++; return r; }
    AI_STAT.fail++; AI_STAT.lastErr = r.text.slice(0, 200);
    console.error('Cloud.ru не ответил:', r.text.slice(0, 200));
    if (!FOREIGN_AI) return r;
  }
  AI_STAT.foreign++;
  const f = await fetch(AI_PROXY, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-t24-proxy': PROXY_SIG }, body: JSON.stringify(body), signal });
  return { status: f.status, text: await f.text() };
}
// бот и каталог упражнений тоже ходят через aiCall: их запросы шлём на внутренний адрес этого сервера
const AI_INTERNAL = `http://127.0.0.1:${PORT}/api/ai-srv`;
process.env.AI_PROXY = AI_INTERNAL;

/* ---------- база ---------- */
const dbFile = process.env.DB_PATH || path.join(__dirname, 'data', 'trener24.sqlite');
fs.mkdirSync(path.dirname(dbFile), { recursive: true });
const db = new Database(dbFile);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  tg_id INTEGER PRIMARY KEY,
  first_name TEXT, username TEXT, lang TEXT,
  ref TEXT,                       -- код блогера, по которому пришёл
  consent_at INTEGER,             -- когда дал согласие на обработку данных
  created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS kv (   -- данные приложения: профиль, дневник, тренировки (JSON)
  tg_id INTEGER NOT NULL REFERENCES users(tg_id) ON DELETE CASCADE,
  k TEXT NOT NULL, v TEXT NOT NULL, t INTEGER NOT NULL,
  PRIMARY KEY (tg_id, k)
);
CREATE TABLE IF NOT EXISTS usage (  -- счётчики запросов к ИИ (без содержимого)
  tg_id INTEGER NOT NULL, type TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tg_id, type, day)
);
CREATE TABLE IF NOT EXISTS subs (   -- подписки (заполнится после подключения ЮKassa)
  tg_id INTEGER PRIMARY KEY REFERENCES users(tg_id) ON DELETE CASCADE,
  plan TEXT, paid_until INTEGER, updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY, tg_id INTEGER, amount INTEGER, plan TEXT, status TEXT, ref TEXT, created_at INTEGER
);
`);

const SYNCK = new Set(['p', 'log', 'wh', 'done', 'ws', 'wl', 'prd', 'mp', 'bm', 'chk', 'inv', 'prem']);
const now = () => Date.now();
const today = () => new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10); // сутки по UTC+5

/* ---------- проверка, что запрос пришёл из Telegram ---------- */
function checkInitData(initData) {
  if (!initData || !TOKEN) return null;
  const p = new URLSearchParams(initData);
  const hash = p.get('hash');
  if (!hash) return null;
  p.delete('hash');
  const dcs = [...p.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => k + '=' + v).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  const calc = crypto.createHmac('sha256', secret).update(dcs).digest('hex');
  if (calc.length !== hash.length || !crypto.timingSafeEqual(Buffer.from(calc), Buffer.from(hash))) return null;
  if (now() / 1000 - Number(p.get('auth_date') || 0) > 7 * 86400) return null;
  try { const u = JSON.parse(p.get('user') || '{}'); return u && u.id ? { ...u, start: p.get('start_param') || '' } : null; } catch (e) { return null; }
}
const upsertUser = db.prepare(`INSERT INTO users (tg_id, first_name, username, lang, ref, created_at, last_seen)
  VALUES (@id, @first_name, @username, @language_code, @ref, @t, @t)
  ON CONFLICT(tg_id) DO UPDATE SET first_name=excluded.first_name, username=excluded.username, lang=excluded.lang, last_seen=excluded.last_seen`);
function touch(u) {
  // приглашение друга: приложение открыто по ссылке с startapp=ref<ID> — запоминаем до первой записи о человеке
  if (global.T24_REFADD && /^ref\d{3,15}$/.test(u.start || '')) { try { global.T24_REFADD(u.id, u.start.slice(3)); } catch (e) { /* не мешаем входу */ } }
  const ref = /^ref_([a-z0-9_]{2,32})$/i.test(u.start || '') ? u.start.slice(4).toLowerCase() : null;
  upsertUser.run({ id: u.id, first_name: String(u.first_name || '').slice(0, 64), username: String(u.username || '').slice(0, 64), language_code: String(u.language_code || '').slice(0, 8), ref, t: now() });
}
function auth(req, res) {
  const u = checkInitData((req.body || {}).initData);
  if (!u) { res.status(401).json({ error: 'Открой приложение через Telegram-бота' }); return null; }
  touch(u);
  return u;
}

/* ---------- лимиты на ИИ: хранятся в базе, сутки по Оренбургу ---------- */
// Бесплатно (решение владельца 07.12.2026): только смотреть программу тренировок с техникой и рацион; ИИ, дневники и прогресс — в Premium.
// Первые 3 дня после регистрации и Premium (любой срок) — все функции и большие лимиты.
// barcodeImg = штрихкод/этикетка по фото, barcode = штрихкод цифрами.
const LIM_FREE = { photo: 0, machine: 0, barcodeImg: 0, text: 0, chat: 0, program: 0, meal: 0, barcode: 0 };
const LIM_PREM = { photo: 30, machine: 20, barcodeImg: 40, text: 60, chat: 150, program: 8, meal: 8, barcode: 40 };
const PHOTO_T = new Set(['photo', 'machine', 'barcodeImg']);
const LIM = LIM_PREM; // какие типы вообще считаются
const TRIAL_MS = 3 * 864e5;
const PAYWALL = process.env.PAYWALL === '1'; // закрывать дневники в приложении (включить вместе с оплатой)
const ADMINS = new Set(String(process.env.ADMIN_IDS || '').split(/[,\s]+/).filter(Boolean));
const subOf = db.prepare('SELECT paid_until FROM subs WHERE tg_id=?');
const userAt = db.prepare('SELECT created_at FROM users WHERE tg_id=?');
const isPaid = id => ADMINS.has(String(id)) || (() => { const s = subOf.get(id); return !!(s && s.paid_until > Date.now()); })();
// пробный срок — с первого появления: в приложении (users) или в боте (first_seen для тех, кто пишет только боту)
db.exec('CREATE TABLE IF NOT EXISTS first_seen (tg_id INTEGER PRIMARY KEY, t INTEGER NOT NULL)');
const seenGet = db.prepare('SELECT t FROM first_seen WHERE tg_id=?'), seenPut = db.prepare('INSERT OR IGNORE INTO first_seen (tg_id, t) VALUES (?, ?)');
const startOf = id => { const u = userAt.get(id); if (u) return u.created_at; const s = seenGet.get(id); if (s) return s.t; seenPut.run(id, Date.now()); return Date.now(); };
const trialLeft = id => Math.max(0, startOf(id) + TRIAL_MS - Date.now());
const isPrem = id => isPaid(id) || trialLeft(id) > 0;
const limOf = (id, type) => (isPrem(id) ? LIM_PREM : LIM_FREE)[type];
const LIM_WORD = { photo: 'фото еды', machine: 'фото тренажёра', barcodeImg: 'фото этикеток', text: 'запросов по еде', chat: 'вопросов тренеру', program: 'программ от ИИ', meal: 'рационов от ИИ', barcode: 'штрихкодов' };
const PHOTO_FREE_MSG = 'Распознавание по фото — в Premium. Бесплатно открыты программа тренировок и рацион в приложении. Все функции открываются сразу после оплаты любой подписки.';
function limitMsg(id, type) {
  const n = limOf(id, type);
  if (isPrem(id)) return `Лимит на сегодня исчерпан (${n} ${LIM_WORD[type] || 'запросов'}) — продолжим завтра.`;
  if (PHOTO_T.has(type)) return PHOTO_FREE_MSG;
  if (!n) return 'Это в Premium: бесплатно открыты программа тренировок и рацион в приложении. Все функции открываются сразу после оплаты любой подписки.';
  const F = { chat: ['вопрос тренеру', 'вопроса тренеру', 'вопросов тренеру'], text: ['подсчёт еды', 'подсчёта еды', 'подсчётов еды'] }[type] || ['запрос', 'запроса', 'запросов'];
  const w = n % 10 === 1 && n % 100 !== 11 ? F[0] : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? F[1] : F[2];
  return `Бесплатно — ${n} ${w} в день, на сегодня лимит исчерпан. Продолжим завтра. ` +
    'Без ограничений — в Premium: все функции открываются сразу после оплаты.';
}
const AI_TYPES = new Set(['photo', 'machine', 'text', 'chat', 'program', 'meal', 'barcode']); // что приложение может просить у ИИ
const getUse = db.prepare('SELECT n FROM usage WHERE tg_id=? AND type=? AND day=?');
const incUse = db.prepare(`INSERT INTO usage (tg_id, type, day, n) VALUES (?, ?, ?, 1)
  ON CONFLICT(tg_id, type, day) DO UPDATE SET n = n + 1`);
function overLimit(id, type) {
  if (!LIM[type]) return false;
  const r = getUse.get(id, type, today());
  return (r ? r.n : 0) >= limOf(id, type); // лимит 0 — функция недоступна совсем
}
// откуда пришли в бота: /start site, /start ref_блогер и т. п. — для воронки в базе клиентов
db.exec(`CREATE TABLE IF NOT EXISTS bot_starts (tg_id INTEGER NOT NULL, src TEXT NOT NULL, t INTEGER NOT NULL, PRIMARY KEY (tg_id, src))`);
const putStart = db.prepare('INSERT OR IGNORE INTO bot_starts (tg_id, src, t) VALUES (?, ?, ?)');
global.T24_START = (id, src) => { const s = String(src || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40); if (id && s) putStart.run(id, s, Date.now()); };
// общий счётчик для приложения и бота (бот работает в этом же процессе и берёт его отсюда)
global.T24_LIMIT = {
  over: (id, type) => overLimit(id, type),
  use: (id, type) => { if (LIM[type]) incUse.run(id, type, today()); },
  msg: (id, type) => limitMsg(id, type),
  prem: id => isPrem(id),
  paid: id => isPaid(id)
};

/* ---------- приложение ---------- */
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');
app.use(express.json({ limit: '6mb' }));

// каталог упражнений и их картинки: локальная копия открытой базы + русский перевод (server/exdb.js)
const EXDB = require('./exdb').create(db, { AI_PROXY: AI_INTERNAL, PROXY_SIG: TOKEN ? PROXY_SIG : '' });
// внутренний вход для бота и каталога: только с этого же сервера и только с подписью
app.post('/api/ai-srv', async (req, res) => {
  const ip = req.socket.remoteAddress || '';
  const sig = String(req.headers['x-t24-proxy'] || '');
  if (!/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(ip) || req.headers['x-forwarded-for'] || sig.length !== PROXY_SIG.length ||
    !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(PROXY_SIG))) return res.status(403).json({ error: 'forbidden' });
  try { const r = await aiCall(req.body || {}); res.status(r.status).type('application/json').send(r.text); }
  catch (e) { res.status(502).json({ error: 'ИИ временно недоступен' }); }
});
EXDB.mount(app);
// база клиентов для владельца (ADMIN_IDS в .env — Telegram ID через запятую)
require('./admin').create(db, { token: TOKEN, checkInitData, admins: process.env.ADMIN_IDS }).mount(app);
// оплата Premium через Robokassa (RK_*) или ЮKassa (YK_*), см. server/pay.js; бот берёт ссылки через global.T24_PAY
const tgSend = (m, b) => fetch(`https://api.telegram.org/bot${TOKEN}/${m}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json()).catch(() => ({}));
// приглашение друзей: 15% от оплат друга на бонусный счёт (server/ref.js)
const REF = require('./ref').create(db, { tg: tgSend, appUrl: process.env.APP_URL });
const PAY = require('./pay').create(db, { token: TOKEN, admins: [...ADMINS], ref: REF });
PAY.mount(app);
global.T24_REFADD = (friend, inviter) => REF.add(friend, inviter);
{ // бот: /start ref<ID> — тот же учёт, вызывается до первой записи о человеке
  const prev = global.T24_START;
  global.T24_START = (id, src) => { const m = String(src || '').match(/^ref(\d{3,15})$/i); if (m) { try { REF.add(id, m[1]); } catch (e) { /* не мешаем */ } } prev(id, src); };
}
const BOT_NAME = 'trener24sportlivebot';
const refLink = id => `https://t.me/${BOT_NAME}?start=ref${id}`;
// экран «Пригласить друга»: ссылка, сколько пришло и сколько заработано
app.post('/api/ref', (req, res) => {
  const u = auth(req, res);
  if (!u) return;
  res.json({ link: refLink(u.id), rate: REF.RATE, ...REF.stats(u.id) });
});
// QR-код ссылки приглашения (только ссылки на нашего бота)
const QR = require('qrcode');
app.get('/api/qr', async (req, res) => {
  const d = String(req.query.d || '');
  if (!new RegExp(`^https://t\\.me/${BOT_NAME}\\?start=ref\\d{3,15}$`).test(d)) return res.status(400).end();
  try {
    const svg = await QR.toString(d, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#111111', light: '#ffffff' } });
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    res.type('image/svg+xml').send(svg);
  } catch (e) { res.status(500).end(); }
});
global.T24_PAY = PAY.on ? { link: (user, plan) => PAY.link(user, plan), claim: (c, user) => PAY.claim(c, user), url: (id, plan) => PAY.payUrl(id, plan), balance: id => REF.balance(id) } : null;
// мини-приложение: кнопка тарифа сразу получает ссылку на оплату
app.post('/api/pay', async (req, res) => {
  const u = auth(req, res);
  if (!u) return;
  const plan = String((req.body || {}).plan || '');
  if (!PAY.on || !PAY.PLANS[plan]) return res.json({ url: null });
  try { res.json({ url: await PAY.link(u, plan) }); } catch (e) { console.error('pay app', e.message); res.json({ url: null }); }
});

// мини-приложение
app.get(['/app', '/app/'], (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(ROOT, 'index.html'));
});

// страница, оферта, политика
const SITE = path.join(ROOT, 'site');
// браузеры и Telegram сами просят /favicon.ico — отдаём значок бренда (PNG), а не 404
app.get('/favicon.ico', (req, res) => { res.set('Cache-Control', 'public, max-age=604800'); res.type('image/png').sendFile(path.join(SITE, 'img', 'brand', 'favicon-64.png')); });
app.use(express.static(SITE, { extensions: ['html'], maxAge: '1h' }));

// тариф человека: приложение заранее знает, доступно ли фото (права всё равно проверяются в /api/ai)
app.post('/api/me', (req, res) => {
  const u = auth(req, res);
  if (!u) return;
  const paid = isPaid(u.id), left = paid ? 0 : trialLeft(u.id), prem = paid || left > 0;
  // gate: закрывать дневники; пока оплата не подключена (PAYWALL выключен) — не закрываем
  res.json({ prem, paid, trial: !paid && left > 0, trialLeft: left, gate: PAYWALL && !prem, photo: limOf(u.id, 'photo') > 0, lim: prem ? LIM_PREM : LIM_FREE,
    // готовые подписанные ссылки на оплату: кнопка тарифа в приложении открывает их сразу, без бота
    pay: PAY.on ? Object.fromEntries(Object.keys(PAY.PLANS).map(k => [k, PAY.payUrl(u.id, k)])) : null,
    bonus: REF.balance(u.id) });
});

// ИИ: проверяем пользователя и лимит здесь, сам запрос — через посредника за рубежом
app.post('/api/ai', async (req, res) => {
  const b = req.body || {};
  const u = auth(req, res);
  if (!u) return;
  if (b.type === 'sub') { // подписка на канал — Telegram доступен из России напрямую
    try {
      const ch = process.env.NEWS_ID || '-1005811785963';
      const r = await (await fetch(`https://api.telegram.org/bot${TOKEN}/getChatMember?chat_id=${ch}&user_id=${u.id}`)).json();
      if (!r.ok) return res.json({ sub: null });
      const st = r.result.status;
      return res.json({ sub: ['creator', 'administrator', 'member'].includes(st) || (st === 'restricted' && !!r.result.is_member) });
    } catch (e) { return res.json({ sub: null }); }
  }
  if (!AI_TYPES.has(b.type)) return res.status(400).json({ error: 'Неизвестный запрос' });
  const lt = b.type === 'barcode' && b.image ? 'barcodeImg' : b.type; // этикетка по фото считается как фото
  if (overLimit(u.id, lt)) return res.status(429).json({ error: limitMsg(u.id, lt), limit: true, photo: PHOTO_T.has(lt) });
  try {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 58000);
    const { initData, ...anon } = b; // за границу уходит запрос без имени и Telegram ID
    // и без сведений о здоровье (152-ФЗ, специальная категория) — даже если старая версия приложения их прислала
    if (anon.profile && typeof anon.profile === 'object') {
      const { flags, flagsText, health, pdAgree, ...pr } = anon.profile;
      anon.profile = pr;
    }
    if (typeof anon.context === 'string') anon.context = anon.context.split(/(?<=\.)\s+/).filter(l => !/^Самочувствие/i.test(l)).join(' ');
    const r = await aiCall(anon, ctrl.signal);
    clearTimeout(timer);
    if (r.status < 300 && LIM[lt]) incUse.run(u.id, lt, today());
    res.status(r.status).type('application/json').send(r.text);
  } catch (e) {
    res.status(502).json({ error: 'ИИ временно недоступен' });
  }
});

// синхронизация данных приложения: побеждает более свежая запись
const getAll = db.prepare('SELECT k, v, t FROM kv WHERE tg_id=?');
const getOne = db.prepare('SELECT t FROM kv WHERE tg_id=? AND k=?');
const putOne = db.prepare(`INSERT INTO kv (tg_id, k, v, t) VALUES (?, ?, ?, ?)
  ON CONFLICT(tg_id, k) DO UPDATE SET v=excluded.v, t=excluded.t WHERE excluded.t > kv.t`);
app.post('/api/sync', (req, res) => {
  const u = auth(req, res);
  if (!u) return;
  const set = (req.body || {}).set || {};
  let saved = 0;
  db.transaction(() => {
    for (const [k, o] of Object.entries(set)) {
      if (!SYNCK.has(k) || !o || typeof o.v !== 'string' || o.v.length > 2e6 || !(o.t > 0)) continue;
      try { JSON.parse(o.v); } catch (e) { continue; }
      const t = Math.min(+o.t, now() + 60e3);
      const cur = getOne.get(u.id, k);
      if (!cur || t > cur.t) { putOne.run(u.id, k, o.v, t); saved++; }
    }
  })();
  const out = {};
  if ((req.body || {}).get) for (const r of getAll.all(u.id)) out[r.k] = { v: r.v, t: r.t };
  res.json({ ok: true, saved, data: out });
});

// согласие на обработку персональных данных
app.post('/api/consent', (req, res) => {
  const u = auth(req, res);
  if (!u) return;
  db.prepare('UPDATE users SET consent_at=COALESCE(consent_at, ?) WHERE tg_id=?').run(now(), u.id);
  res.json({ ok: true });
});

// удаление всех данных по запросу пользователя (право по 152-ФЗ)
app.post('/api/forget', (req, res) => {
  const u = auth(req, res);
  if (!u) return;
  db.transaction(() => {
    db.prepare('DELETE FROM kv WHERE tg_id=?').run(u.id);
    db.prepare('DELETE FROM usage WHERE tg_id=?').run(u.id);
    db.prepare('DELETE FROM users WHERE tg_id=? AND tg_id NOT IN (SELECT tg_id FROM subs)').run(u.id);
  })();
  res.json({ ok: true });
});

// бот: тот же обработчик, что на Vercel
const bot = require(path.join(ROOT, 'api', 'bot.js'));
app.all('/api/bot', (req, res) => bot(req, res));

app.get('/health', (req, res) => {
  const users = db.prepare('SELECT COUNT(*) n FROM users').get().n;
  res.json({ ok: true, users });
});

/* ---------- ежедневные посты: 08:00 по Оренбургу ---------- */
let lastDaily = '';
setInterval(async () => {
  const d = new Date(Date.now() + 5 * 3600e3);
  const day = d.toISOString().slice(0, 10);
  if (d.getUTCHours() === 8 && d.getUTCMinutes() < 10 && lastDaily !== day) {
    lastDaily = day;
    try {
      await fetch(`http://127.0.0.1:${PORT}/api/bot?cron=1`, { headers: { authorization: 'Bearer ' + (process.env.CRON_SECRET || '') } });
    } catch (e) { console.error('daily', e.message); }
  }
}, 60e3).unref();

/* ---------- напоминание о замерах тела в боте: один раз, днём ---------- */
const NOTIFY = require('./notify').create(db, { token: TOKEN, appUrl: process.env.APP_URL });

if (require.main === module) {
  if (!TOKEN) console.warn('BOT_TOKEN не задан — проверка пользователей и бот работать не будут');
  app.listen(PORT, '127.0.0.1', () => console.log('Тренер 24 слушает порт', PORT));
  setTimeout(() => EXDB.worker().catch(e => console.error('exdb', e.message)), 5000);
  setInterval(() => EXDB.worker().catch(e => console.error('exdb', e.message)), 3600e3).unref();
  if (PAY.on) setInterval(() => PAY.sweep().catch(e => console.error('pay', e.message)), 3 * 60e3).unref();
  if (process.env.NOTIFY_BM !== '0')setInterval(() => NOTIFY.run().catch(e => console.error('notify', e.message)), 15 * 60e3).unref();
}
module.exports = { app, db, checkInitData, EXDB, NOTIFY, PAY };
