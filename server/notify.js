// Одно мягкое уведомление в боте: предложить замеры тела для оценки пропорций.
// Необязательно: шлём один раз, днём по Оренбургу, тем, кто заполнил анкету больше суток назад,
// а полных замеров (грудь, талия, бицепс, запястье) ещё нет.
const BM_KEYS = ['chest', 'waist', 'arm', 'wrist'];
const TEXT = '📏 Хочешь узнать, какие мышцы у тебя отстают?\n\n' +
  'Добавь замеры тела: шея, плечи, грудь, талия, руки, ноги и запястье. Я оценю пропорции, подскажу тип телосложения ' +
  'и, если захочешь, добавлю в программу упражнения для отстающих мышц.\n\n' +
  'Это необязательно: программа работает и без замеров. Нужна сантиметровая лента и 3 минуты.';

function create(db, { token, appUrl }) {
  db.exec(`CREATE TABLE IF NOT EXISTS notices (
    tg_id INTEGER NOT NULL, kind TEXT NOT NULL, t INTEGER NOT NULL, ok INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (tg_id, kind)
  )`);
  const cand = db.prepare(`SELECT u.tg_id, bm.v AS bm FROM users u
    JOIN kv p ON p.tg_id = u.tg_id AND p.k = 'p'
    LEFT JOIN kv bm ON bm.tg_id = u.tg_id AND bm.k = 'bm'
    WHERE u.created_at < ? AND NOT EXISTS (SELECT 1 FROM notices n WHERE n.tg_id = u.tg_id AND n.kind = 'bm')
    ORDER BY u.created_at LIMIT 200`);
  const mark = db.prepare('INSERT OR REPLACE INTO notices (tg_id, kind, t, ok) VALUES (?, ?, ?, ?)');

  const hasFull = v => {
    try {
      const a = JSON.parse(v);
      const l = Array.isArray(a) && a.length ? a[a.length - 1] : null;
      return !!l && BM_KEYS.every(k => +l[k] > 0);
    } catch (e) { return false; }
  };

  async function send(id) {
    const url = (appUrl || 'https://trener24app.ru/app/').replace(/\/?$/, '/') + '?open=bm';
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: id, text: TEXT, reply_markup: { inline_keyboard: [[{ text: '📏 Добавить замеры', web_app: { url } }]] } })
    });
    return r.json();
  }

  let busy = false;
  async function run(force) {
    if (busy || !token) return { sent: 0 };
    const h = new Date(Date.now() + 5 * 3600e3).getUTCHours(); // Оренбург, UTC+5
    if (!force && (h < 11 || h >= 20)) return { sent: 0 };
    busy = true;
    let sent = 0;
    try {
      const rows = cand.all(Date.now() - 24 * 3600e3).filter(r => !hasFull(r.bm)).slice(0, 25);
      for (const r of rows) {
        try {
          const o = await send(r.tg_id);
          if (o && o.ok) { mark.run(r.tg_id, 'bm', Date.now(), 1); sent++; }
          else if (o && (o.error_code === 403 || o.error_code === 400)) mark.run(r.tg_id, 'bm', Date.now(), 0); // бот заблокирован или чата нет
        } catch (e) { /* Telegram не ответил — попробуем в следующий раз */ }
        await new Promise(res => setTimeout(res, 1200));
      }
    } finally { busy = false; }
    if (sent) console.log('замеры: отправлено напоминаний', sent);
    return { sent };
  }

  return { run, hasFull, TEXT };
}

module.exports = { create };
