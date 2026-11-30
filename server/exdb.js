// Каталог упражнений из открытой базы free-exercise-db (лицензия Unlicense), около 870 упражнений.
// Картинки и описания хранятся на нашем сервере (копия базы в FEDB_DIR), русский перевод — в SQLite.
// Перевод делает ИИ через посредника один раз на упражнение; фоновая очередь переводит всё постепенно,
// а в приложение попадают только уже переведённые упражнения — названия не меняются после появления.
const fs = require('fs');
const path = require('path');

const MU = {
  quadriceps: 'Квадрицепс', shoulders: 'Плечи', abdominals: 'Пресс', chest: 'Грудь', hamstrings: 'Бицепс бедра',
  triceps: 'Трицепс', biceps: 'Бицепс', lats: 'Широчайшие', 'middle back': 'Середина спины', calves: 'Икры',
  'lower back': 'Поясница', forearms: 'Предплечья', glutes: 'Ягодицы', traps: 'Трапеции', adductors: 'Приводящие бедра',
  neck: 'Шея', abductors: 'Отводящие бедра'
};
const EQ = {
  'body only': 'body', dumbbell: 'db', barbell: 'bb', 'e-z curl bar': 'bb', kettlebells: 'kb', bands: 'band',
  cable: 'gym', machine: 'gym', 'medicine ball': 'gym', 'exercise ball': 'gym', 'foam roll': 'gym', other: 'gym'
};
const LV = { beginner: 'beg', intermediate: 'mid', expert: 'adv' };

// паттерн движения — как в программе приложения (squat, hinge, hpush …)
function patternOf(x) {
  const n = x.name.toLowerCase(), m = x.primaryMuscles[0] || '', iso = x.mechanic === 'isolation';
  if (x.category === 'stretching') return 'stretch';
  if (x.category === 'cardio' || x.category === 'plyometrics') return 'cardio';
  switch (m) {
    case 'quadriceps': return iso ? 'quad' : /lunge|split squat|step[- ]?up|pistol|bulgarian/.test(n) ? 'lunge' : 'squat';
    case 'hamstrings': return iso || /curl/.test(n) ? 'ham' : 'hinge';
    case 'glutes': case 'abductors': return 'glute';
    case 'adductors': return 'adduct';
    case 'lower back': return 'hinge';
    case 'calves': return 'calf';
    case 'abdominals': case 'neck': return 'core';
    case 'chest': return iso || /fly|flye|crossover|pec deck/.test(n) ? 'fly' : 'hpush';
    case 'shoulders': return /rear|reverse fl|face pull/.test(n) ? 'rear' : 'vpush';
    case 'lats': return /row/.test(n) ? 'hpull' : 'vpull';
    case 'middle back': case 'traps': return 'hpull';
    case 'biceps': case 'forearms': return 'biceps';
    case 'triceps': return 'triceps';
    default: return 'core';
  }
}

// теги для фильтра по здоровью (как в приложении); намеренно с запасом — лучше убрать лишнее, чем показать опасное
function tagsOf(x, pt) {
  const n = x.name.toLowerCase(), t = new Set();
  const big = ['powerlifting', 'olympic weightlifting', 'strongman'].includes(x.category);
  if (big || (x.equipment === 'barbell' && x.mechanic === 'compound')) t.add('heavy');
  if (/deadlift|good morning|bent[- ]over|stiff[- ]leg|romanian|squat|clean|snatch|jerk|hyperextension|back extension|atlas|tire|log lift|yoke/.test(n)) t.add('spine');
  if (/squat|lunge|jump|pistol|leg extension|step[- ]?up|box|split|hop|bound|sissy/.test(n)) t.add('knee');
  if (x.category === 'plyometrics' || /jump|hop|bound|burpee|sprint|skip|run|jog/.test(n)) t.add('impact');
  if (/overhead|military|shoulder press|push press|snatch|jerk|arnold|handstand|behind the neck/.test(n) || (pt === 'vpush' && x.mechanic === 'compound')) t.add('overhead');
  if (/pull-?up|chin-?up|hanging|muscle[- ]up|toes to bar/.test(n)) t.add('hang');
  if (/\bdips?\b/.test(n)) t.add('dip');
  if (/lying|bench press|floor press|crunch|sit-?up|bridge|pullover|skull|supine|on back|glute ham/.test(n)) t.add('supine');
  if (/prone|superman|reverse hyper|push-?up|plank|lying leg curl|face down/.test(n)) t.add('prone');
  if (/crunch|sit-?up|v-up|jackknife|toes to bar|leg raise|russian twist|knee raise|ab roller|rollout/.test(n)) t.add('crunch');
  if (x.force === 'static' && x.category !== 'stretching' || /plank|isometric|wall sit|hold\b/.test(n)) t.add('iso');
  if (x.mechanic === 'isolation') t.add('isol');
  return [...t];
}

function create(db, { AI_PROXY, PROXY_SIG, dir }) {
  db.exec(`CREATE TABLE IF NOT EXISTS ex_ru (
    id TEXT PRIMARY KEY, n TEXT NOT NULL, steps TEXT NOT NULL, t INTEGER NOT NULL
  )`);
  const FEDB = dir || process.env.FEDB_DIR || '/var/lib/trener24/fedb';
  const jsonFile = path.join(FEDB, 'dist', 'exercises.json');
  let RAW = [], BYID = new Map(), CACHE = null;
  function loadRaw() {
    try {
      RAW = JSON.parse(fs.readFileSync(jsonFile, 'utf8')).filter(x => x && x.id && Array.isArray(x.images) && x.images.length >= 2);
      BYID = new Map(RAW.map(x => [x.id, x]));
    } catch (e) { RAW = []; BYID = new Map(); }
    CACHE = null;
  }
  loadRaw();

  const getRu = db.prepare('SELECT id, n, steps FROM ex_ru');
  const getOne = db.prepare('SELECT n, steps FROM ex_ru WHERE id=?');
  const putRu = db.prepare('INSERT OR IGNORE INTO ex_ru (id, n, steps, t) VALUES (?, ?, ?, ?)');

  // компактный список для приложения: [id, название, инвентарь, паттерн, мышцы, теги, уровень]
  function catalog() {
    if (CACHE) return CACHE;
    const ru = new Map(getRu.all().map(r => [r.id, r]));
    const used = new Set();
    const list = [];
    for (const x of RAW) {
      const r = ru.get(x.id);
      if (!r) continue;
      let n = r.n;
      if (used.has(n.toLowerCase())) n = n + ' (' + x.name.slice(0, 24) + ')'; // редкие одинаковые переводы
      used.add(n.toLowerCase());
      const pt = patternOf(x);
      const mu = [...x.primaryMuscles, ...x.secondaryMuscles].map(m => MU[m]).filter(Boolean);
      list.push([x.id, n, EQ[x.equipment] || (x.equipment ? 'gym' : 'body'), pt, [...new Set(mu)].slice(0, 4).join(', '), tagsOf(x, pt).join(' '), LV[x.level] || 'mid']);
    }
    const body = JSON.stringify({ v: 1, total: RAW.length, ex: list });
    CACHE = { body, etag: '"' + require('crypto').createHash('sha1').update(body).digest('hex').slice(0, 16) + '"' };
    return CACHE;
  }

  async function translate(x) {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 45000);
    try {
      const r = await fetch(AI_PROXY, {
        method: 'POST', signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', 'x-t24-proxy': PROXY_SIG },
        body: JSON.stringify({ type: 'extip', name: x.name, steps: x.instructions || [] })
      });
      if (!r.ok) return null;
      const o = await r.json();
      if (!o || !o.n || !Array.isArray(o.steps) || !o.steps.length) return null;
      putRu.run(x.id, String(o.n).slice(0, 60), JSON.stringify(o.steps.slice(0, 7)), Date.now());
      CACHE = null;
      return o;
    } catch (e) { return null; } finally { clearTimeout(timer); }
  }

  // фоновая очередь: переводит по одному упражнению, при ошибках делает паузу
  let running = false;
  async function worker() {
    if (running || !PROXY_SIG) return;
    running = true;
    let fails = 0;
    try {
      for (;;) {
        if (!RAW.length) loadRaw();
        const done = new Set(getRu.all().map(r => r.id));
        const next = RAW.find(x => !done.has(x.id));
        if (!next) break;
        const ok = await translate(next);
        if (ok) { fails = 0; await new Promise(r => setTimeout(r, 1500)); }
        else { fails++; await new Promise(r => setTimeout(r, Math.min(600e3, 5000 * 2 ** Math.min(fails, 7)))); }
      }
    } finally { running = false; }
  }

  function mount(app) {
    // картинки: из локальной копии базы, если её нет — с GitHub
    app.get('/ex/*', (req, res) => {
      const p = String(req.params[0] || '').replace(/[^A-Za-z0-9_\-./]/g, '').replace(/\.\.+/g, '');
      res.set('Cache-Control', 'public, max-age=2592000, immutable');
      const f = path.join(FEDB, 'exercises', p);
      if (f.startsWith(path.join(FEDB, 'exercises') + path.sep) && fs.existsSync(f)) return res.sendFile(f);
      res.redirect(302, 'https://raw.githubusercontent.com/yuhonas/free-exercise-db/main/exercises/' + p);
    });
    app.get('/api/exdb', (req, res) => {
      const c = catalog();
      res.set('Cache-Control', 'public, max-age=600');
      res.set('ETag', c.etag);
      if (req.headers['if-none-match'] === c.etag) return res.status(304).end();
      res.type('application/json').send(c.body);
    });
    app.get('/api/exstep', (req, res) => {
      const id = String(req.query.id || '');
      const r = getOne.get(id);
      if (!r) return res.status(404).json({ error: 'not found' });
      res.set('Cache-Control', 'public, max-age=86400');
      res.json({ id, n: r.n, steps: JSON.parse(r.steps) });
    });
  }

  return { mount, worker, catalog, loadRaw, patternOf, tagsOf, stats: () => ({ total: RAW.length, ru: getRu.all().length }) };
}

module.exports = { create, patternOf, tagsOf };
