// База клиентов для владельца: открывается внутри мини-приложения, доступ — только Telegram ID из ADMIN_IDS (.env).
// Данные не покидают сервер; выгрузка CSV уходит владельцу в личный чат с ботом.
const GOAL = { cut: 'похудеть', keep: 'держать форму', bulk: 'набрать массу' };
const PLACE = { gym: 'зал', home: 'дома' };
const LEVEL = { beg: 'новичок', mid: 'средний', adv: 'опытный' };

function create(db, { token, checkInitData, admins }) {
  const ADM = new Set(String(admins || '').split(/[,\s]+/).filter(Boolean).map(String));
  const users = db.prepare(`SELECT u.tg_id, u.first_name, u.username, u.lang, u.ref, u.consent_at, u.created_at, u.last_seen,
      (SELECT v FROM kv WHERE tg_id = u.tg_id AND k = 'p') AS p,
      (SELECT t FROM kv WHERE tg_id = u.tg_id AND k = 'bm') AS bm_t,
      (SELECT plan || '|' || IFNULL(paid_until, 0) FROM subs WHERE tg_id = u.tg_id) AS sub
    FROM users u ORDER BY u.last_seen DESC`);
  const kvOf = db.prepare('SELECT k, v FROM kv WHERE tg_id = ?');
  const one = db.prepare('SELECT * FROM users WHERE tg_id = ?');
  const uses = db.prepare('SELECT type, SUM(n) n FROM usage WHERE tg_id = ? GROUP BY type');

  const J = s => { try { return JSON.parse(s); } catch (e) { return null; } };
  const row = r => {
    const p = J(r.p) || {};
    return {
      id: r.tg_id, name: r.first_name || '', user: r.username || '', ref: r.ref || '', lang: r.lang || '',
      created: r.created_at, last: r.last_seen, consent: !!r.consent_at, profile: !!r.p, bm: !!r.bm_t, sub: r.sub ? r.sub.split('|')[0] : '',
      sex: p.sex || '', age: +p.age || 0, w: +p.w || 0, goalW: +p.goalW || 0, goal: GOAL[p.goal] || '', place: PLACE[p.place] || '', level: LEVEL[p.level] || ''
    };
  };

  const starts = (() => { try { return db.prepare('SELECT src, COUNT(*) n FROM bot_starts GROUP BY src ORDER BY n DESC LIMIT 10'); } catch (e) { return null; } })();
  function list(q) {
    const all = users.all().map(row);
    const now = Date.now(), day = 864e5;
    const startToday = (() => { const d = new Date(now + 5 * 3600e3); d.setUTCHours(0, 0, 0, 0); return d.getTime() - 5 * 3600e3; })(); // сутки по UTC+5
    const stats = {
      total: all.length,
      today: all.filter(u => u.created >= startToday).length,
      week: all.filter(u => u.created >= now - 7 * day).length,
      active1: all.filter(u => u.last >= now - day).length,
      active7: all.filter(u => u.last >= now - 7 * day).length,
      profile: all.filter(u => u.profile).length,
      bm: all.filter(u => u.bm).length,
      paid: all.filter(u => u.sub).length,
      sources: starts ? starts.all().map(r => [r.src, r.n]) : [],
      refs: Object.entries(all.reduce((a, u) => { if (u.ref) a[u.ref] = (a[u.ref] || 0) + 1; return a; }, {})).sort((a, b) => b[1] - a[1]).slice(0, 10)
    };
    const s = String(q || '').trim().toLowerCase().replace(/^@/, '');
    const users_ = s ? all.filter(u => String(u.id).includes(s) || u.name.toLowerCase().includes(s) || u.user.toLowerCase().includes(s) || u.ref.includes(s)) : all;
    return { stats, users: users_.slice(0, 300), found: users_.length };
  }

  function detail(id) {
    const u = one.get(id);
    if (!u) return null;
    const kv = Object.fromEntries(kvOf.all(id).map(r => [r.k, J(r.v)]));
    const p = kv.p || {}, log = kv.log || {}, ws = kv.ws || {}, wh = Array.isArray(kv.wh) ? kv.wh : [], bm = Array.isArray(kv.bm) ? kv.bm : [];
    const foodDays = Object.values(log).filter(d => d && d.m && Object.values(d.m).some(a => Array.isArray(a) && a.length)).length;
    const workouts = Object.values(ws).filter(s => s && s.lock).length;
    const lastFood = Object.keys(log).filter(k => log[k] && log[k].m && Object.values(log[k].m).some(a => Array.isArray(a) && a.length)).sort().pop() || '';
    const lastW = Object.keys(ws).filter(k => ws[k] && ws[k].lock).sort().pop() || '';
    return {
      ...row({ ...u, p: kv.p ? JSON.stringify(kv.p) : null, bm_t: bm.length ? 1 : null, sub: null }),
      h: +p.h || 0, days: +p.days || 0, flags: Array.isArray(p.flags) ? p.flags : [], equip: Array.isArray(p.equip) ? p.equip : [],
      weight: wh.length ? { first: wh[0], last: wh[wh.length - 1] } : null,
      bmLast: bm.length ? bm.reduce((a, x) => ({ ...a, ...x }), {}) : null,
      foodDays, lastFood, workouts, lastW,
      ai: Object.fromEntries(uses.all(id).map(r => [r.type, r.n]))
    };
  }

  function csv() {
    const all = users.all().map(row);
    const esc = v => { const s = String(v == null ? '' : v); return /[";\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const dt = t => t ? new Date(t + 5 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') : '';
    const head = ['Telegram ID', 'Имя', 'Username', 'Пришёл', 'Был в приложении', 'Анкета', 'Согласие', 'Пол', 'Возраст', 'Вес', 'Цель вес', 'Цель', 'Где', 'Уровень', 'Замеры', 'Подписка', 'Реф. код'];
    const lines = all.map(u => [u.id, u.name, u.user ? '@' + u.user : '', dt(u.created), dt(u.last), u.profile ? 'да' : 'нет', u.consent ? 'да' : 'нет',
      u.sex === 'm' ? 'м' : u.sex === 'f' ? 'ж' : '', u.age || '', u.w || '', u.goalW || '', u.goal, u.place, u.level, u.bm ? 'да' : 'нет', u.sub, u.ref].map(esc).join(';'));
    return '﻿' + [head.join(';'), ...lines].join('\r\n'); // BOM и «;» — чтобы Excel открыл кириллицу без настроек
  }

  async function sendCsv(chatId) {
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    fd.append('caption', 'База клиентов «Тренер 24» на ' + new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10) + '. Это персональные данные — не пересылай их.');
    fd.append('document', new Blob([csv()], { type: 'text/csv' }), 'trener24-clients.csv');
    const r = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: 'POST', body: fd });
    return r.json();
  }

  function mount(app) {
    app.post('/api/admin', async (req, res) => {
      const u = checkInitData((req.body || {}).initData);
      if (!u) return res.status(401).json({ error: 'Открой приложение через Telegram-бота' });
      const isAdm = ADM.has(String(u.id));
      const op = String((req.body || {}).op || '');
      if (op === 'me') return res.json({ admin: isAdm, total: isAdm ? users.all().length : undefined });
      if (!isAdm) return res.status(403).json({ error: 'Нет доступа' });
      res.set('Cache-Control', 'no-store');
      if (op === 'list') return res.json(list(req.body.q));
      if (op === 'user') { const d = detail(+req.body.id); return d ? res.json(d) : res.status(404).json({ error: 'Не найден' }); }
      if (op === 'csv') {
        try { const o = await sendCsv(u.id); return o && o.ok ? res.json({ ok: true }) : res.status(502).json({ error: (o && o.description) || 'Telegram не ответил' }); }
        catch (e) { return res.status(502).json({ error: 'Telegram не ответил, попробуй ещё раз' }); }
      }
      return res.status(400).json({ error: 'Неизвестная операция' });
    });
  }

  return { mount, list, detail, csv };
}

module.exports = { create };
