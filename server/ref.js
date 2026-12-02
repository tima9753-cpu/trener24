// Приглашение друзей: 15% от каждой оплаты друга навсегда — на бонусный счёт пригласившего.
// Бонусами (1 бонус = 1 ₽) можно оплатить Premium целиком или частично. Вывести деньгами нельзя.
//
// Приглашённым считается тот, кто впервые пришёл по ссылке t.me/<бот>?start=ref<ID> (или startapp=ref<ID>)
// и раньше бота не открывал (первое появление — не раньше 10 минут назад).
const RATE = 0.15;

function create(db, { tg, appUrl }) {
  db.exec(`
CREATE TABLE IF NOT EXISTS refs (tg_id INTEGER PRIMARY KEY, inviter INTEGER NOT NULL, t INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS refs_inviter ON refs(inviter);
CREATE TABLE IF NOT EXISTS ref_earn (pay_id TEXT PRIMARY KEY, inviter INTEGER NOT NULL, friend INTEGER NOT NULL, rub INTEGER NOT NULL, t INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ref_earn_inviter ON ref_earn(inviter);
`);
  try { db.exec('ALTER TABLE payments ADD COLUMN bonus INTEGER NOT NULL DEFAULT 0'); } catch (e) { /* уже есть */ }

  const userAt = db.prepare('SELECT created_at t FROM users WHERE tg_id=?');
  const seenAt = db.prepare('SELECT t FROM first_seen WHERE tg_id=?');
  const putRef = db.prepare('INSERT OR IGNORE INTO refs (tg_id, inviter, t) VALUES (?, ?, ?)');
  const refOf = db.prepare('SELECT inviter FROM refs WHERE tg_id=?');
  const putEarn = db.prepare('INSERT OR IGNORE INTO ref_earn (pay_id, inviter, friend, rub, t) VALUES (?, ?, ?, ?, ?)');
  const earned = db.prepare('SELECT COALESCE(SUM(rub),0) s, COUNT(DISTINCT friend) f FROM ref_earn WHERE inviter=?');
  const invited = db.prepare('SELECT COUNT(*) n FROM refs WHERE inviter=?');
  // бонусы заняты, пока платёж ждёт оплаты (до 7 дней), и списаны, когда он прошёл
  const used = db.prepare(`SELECT COALESCE(SUM(bonus),0) s FROM payments WHERE tg_id=? AND bonus>0
    AND (status='succeeded' OR (status IN ('pending','paid_free') AND created_at > ?))`);

  const known = id => userAt.get(id) || seenAt.get(id);

  // запомнить, кто пригласил; true — если записали
  function add(friend, inviter) {
    friend = +friend; inviter = +inviter;
    if (!friend || !inviter || friend === inviter || !known(inviter)) return false;
    const u = userAt.get(friend), s = seenAt.get(friend), first = Math.min(u ? u.t : Infinity, s ? s.t : Infinity);
    if (first !== Infinity && Date.now() - first > 10 * 60e3) return false; // уже пользовался раньше
    return putRef.run(friend, inviter, Date.now()).changes > 0;
  }

  const balance = id => Math.max(0, earned.get(id).s - used.get(id, Date.now() - 7 * 864e5).s);
  const stats = id => { const e = earned.get(id); return { invited: invited.get(id).n, paidFriends: e.f, earned: e.s, balance: balance(id) }; };

  // друг оплатил деньгами: начисляем 15% пригласившему
  function onPaid(pay) {
    const r = pay && pay.tg_id && refOf.get(pay.tg_id);
    const rub = Math.floor((pay.amount || 0) * RATE);
    if (!r || rub < 1) return 0;
    if (!putEarn.run(pay.id, r.inviter, pay.tg_id, rub, Date.now()).changes) return 0;
    tg && tg('sendMessage', {
      chat_id: r.inviter,
      text: `🎁 Друг оформил Premium — тебе +${rub} ₽ на бонусный счёт.\nБаланс: ${balance(r.inviter)} ₽. Бонусами можно оплатить свой Premium.`,
      reply_markup: { inline_keyboard: [[{ text: '🔥 Открыть Тренер 24', web_app: { url: appUrl || 'https://trener24app.ru/app/' } }]] }
    });
    return rub;
  }

  return { RATE, add, balance, stats, onPaid };
}

module.exports = { create };
