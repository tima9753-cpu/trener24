// Оплата Premium через ЮKassa (самозанятый, без чеков 54-ФЗ — доход регистрирует «Мой налог»).
//   YK_SHOP_ID  — shopId магазина из кабинета ЮKassa
//   YK_SECRET   — секретный ключ API (вводит владелец скриптом deploy/set-yookassa.sh)
// Пока ключей нет, модуль выключен и бот принимает заявки, как раньше.
//
// Как работает: кнопка тарифа ведёт на /pay/<тариф> → сервер создаёт платёж → страница ЮKassa →
// ЮKassa шлёт уведомление на /api/pay/notify → сервер сам перепроверяет платёж по API (телу уведомления не верим) →
// продлевает subs.paid_until и пишет человеку «Premium активен до …».
// Если уведомление потерялось, раз в 3 минуты сервер сам опрашивает неоплаченные платежи.
// Бонусы за друзей (server/ref.js) списываются автоматически: частично — платёж ЮKassa на остаток,
// полностью — страница подтверждения «Оплатить бонусами» без ЮKassa.
const crypto = require('crypto');
const express = require('express');

const PLANS = {
  month: { title: 'Месяц', rub: 490, days: 30 },
  '3m': { title: '3 месяца', rub: 1190, days: 91 },
  year: { title: 'Год', rub: 3490, days: 365 }
};
const BASE = 'https://trener24app.ru';

function create(db, { token, admins, botName, ref }) {
  const SHOP = process.env.YK_SHOP_ID || '', KEY = process.env.YK_SECRET || '';
  const on = !!(SHOP && KEY);
  const AUTH = 'Basic ' + Buffer.from(SHOP + ':' + KEY).toString('base64');
  const BOT = botName || 'trener24sportlivebot';

  const tg = (m, b) => fetch(`https://api.telegram.org/bot${token}/${m}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json()).catch(() => ({}));
  const yk = async (method, p, body, idem) => {
    const r = await fetch('https://api.yookassa.ru/v3' + p, {
      method, headers: { Authorization: AUTH, 'Content-Type': 'application/json', ...(idem ? { 'Idempotence-Key': idem } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000)
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('ЮKassa ' + r.status + ': ' + (j.description || j.code || ''));
    return j;
  };

  try { db.exec('ALTER TABLE payments ADD COLUMN claim TEXT'); } catch (e) { /* уже есть */ }
  try { db.exec('ALTER TABLE payments ADD COLUMN bonus INTEGER NOT NULL DEFAULT 0'); } catch (e) { /* уже есть */ }
  const putPay = db.prepare('INSERT OR IGNORE INTO payments (id, tg_id, amount, plan, status, ref, created_at, bonus) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const getPay = db.prepare('SELECT * FROM payments WHERE id=?');
  const setStatus = db.prepare('UPDATE payments SET status=? WHERE id=?');
  const pending = db.prepare("SELECT id FROM payments WHERE status='pending' AND created_at > ?");
  const recent = db.prepare("SELECT id, created_at FROM payments WHERE tg_id=? AND plan=? AND status='pending' AND ref IS NOT NULL ORDER BY created_at DESC LIMIT 1");
  const subGet = db.prepare('SELECT paid_until FROM subs WHERE tg_id=?');
  const subPut = db.prepare(`INSERT INTO subs (tg_id, plan, paid_until, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(tg_id) DO UPDATE SET plan=excluded.plan, paid_until=excluded.paid_until, updated_at=excluded.updated_at`);
  // subs ссылается на users: тех, кто пишет только боту, заводим здесь
  const userIns = db.prepare(`INSERT OR IGNORE INTO users (tg_id, first_name, username, lang, created_at, last_seen) VALUES (?, ?, ?, '', ?, ?)`);
  // платёж с сайта создаётся без Telegram ID: после оплаты человек возвращается в бота по ?start=pay_<claim>
  const byClaim = db.prepare('SELECT * FROM payments WHERE claim=?');
  const bindPay = db.prepare('UPDATE payments SET tg_id=? WHERE id=? AND tg_id IS NULL');
  const setClaim = db.prepare('UPDATE payments SET claim=? WHERE id=?');

  const dateRu = t => new Date(t + 5 * 3600e3).toISOString().slice(0, 10).split('-').reverse().join('.');
  const balance = uid => (ref && uid ? ref.balance(uid) : 0);
  const sign = u => crypto.createHmac('sha256', token).update('t24-pay:' + u).digest('hex').slice(0, 20);
  const payUrl = (uid, plan) => `${BASE}/pay/${plan}?u=${uid}&s=${sign(String(uid))}`;
  const fullBonus = (uid, planKey) => !!(uid && PLANS[planKey] && PLANS[planKey].rub - balance(uid) < 1);

  // ссылка на оплату; для человека из Telegram — одна и та же 50 минут, чтобы повторные нажатия не плодили платежи
  async function link(user, planKey) {
    const p = PLANS[planKey];
    if (!on || !p) return null;
    const uid = user && user.id ? +user.id : null;
    if (uid) {
      const r = recent.get(uid, planKey);
      if (r && Date.now() - r.created_at < 50 * 60e3) {
        const row = getPay.get(r.id);
        if (row && row.ref) return row.ref;
      }
      if (fullBonus(uid, planKey)) return payUrl(uid, planKey); // бонусов хватает — страница подтверждения
    }
    const bonus = uid ? Math.min(balance(uid), p.rub - 1) : 0;
    const cash = p.rub - bonus;
    const claim = uid ? null : crypto.randomBytes(12).toString('hex');
    const pay = await yk('POST', '/payments', {
      amount: { value: cash.toFixed(2), currency: 'RUB' },
      capture: true,
      confirmation: { type: 'redirect', return_url: `https://t.me/${BOT}?start=${uid ? 'paid' : 'pay_' + claim}` },
      description: `Тренер 24 Premium — ${p.title}${bonus ? ` (−${bonus} ₽ бонусами)` : ''}${uid ? ` (Telegram ID ${uid})` : ' (сайт)'}`.slice(0, 128),
      metadata: uid ? { tg_id: String(uid), plan: planKey, bonus: String(bonus) } : { plan: planKey, src: 'site' }
    }, crypto.randomUUID());
    const url = pay.confirmation && pay.confirmation.confirmation_url;
    if (uid) userIns.run(uid, String(user.first_name || '').slice(0, 64), String(user.username || '').slice(0, 64), Date.now(), Date.now());
    putPay.run(pay.id, uid, cash, planKey, 'pending', url || null, Date.now(), bonus);
    if (claim) setClaim.run(claim, pay.id);
    return url;
  }

  // человек вернулся в бота после оплаты с сайта: привязываем платёж к его Telegram и выдаём Premium
  async function claim(code, user) {
    if (!on || !/^[a-f0-9]{24}$/.test(String(code || ''))) return null;
    const row = byClaim.get(code);
    if (!row) return null;
    if (row.tg_id && row.tg_id !== +user.id) return 'other';
    if (!row.tg_id) {
      userIns.run(+user.id, String(user.first_name || '').slice(0, 64), String(user.username || '').slice(0, 64), Date.now(), Date.now());
      bindPay.run(+user.id, row.id);
    }
    return check(row.id);
  }

  // выдать Premium по платежу (один раз) и разослать сообщения
  function grant(id) {
    const row = getPay.get(id), p = row && PLANS[row.plan];
    if (!p || !row.tg_id) return 0;
    let until = 0;
    db.transaction(() => {
      if (getPay.get(id).status === 'succeeded') return; // параллельное уведомление уже выдало
      const s = subGet.get(row.tg_id);
      until = Math.max(Date.now(), (s && s.paid_until) || 0) + p.days * 864e5;
      subPut.run(row.tg_id, row.plan, until, Date.now());
      setStatus.run('succeeded', id);
    })();
    if (!until) return 0;
    const how = row.amount > 0 ? (row.bonus ? `${row.amount} ₽ + ${row.bonus} ₽ бонусами` : `${row.amount} ₽`) : `${row.bonus} ₽ бонусами`;
    tg('sendMessage', {
      chat_id: row.tg_id,
      text: `✅ Оплата прошла! Premium · ${p.title} активен до ${dateRu(until)}.\n\nВсе функции уже открыты: дневники, калории по фото, ИИ-тренер без ограничений, рацион и программа от ИИ. Жми «Открыть» 💪`,
      reply_markup: { inline_keyboard: [[{ text: '🔥 Открыть Тренер 24', web_app: { url: process.env.APP_URL || 'https://trener24app.ru/app/' } }]] }
    });
    for (const a of admins) tg('sendMessage', { chat_id: a, text: `💰 Оплата ${how} · Premium ${p.title}\nID ${row.tg_id} · до ${dateRu(until)}` });
    if (ref && row.amount > 0) { try { ref.onPaid(getPay.get(id)); } catch (e) { console.error('ref', e.message); } }
    return until;
  }

  // проверить платёж по API и, если оплачен, выдать Premium (повторный вызов ничего не удвоит)
  async function check(id) {
    if (!on || !/^[\w-]{10,64}$/.test(String(id || ''))) return null;
    const row = getPay.get(id);
    if (!row || ['succeeded', 'canceled', 'mismatch'].includes(row.status)) return row && row.status;
    if (row.status === 'pending') {
      const pay = await yk('GET', '/payments/' + id);
      const st = pay.status;
      if (st === 'canceled') { setStatus.run('canceled', id); return st; }
      if (st !== 'succeeded' || !pay.paid) return st;
      if (!PLANS[row.plan] || Math.round(parseFloat(pay.amount.value)) !== row.amount) { setStatus.run('mismatch', id); return 'mismatch'; }
      if (!row.tg_id) { // оплачено с сайта, человек ещё не вернулся в бота
        setStatus.run('paid_free', id);
        for (const a of admins) tg('sendMessage', { chat_id: a, text: `💰 Оплата ${row.amount} ₽ с сайта · Premium ${PLANS[row.plan].title}\nЖдём, когда покупатель вернётся в бота (платёж ${id})` });
        return 'paid_free';
      }
    }
    if (!row.tg_id) return row.status; // paid_free без привязки
    return grant(id) ? 'granted' : 'succeeded'; // granted — Premium выдан этим вызовом (сообщение уже ушло)
  }

  // оплата целиком бонусами (без ЮKassa); проверка баланса и списание — в одной транзакции
  function payBonus(uid, planKey) {
    const p = PLANS[planKey];
    if (!p || !uid) return null;
    const id = 'bonus-' + crypto.randomUUID();
    const ok = db.transaction(() => {
      if (p.rub - balance(uid) >= 1) return false;
      putPay.run(id, uid, 0, planKey, 'pending_bonus', null, Date.now(), p.rub);
      // статус pending_bonus не считается в used — переводим в succeeded сразу в grant() той же синхронной цепочкой
      return true;
    })();
    if (!ok) return null;
    setStatus.run('bonus', id);
    return grant(id) ? id : null;
  }

  const page = (title, body) => `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0c0b10;color:#fff;font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
.c{max-width:360px;margin:24px;padding:28px;border-radius:24px;background:#17151d;border:1px solid #2a2733;text-align:center}
h1{font-size:22px;margin:0 0 8px}p{color:#b9b5c6;margin:0 0 20px}b{color:#fff}
button,a.b{display:block;width:100%;box-sizing:border-box;padding:15px;border:0;border-radius:14px;background:linear-gradient(135deg,#ff5a1f,#ff2d75);color:#fff;font:700 16px system-ui;text-decoration:none;cursor:pointer}
a.l{display:block;margin-top:14px;color:#8f8aa0;font-size:14px}</style></head><body><div class="c">${body}</div></body></html>`;

  function mount(app) {
    // уведомления ЮKassa: payment.succeeded / payment.canceled. Отвечаем 200 всегда, статус проверяем сами
    app.post('/api/pay/notify', async (req, res) => {
      const id = req.body && req.body.object && req.body.object.id;
      try { await check(id); } catch (e) { console.error('pay notify', e.message); }
      res.json({ ok: true });
    });
    // прямой переход на оплату: /pay/month | /pay/3m | /pay/year
    //   с сайта — без параметров; из бота и приложения — ?u=<Telegram ID>&s=<подпись>, чтобы Premium сразу ушёл этому человеку
    const hits = new Map();
    const who = req => { const u = String((req.query.u || (req.body && req.body.u)) || ''), s = String((req.query.s || (req.body && req.body.s)) || ''); return /^\d{3,15}$/.test(u) && s === sign(u) ? +u : null; };
    app.get('/pay/:plan', async (req, res) => {
      const plan = req.params.plan, p = PLANS[plan];
      if (!p) return res.redirect(302, '/#price');
      if (!on) return res.redirect(302, `https://t.me/${BOT}?start=buy_${plan}`);
      const uid = who(req);
      if (uid && fullBonus(uid, plan)) { // бонусов хватает на весь тариф — спрашиваем подтверждение
        res.set('Cache-Control', 'no-store');
        return res.type('html').send(page('Оплата бонусами', `<h1>Premium · ${p.title}</h1><p>Спишем <b>${p.rub} ₽</b> с бонусного счёта.<br>На счёте: ${balance(uid)} ₽</p>
<form method="post" action="/pay/${plan}/bonus"><input type="hidden" name="u" value="${uid}"><input type="hidden" name="s" value="${sign(String(uid))}"><button>Оплатить бонусами</button></form>
<a class="l" href="https://t.me/${BOT}">Вернуться в бота</a>`));
      }
      if (!uid) { // защита от накрутки пустых платежей с сайта: 15 в час с одного адреса
        const k = req.ip, h = (hits.get(k) || []).filter(t => Date.now() - t < 3600e3);
        if (h.length >= 15) return res.redirect(302, `https://t.me/${BOT}?start=buy_${plan}`);
        h.push(Date.now()); hits.set(k, h);
        if (hits.size > 5000) hits.clear();
      }
      try {
        const url = await link(uid ? { id: uid } : null, plan);
        if (url) return res.redirect(303, url);
      } catch (e) { console.error('pay page', e.message); }
      res.redirect(302, `https://t.me/${BOT}?start=buy_${plan}`);
    });
    app.post('/pay/:plan/bonus', express.urlencoded({ extended: false, limit: '2kb' }), (req, res) => {
      const plan = req.params.plan, uid = who(req);
      if (!PLANS[plan] || !uid) return res.redirect(303, '/#price');
      const id = payBonus(uid, plan);
      res.set('Cache-Control', 'no-store');
      if (!id) return res.type('html').send(page('Не хватает бонусов', `<h1>Не хватает бонусов</h1><p>На счёте ${balance(uid)} ₽. Остаток можно доплатить картой или СБП.</p><a class="b" href="${payUrl(uid, plan).replace(BASE, '')}">Оплатить с доплатой</a>`));
      res.type('html').send(page('Premium активен', `<h1>✅ Premium активен</h1><p>Оплачено бонусами. Все функции уже открыты.</p><a class="b" href="https://t.me/${BOT}?start=paid">Вернуться в Тренер 24</a>`));
    });
  }

  // страховка на случай потерянного уведомления
  async function sweep() {
    if (!on) return;
    for (const r of pending.all(Date.now() - 7 * 864e5)) { try { await check(r.id); } catch (e) { console.error('pay sweep', e.message); } }
  }

  return { on, PLANS, link, check, claim, mount, sweep, payUrl, payBonus, balance };
}

module.exports = { create, PLANS };
