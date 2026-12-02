// Оплата Premium через ЮKassa (самозанятый, без чеков 54-ФЗ — доход регистрирует «Мой налог»).
//   YK_SHOP_ID  — shopId магазина из кабинета ЮKassa
//   YK_SECRET   — секретный ключ API (вводит владелец скриптом /root/set-yookassa.sh)
// Пока ключей нет, модуль выключен и бот принимает заявки, как раньше.
//
// Как работает: бот создаёт платёж → человек платит на странице ЮKassa → ЮKassa шлёт уведомление
// на /api/pay/notify → сервер сам перепроверяет платёж по API (телу уведомления не верим) →
// продлевает subs.paid_until и пишет человеку «Premium активен до …».
// Если уведомление потерялось, раз в 3 минуты сервер сам опрашивает неоплаченные платежи за последние сутки.
const crypto = require('crypto');

const PLANS = {
  month: { title: 'Месяц', rub: 490, days: 30 },
  '3m': { title: '3 месяца', rub: 1190, days: 91 },
  year: { title: 'Год', rub: 3490, days: 365 }
};

function create(db, { token, admins, botName }) {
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

  const putPay = db.prepare('INSERT OR IGNORE INTO payments (id, tg_id, amount, plan, status, ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const getPay = db.prepare('SELECT * FROM payments WHERE id=?');
  const setStatus = db.prepare('UPDATE payments SET status=? WHERE id=?');
  const pending = db.prepare("SELECT id FROM payments WHERE status='pending' AND created_at > ?");
  const recent = db.prepare("SELECT id, created_at FROM payments WHERE tg_id=? AND plan=? AND status='pending' AND ref IS NOT NULL ORDER BY created_at DESC LIMIT 1");
  const subGet = db.prepare('SELECT paid_until FROM subs WHERE tg_id=?');
  const subPut = db.prepare(`INSERT INTO subs (tg_id, plan, paid_until, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(tg_id) DO UPDATE SET plan=excluded.plan, paid_until=excluded.paid_until, updated_at=excluded.updated_at`);
  // subs ссылается на users: тех, кто пишет только боту, заводим здесь
  const userIns = db.prepare(`INSERT OR IGNORE INTO users (tg_id, first_name, username, lang, created_at, last_seen) VALUES (?, ?, ?, '', ?, ?)`);

  const dateRu = t => new Date(t + 5 * 3600e3).toISOString().slice(0, 10).split('-').reverse().join('.');

  // платёж с сайта создаётся без Telegram ID: после оплаты человек возвращается в бота по ?start=pay_<claim>
  try { db.exec('ALTER TABLE payments ADD COLUMN claim TEXT'); } catch (e) { /* уже есть */ }
  const byClaim = db.prepare('SELECT * FROM payments WHERE claim=?');
  const bindPay = db.prepare('UPDATE payments SET tg_id=? WHERE id=? AND tg_id IS NULL');
  const setClaim = db.prepare('UPDATE payments SET claim=? WHERE id=?');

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
    }
    const claim = uid ? null : crypto.randomBytes(12).toString('hex');
    const pay = await yk('POST', '/payments', {
      amount: { value: p.rub.toFixed(2), currency: 'RUB' },
      capture: true,
      confirmation: { type: 'redirect', return_url: `https://t.me/${BOT}?start=${uid ? 'paid' : 'pay_' + claim}` },
      description: `Тренер 24 Premium — ${p.title}${uid ? ` (Telegram ID ${uid})` : ' (сайт)'}`.slice(0, 128),
      metadata: uid ? { tg_id: String(uid), plan: planKey } : { plan: planKey, src: 'site' }
    }, crypto.randomUUID());
    const url = pay.confirmation && pay.confirmation.confirmation_url;
    putPay.run(pay.id, uid, p.rub, planKey, 'pending', url || null, Date.now());
    if (claim) setClaim.run(claim, pay.id);
    if (uid) userIns.run(uid, String(user.first_name || '').slice(0, 64), String(user.username || '').slice(0, 64), Date.now(), Date.now());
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
    const p = PLANS[row.plan];
    let until = 0;
    db.transaction(() => {
      const cur = getPay.get(id);
      if (cur.status === 'succeeded') return; // параллельное уведомление уже выдало
      const s = subGet.get(row.tg_id);
      until = Math.max(Date.now(), (s && s.paid_until) || 0) + p.days * 864e5;
      subPut.run(row.tg_id, row.plan, until, Date.now());
      setStatus.run('succeeded', id);
    })();
    if (until) {
      tg('sendMessage', {
        chat_id: row.tg_id,
        text: `✅ Оплата прошла! Premium · ${p.title} активен до ${dateRu(until)}.\n\nВсе функции уже открыты: дневники, калории по фото, ИИ-тренер без ограничений, рацион и программа от ИИ. Жми «Открыть» 💪`,
        reply_markup: { inline_keyboard: [[{ text: '🔥 Открыть Тренер 24', web_app: { url: process.env.APP_URL || 'https://trener24app.ru/app/' } }]] }
      });
      for (const a of admins) tg('sendMessage', { chat_id: a, text: `💰 Оплата ${p.rub} ₽ · Premium ${p.title}\nID ${row.tg_id} · до ${dateRu(until)}` });
    }
    return until ? 'granted' : 'succeeded'; // granted — Premium выдан этим вызовом (сообщение уже ушло)
  }

  function mount(app) {
    // уведомления ЮKassa: payment.succeeded / payment.canceled. Отвечаем 200 всегда, статус проверяем сами
    app.post('/api/pay/notify', async (req, res) => {
      const id = req.body && req.body.object && req.body.object.id;
      try { await check(id); } catch (e) { console.error('pay notify', e.message); }
      res.json({ ok: true });
    });
    // прямой переход на оплату: /pay/month | /pay/3m | /pay/year
    //   с сайта — без параметров; из бота — ?u=<Telegram ID>&s=<подпись>, чтобы Premium сразу ушёл этому человеку
    const hits = new Map();
    app.get('/pay/:plan', async (req, res) => {
      const plan = req.params.plan;
      if (!PLANS[plan]) return res.redirect(302, '/#price');
      if (!on) return res.redirect(302, `https://t.me/${BOT}?start=buy_${plan}`);
      const u = String(req.query.u || ''), s = String(req.query.s || '');
      const user = /^\d{3,15}$/.test(u) && s === sign(u) ? { id: +u } : null;
      if (!user) { // защита от накрутки пустых платежей с сайта: 15 в час с одного адреса
        const k = req.ip, h = (hits.get(k) || []).filter(t => Date.now() - t < 3600e3);
        if (h.length >= 15) return res.redirect(302, `https://t.me/${BOT}?start=buy_${plan}`);
        h.push(Date.now()); hits.set(k, h);
        if (hits.size > 5000) hits.clear();
      }
      try {
        const url = await link(user, plan);
        if (url) return res.redirect(303, url);
      } catch (e) { console.error('pay page', e.message); }
      res.redirect(302, `https://t.me/${BOT}?start=buy_${plan}`);
    });
  }
  const sign = u => crypto.createHmac('sha256', token).update('t24-pay:' + u).digest('hex').slice(0, 20);
  const payUrl = (uid, plan) => `https://trener24app.ru/pay/${plan}?u=${uid}&s=${sign(String(uid))}`;

  // страховка на случай потерянного уведомления
  async function sweep() {
    if (!on) return;
    for (const r of pending.all(Date.now() - 864e5)) { try { await check(r.id); } catch (e) { console.error('pay sweep', e.message); } }
  }

  return { on, PLANS, link, check, claim, mount, sweep, payUrl };
}

module.exports = { create, PLANS };
