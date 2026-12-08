// Тренер 24 — ИИ: распознавание еды по фото/тексту и чат с тренером.
// Переменные окружения: CLOUDRU_KEY, BOT_TOKEN; OpenAI (OPENAI_API_KEY) — только при FOREIGN_AI=1
const crypto = require('crypto');
const fs = require('fs'), path = require('path');

// Справочники приложения — те же, что видит человек в мини-приложении: 93 упражнения (EXL) и 360 продуктов и блюд рациона (PRODUCTS).
// Бот шлёт фото без них, поэтому подставляем на сервере: ИИ выбирает упражнение из списка приложения, а калории еды берутся из проверенной базы.
let APPREF = null;
function appRef() {
  if (APPREF) return APPREF;
  APPREF = { ex: [], tech: new Map(), products: [], prod: new Map() };
  try {
    const s = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const ei = s.indexOf('const EXL=['), ee = s.indexOf('\n];', ei);
    if (ei >= 0) for (const m of s.slice(ei, ee).matchAll(/^\['([^']+)','[^']*','[^']*','[^']*','[^']*','[^']*','([^']*)'\]/gm)) { APPREF.ex.push(m[1]); APPREF.tech.set(m[1], m[2]); }
    const pi = s.indexOf('const PRODUCTS='), pe = s.indexOf(']];', pi);
    if (pi >= 0) for (const p of JSON.parse(s.slice(pi + 15, pe + 2))) { APPREF.products.push(p[0]); APPREF.prod.set(p[0], p); }
  } catch (e) { console.error('appRef', e.message); }
  return APPREF;
}
// калории и БЖУ найденных в базе продуктов — из базы, граммы — от ИИ (как fromDB в приложении)
function fromAppDB(r) {
  const P = appRef().prod, its = (r && r.items) || [];
  let hit = 0;
  its.forEach(x => { const p = x.db && P.get(x.db); if (p) { x.k100 = p[1]; x.p100 = p[2]; x.f100 = p[3]; x.c100 = p[4]; x.src = 'db'; hit++; } });
  if (hit) { const t = k => Math.round(its.reduce((a, x) => a + x[k + '100'] * x.g / 100, 0)); r.k = t('k'); r.p = t('p'); r.f = t('f'); r.c = t('c'); }
  return r;
}

function checkInitData(initData, token) {
  if (!initData || !token) return null;
  const p = new URLSearchParams(initData);
  const hash = p.get('hash');
  if (!hash) return null;
  p.delete('hash');
  const dcs = [...p.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => k + '=' + v).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const calc = crypto.createHmac('sha256', secret).update(dcs).digest('hex');
  if (calc !== hash) return null;
  if (Date.now() / 1000 - Number(p.get('auth_date') || 0) > 7 * 86400) return null;
  try { return JSON.parse(p.get('user') || '{}'); } catch (e) { return {}; }
}

// С 03.12.2026 ИИ только российский — Cloud.ru (CLOUDRU_KEY), данные не уходят за границу (решение владельца):
// с картинкой (фото еды, тренажёра, этикетки) — Kimi K2.6 (дёшево, ~0,5 ₽), а когда она медленная (днём бывает 25–30 с) — Qwen3.5-397B (4–7 с, ~1,7 ₽);
// остальное (чат, еда текстом, программы, рационы, бот) — GigaChat-4 (<2 с), запасная — DeepSeek V4.1 Flash.
// У всех выключен режим «размышлений» (у GigaChat — reasoning:false): он съедает выходные токены, а у GigaChat ещё и обрезает ответ до пустого.
// OpenAI выключен; вернуть можно только явно: FOREIGN_AI=1 (и только после уведомления РКН о трансграничной передаче).
const RU = !!process.env.CLOUDRU_KEY;
const FOREIGN_AI = process.env.FOREIGN_AI === '1';
const RU_VISION = process.env.CLOUDRU_VISION_MODEL || 'moonshotai/Kimi-K2.6';
const RU_VISION_FAST = process.env.CLOUDRU_VISION_FAST || 'Qwen/Qwen3.5-397B-A17B';
const RU_TEXT = process.env.CLOUDRU_TEXT_MODEL || 'GigaChat/GigaChat-4-37B-A3';
const RU_TEXT_SPARE = process.env.CLOUDRU_TEXT_SPARE || 'deepseek-ai/DeepSeek-V4.1-Flash-1017';
const hasImage = messages => messages.some(m => Array.isArray(m.content) && m.content.some(p => p && p.type === 'image_url'));
// Kimi на фото: если ответ шёл дольше 15 с или не пришёл — 15 минут шлём фото в Qwen, потом пробуем Kimi снова
let kimiSlowUntil = 0;
const AI_LOG = global.T24_AI_LOG || (global.T24_AI_LOG = []); // последние 200 запросов: модель, время, успех — для админки
async function cloudru(messages, json, maxTokens, temp) {
  const img = hasImage(messages);
  // тренажёр (длинный ответ, 1500 токенов): Kimi пишет его 20+ с и не успевает (тест 08.12.2026: 7 из 7 — Qwen за ~10 с) — сразу Qwen
  const longImg = img && (maxTokens || 0) >= 1500;
  const chain = img ? (longImg || Date.now() < kimiSlowUntil ? [[RU_VISION_FAST, 25000], [RU_VISION, 25000]] : [[RU_VISION, 20000], [RU_VISION_FAST, 25000]])
    : [[RU_TEXT, 15000 + (maxTokens || 600) * 10], [RU_TEXT_SPARE, 20000 + (maxTokens || 600) * 10]];
  let err;
  for (const [model, ms] of chain) {
    const t0 = Date.now();
    try {
      const out = await cloudruOne(model, ms, messages, json, maxTokens, temp);
      if (model === RU_VISION && !longImg && Date.now() - t0 > 15000) kimiSlowUntil = Date.now() + 15 * 60e3;
      AI_LOG.push({ at: t0, model, ms: Date.now() - t0, ok: 1, img }); if (AI_LOG.length > 200) AI_LOG.shift();
      return out;
    } catch (e) {
      err = e;
      AI_LOG.push({ at: t0, model, ms: Date.now() - t0, ok: 0, img, err: String(e && e.message || e).slice(0, 120) }); if (AI_LOG.length > 200) AI_LOG.shift();
      console.error('Cloud.ru', model, 'не ответила:', String(e && e.message || e).slice(0, 160));
      if (e && e.badImage) throw e; // плохая картинка от пользователя: Kimi не «медленная», Qwen не поможет
      if (model === RU_VISION && !longImg) kimiSlowUntil = Date.now() + 15 * 60e3;
    }
  }
  throw err;
}
async function cloudruOne(model, ms, messages, json, maxTokens, temp) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms);
  const req = () => fetch('https://foundation-models.api.cloud.ru/v1/chat/completions', {
    method: 'POST', signal: ac.signal,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.CLOUDRU_KEY },
    body: JSON.stringify({ model, messages, temperature: temp == null ? 0.3 : temp, max_tokens: maxTokens || 600,
      chat_template_kwargs: /gigachat/i.test(model) ? { reasoning: false, reasoning_mode: 'off', think: false } : { enable_thinking: false, thinking: false },
      ...(json ? { response_format: { type: 'json_object' } } : {}) })
  });
  try {
    let r;
    try { r = await req(); } catch (e) { if (ac.signal.aborted) throw e; await new Promise(s => setTimeout(s, 700)); r = await req(); } // обрыв соединения (ECONNRESET) — один повтор
    const j = await r.json();
    if (!r.ok) {
      const e = new Error((j.error && j.error.message) || 'Cloud.ru error ' + r.status); e.status = r.status;
      e.badImage = r.status === 400 && /image/i.test(e.message); // битый/не картинка — другая модель не поможет
      throw e;
    }
    let out = String(((j.choices || [])[0] || {}).message && j.choices[0].message.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    if (json) { const a = out.indexOf('{'), b = out.lastIndexOf('}'); if (a < 0 || b < a) throw new Error('Cloud.ru: не JSON'); out = out.slice(a, b + 1); JSON.parse(out); } // битый JSON — тоже ошибка: пробуем следующую модель
    if (!out) throw new Error('Cloud.ru: пустой ответ');
    return out;
  } finally { clearTimeout(t); }
}
async function openai(messages, json, maxTokens, temp, model) {
  if (RU) return cloudru(messages, json, maxTokens, temp);
  if (!FOREIGN_AI) throw new Error('ИИ временно недоступен'); // зарубежный ИИ выключен (на Vercel и без ключа Cloud.ru)
  const r = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
    body: JSON.stringify({
      model: model || process.env.OPENAI_MODEL || 'gpt-4o-mini',
      messages,
      temperature: temp == null ? 0.3 : temp,
      max_tokens: maxTokens || 600,
      ...(json ? { response_format: { type: 'json_object' } } : {})
    })
  });
  const j = await r.json();
  if (!r.ok) throw new Error((j.error && j.error.message) || 'OpenAI error ' + r.status);
  return j.choices[0].message.content;
}

// Фото еды и тренажёров разбирает более сильная модель: mini часто путает блюда.
const VISION = process.env.VISION_MODEL || 'gpt-4o';
const CHAT_MODELS = new Set(['gpt-4o', 'gpt-4o-mini', 'gpt-4.1-mini']); // какие модели сервер может попросить для чата
const num = v => Math.round(+v || 0);
// Короткое описание пользователя для промптов (без лишних токенов)
const who = P => `Пол ${P.sex === 'f' ? 'женский' : 'мужской'}, ${num(P.age)} лет, рост ${num(P.h)} см, вес ${P.w} кг, желаемый ${P.goalW} кг, ` +
  `цель: ${P.goal === 'cut' ? 'похудеть' : P.goal === 'bulk' ? 'набрать массу' : 'держать форму'}, уровень ${P.levelText || '—'}, ` +
  `тренировок в неделю ${P.days || '—'}, где и с чем: ${P.equipText || '—'}${P.gentle ? ', режим нагрузки: щадящий' : ''}` +
  `${P.noeat ? '; не ест: ' + String(P.noeat).slice(0, 150) : ''}. ` +
  // сведения о здоровье за границу не передаются (152-ФЗ): приложение само убирает опасные упражнения
  'Сведения о здоровье пользователя тебе не передаются: если вопрос касается болезней, травм или беременности — отвечай осторожно и советуй учесть свои ограничения и посоветоваться с врачом. ';

// Лимиты на человека, чтобы один пользователь не съел бюджет на ИИ. Хранятся в памяти функции —
// это защита от спама; точный суточный учёт появится вместе с базой данных.
const LIM = { photo: [30, 86400], machine: [20, 86400], text: [60, 86400], chat: [60, 3600], program: [8, 86400], meal: [8, 86400], barcode: [40, 86400] };
const HITS = new Map();
function limited(uid, type) {
  const l = LIM[type]; if (!l) return false;
  const k = uid + ':' + type, now = Date.now(), a = (HITS.get(k) || []).filter(t => now - t < l[1] * 1000);
  if (a.length >= l[0]) { HITS.set(k, a); return true; }
  a.push(now); HITS.set(k, a);
  if (HITS.size > 5000) for (const [kk, v] of HITS) if (!v.length || now - v[v.length - 1] > 86400e3) HITS.delete(kk);
  return false;
}

// Статичные правила идут первым сообщением — так OpenAI кэширует их и запросы дешевле.
const CHAT_RULES = 'Ты — ИИ-тренер приложения «Тренер 24»: профессиональный персональный тренер и нутрициолог с многолетним опытом — тренировки, техника, питание, рецепты, восстановление, сон, мотивация и режим. ' +
  'Общайся естественно, как живой собеседник в обычном чате с ИИ: понимай контекст переписки, отвечай на уточнения, не повторяй одно и то же, не начинай каждый ответ с приветствия и не заканчивай шаблонными фразами. ' +
  'На вопросы о тренировках, питании и здоровье отвечай как профессиональный тренер: по существу, с объяснением «почему», с конкретными цифрами (подходы, повторы, отдых, граммы, калории) и опорой на данные человека. ' +
  'На ЛЮБОЙ другой вопрос (учёба, работа, техника, отношения, бытовые вопросы, общие знания и т. п.) отвечай полноценно и по существу — так же хорошо, как обычный ИИ-ассистент, без отказов и без «я только тренер». ' +
  'Только после такого ответа, отдельной последней строкой, коротко и ненавязчиво (одно предложение) верни разговор к питанию или тренировкам — свяжи с его целью или сегодняшними данными, например предложи разобрать рацион дня или следующую тренировку. ' +
  'Если вопрос по теме фитнеса, питания или здоровья — такую строку НЕ добавляй, просто закончи ответ по делу. ' +
  'Как тренер опирайся на современные научные данные: недельный объём 10–20 рабочих подходов на мышцу, большинство подходов с запасом 1–3 повтора до отказа, прогрессия нагрузки, ' +
  'белок 1,6–2,2 г на кг веса (на дефиците ближе к верхней границе), дефицит 15–25% от нормы, сон 7–9 часов; объясняй коротко, почему так. Не отвечай на запросы, которые могут причинить вред (опасные вещества, самоповреждение, незаконное): мягко откажись и предложи помощь. ' +
  'Ты видишь данные человека из приложения: программу, сегодняшнюю тренировку, историю тренировок с весами, самочувствие, вес, замеры, съеденное сегодня и воду. ' +
  'Отвечай опираясь на эти цифры: называй конкретные упражнения, веса, граммы и калории из его данных, а не общие советы. Если данных не хватает — скажи, что именно записать в приложении. ' +
  'Если самочувствие плохое или человек болеет — советуй облегчить или пропустить тренировку. Не выдумывай данные, которых нет. ' +
  'Пиши по-русски, на «ты», дружелюбно и конкретно, без воды и без markdown (никаких **, # и таблиц). ' +
  'Рецепты: название, ингредиенты с граммами на 1 порцию, 3–5 коротких шагов, в конце КБЖУ на порцию. Подбирай под остаток калорий и белка на сегодня и цель, ' +
  'учитывай ограничения здоровья и продукты, которые человек не ест. При диабете — без сахара, с медленными углеводами. Продукты — из обычного супермаркета. ' +
  'Следи за режимом: если в данных видно перебор калорий, мало белка или пропуски тренировок, мягко отметь это и дай один конкретный шаг. Хвали за соблюдение режима. ' +
  'Не ставь диагнозов и не назначай лекарства; при боли в груди, головокружении, острой боли или травме советуй прекратить тренировку и обратиться к врачу. ' +
  'При ограничениях здоровья — только щадящие рекомендации и совет согласовать нагрузку с врачом. Никогда не советуй тренироваться через боль, голодать ' +
  'или есть меньше 1200 ккал в день женщинам и 1500 ккал мужчинам. ' +
  'Длина — по сложности вопроса: на простой вопрос 1–3 предложения, на сложный — развёрнуто, со списком шагов через «•» или «1.», рецепт — до 15 строк. Без markdown: никаких **, # и таблиц.';

const MEAL_RULES = 'Ты — нутрициолог приложения «Тренер 24». Составь рацион на 7 дней (понедельник–воскресенье). В каждом дне ровно 4 приёма: Завтрак, Обед, Ужин, Перекус. ' +
  'Простые блюда из продуктов обычного российского супермаркета, разные по дням, без экзотики. Калорийность каждого дня — в пределах ±5% от нормы, белок — не ниже нормы. ' +
  'Учитывай цель, ограничения здоровья и пожелания. При диабете — без сахара, медленные углеводы. При беременности — без сырой рыбы, мяса и яиц. ' +
  'Ответь строго JSON: {"name":"короткое название","why":"1–2 предложения, на чём построен рацион","days":[{"meals":[{"m":"Завтрак","n":"блюдо","g":300,"k":450,"p":25,"f":15,"c":50,"r":"рецепт одним предложением до 90 символов"}]}],"shop":["продукт — количество на неделю"]}. ' +
  'В days ровно 7 элементов. g, k, p, f, c — целые числа: граммы порции, калории, белки, жиры, углеводы. shop — до 20 позиций.';

const MACH_RULES = 'Ты — опытный тренер тренажёрного зала. На фото тренажёр, блок или спортивный снаряд. Определи его и объясни новичку, как на нём заниматься правильно и безопасно. Обращайся на «ты». ' +
  'Дай 1–2 основных упражнения для этого тренажёра. Настройку объясняй конкретно: высота сиденья, положение валиков и спинки, ось вращения, хват, стартовый вес. ' +
  'Подходы и повторы подбери под цель, уровень и ограничения здоровья человека. Если упражнение опасно при его ограничениях — скажи об этом в safety. ' +
  'Если на фото нет тренажёра или снаряда, ответь {"error":"На фото не видно тренажёра — сфотографируй его целиком"}. ' +
  'Сначала внимательно рассмотри конструкцию: где сиденье, валики, рукояти, трос и блоки, стек плит или диски, куда направлено движение. Не путай похожие тренажёры ' +
  '(разгибание и сгибание ног, жим ногами и гакк-машина, верхний и нижний блок, бабочка и обратная бабочка). ' +
  'Приметы тренажёров: ' +
  'ЖИМ НОГАМИ — человек сидит или полулежит, спинка наклонена, ноги толкают большую платформу вверх-вперёд по направляющим под углом 45° или горизонтально; плечи свободны. ' +
  'ГАКК-МАШИНА — человек стоит спиной к наклонной спинке, на плечах мягкие упоры, вся каретка с человеком едет по наклонным рельсам; платформа под ногами неподвижна. ' +
  'РАЗГИБАНИЕ НОГ — сидя, валик лежит на голенях спереди у щиколоток, ноги поднимаются вперёд-вверх. СГИБАНИЕ НОГ — лёжа на животе или сидя, валик сзади над пятками, пятки тянутся к ягодицам. ' +
  'ВЕРХНИЙ БЛОК — сидя, бёдра под валиками, длинная рукоять сверху, тянут вниз к груди. НИЖНИЙ БЛОК — сидя, упор ногами в платформу, трос идёт горизонтально у пола, тянут к животу. ' +
  'БАБОЧКА (пек-дек) — сидя, рукояти или подлокотники по бокам сводят перед грудью; ОБРАТНАЯ БАБОЧКА — сидя лицом к спинке, руки разводят назад. ' +
  'КРОССОВЕР — две высокие стойки с блоками по бокам, тросы с рукоятями, человек стоит между ними. ' +
  'СМИТ — гриф закреплён в вертикальных направляющих рамы, на грифе крючки. СИЛОВАЯ РАМА/СТОЙКА — гриф лежит на крюках, свободный. ' +
  'ГИПЕРЭКСТЕНЗИЯ — наклонная или горизонтальная скамья с упором для бёдер и валиком для пяток, корпус свисает вперёд. ' +
  'СКАМЬЯ ДЛЯ ПРЕССА/РИМСКИЙ СТУЛ — наклонная скамья с валиками для ног. БРУСЬЯ/ТУРНИК — параллельные перекладины / высокая перекладина. ' +
  'ТРЕНАЖЁР ДЛЯ ИКР — упоры на плечах или колени под валиком, носки на краю платформы. ПРЕСС-МАШИНА — сидя, грудь или руки упираются в валики, корпус скручивается вперёд. ' +
  'ЖИМ ОТ ГРУДИ/ПЛЕЧ В ТРЕНАЖЁРЕ — сидя, рукояти на уровне груди/плеч выжимают вперёд/вверх. ТЯГА РЫЧАЖНАЯ — сидя грудью на упоре, рукояти тянут на себя. ' +
  'ГРАВИТРОН — человек стоит коленями на подушке, которая помогает подтягиваться и отжиматься на брусьях. ' +
  'ПРИВОДЯЩИЕ/ОТВОДЯЩИЕ (бёдра) — сидя, подушки с внутренней или внешней стороны колен, ноги сводят или разводят. ' +
  'Если видно, что это кардиотренажёр (беговая дорожка, велотренажёр, эллипс, гребной) — так и назови и дай 1 вариант кардио-тренировки. ' +
  'В поле match выбери из списка приложения упражнение, которое выполняется именно на этом тренажёре, и скопируй название символ в символ; если в списке такого нет — пустая строка. ' +
  'Ответь строго JSON: {"machine":"название тренажёра по-русски","ex":[{"n":"название упражнения","match":"точное название из списка приложения или пустая строка","mu":"мышцы через запятую",' +
  '"setup":["2–4 пункта настройки"],"steps":["3–5 коротких шагов"],"mistakes":["2–3 частые ошибки"],"sets":"подходы × повторы и как подобрать вес",' +
  '"video":"поисковый запрос для YouTube на русском, например: техника разгибание ног в тренажёре"}],"safety":"предупреждение или пустая строка"}.';

const FOOD_PROMPT = 'Ты опытный нутрициолог и знаешь русскую, кавказскую, среднеазиатскую и европейскую кухню. Задача — точно определить еду и её калорийность. ' +
  'Порядок работы. 1) Сначала в поле see коротко опиши, что видишь: каждое блюдо, его текстуру, цвет, способ приготовления (варёное, жареное, запечённое), соусы и заправки, посуду и её размер. ' +
  'Отличай похожие блюда по текстуре: сырники (толстые румяные лепёшки из творога, часто со сметаной) — не оладьи и не пончики; пельмени — не вареники и не манты; плов — рис с морковью и мясом. ' +
  '2) Назови каждый отдельный продукт или блюдо (гарнир, мясо, соус, хлеб, напиток — отдельно). Составное блюдо (плов, борщ, салат Цезарь, шаурма) — одним продуктом, если оно есть в справочнике. ' +
  '3) Оцени вес каждого. Ориентиры: тарелка 24–26 см, полная порция гарнира 150–200 г, кусок мяса с ладонь 100–150 г, котлета 80–120 г, ломтик хлеба 25–35 г, ' +
  'суповая тарелка 300–350 мл, стакан 200–250 мл, столовая ложка 15–25 г. Штучное считай поштучно: пельмень 12–15 г, сырник 40–60 г, блин 40–50 г, яйцо 55 г, вареник 25–30 г. ' +
  'Если на фото большая общая посуда (казан, противень, кастрюля) — посчитай одну стандартную порцию и напиши об этом в ask. ' +
  '4) Калорийность и БЖУ на 100 г — для ГОТОВОГО продукта, не сухого (гречка варёная ≈110 ккал, а не 313; макароны варёные ≈ 140). ' +
  'Скрытые калории добавляй отдельным продуктом: жареное или блестит от масла — «Масло растительное» 5–15 г; салат с майонезом или заправкой — заправку отдельно; сметана, соус, сахар — отдельно, если видны. ' +
  'Если видна упаковка или этикетка — бери значения с неё. Если человек уточнил, что на фото, — доверяй его уточнению. Если в тексте указаны граммы, миллилитры или штуки — используй ровно их, не меняй. ' +
  'Даже если не уверен, дай лучшую догадку и в поле ask напиши короткий вопрос, что уточнить; ошибку возвращай, только если еды на фото точно нет. ' +
  'Ответь строго JSON: {"see":"что видно, 1–2 предложения","n":"короткое название всей еды по-русски","items":[{"n":"продукт","db":"точное название из справочника или пустая строка","g":150,"k100":110,"p100":4,"f100":1,"c100":21}],"conf":"high|mid|low","ask":"вопрос или пустая строка"}. ' +
  'g — граммы продукта в порции, k100/p100/f100/c100 — ккал, белки, жиры, углеводы на 100 г, с точностью до единиц. Только числа. ' +
  'Если на фото нет еды, ответь {"error":"На фото не видно еды — сфотографируй тарелку сверху"}.';
// справочник продуктов приложения: ИИ сопоставляет, а калории приложение берёт из своей базы
const DB_RULE = ' Справочник продуктов приложения (калории в нём проверенные). Для каждого продукта в поле db скопируй символ в символ название из справочника, ' +
  'если это тот же продукт и тот же способ приготовления (жареная курица — не «варёная»; сырой продукт — не «готовый»); если подходящего нет — пустая строка. Справочник: ';
const VISION_MODELS = new Set(['gpt-4o', 'gpt-4.1', 'gpt-4.1-mini']); // какие модели фото сервер может попросить (для сравнения качества)

// Сверка названия продукта со справочником приложения на нашей стороне (для Kimi справочник в запрос не кладём:
// он занимает ~3000 токенов — больше половины цены фото). Совпадение — только уверенное, иначе остаются цифры ИИ.
const normF = t => String(t || '').toLowerCase().replace(/ё/g, 'е').replace(/отварн/g, 'варен').replace(/\([^)]*\)/g, ' ').replace(/[^а-яa-z0-9% ]/g, ' ').replace(/\s+/g, ' ').trim();
const STOPF = new Set(['или', 'для', 'без', 'при', 'под', 'над', 'про']);
const wordsF = s => normF(s).split(' ').filter(w => w.length > 2 && !STOPF.has(w));
const sameW = (a, b) => { const n = Math.min(5, a.length, b.length); return n >= 3 && a.slice(0, n) === b.slice(0, n) && Math.abs(a.length - b.length) <= 4; };
const COOK = ['жарен', 'варен', 'отвар', 'запеч', 'тушен', 'гриль', 'сыр', 'копчен', 'солен', 'сух'];
function matchFood(name, names) {
  const a = normF(name); if (!a) return '';
  const ex = names.find(x => normF(x) === a); if (ex) return ex;
  const aw = wordsF(name), ac = COOK.filter(c => a.includes(c));
  let best = '', bs = 0;
  for (const x of names) {
    const xn = normF(x), xc = COOK.filter(c => xn.includes(c));
    if (ac.length && xc.length && !ac.some(c => xc.includes(c))) continue; // «жареная» ≠ «варёная»
    const xw = wordsF(x); if (!xw.length) continue;
    const hitX = xw.filter(w => aw.some(v => sameW(v, w))).length; // сколько слов справочника нашлось в ответе ИИ
    if (hitX < xw.length) continue; // всё название из справочника должно быть в ответе
    if (!xw.some(w => sameW(aw[0] || '', w))) continue; // и главное слово ответа ИИ — в названии справочника («Пельмени варёные» ≠ «Варенье»)
    const sc = hitX / Math.max(aw.length, xw.length) + (/\d/.test(x) && !/\d/.test(a) ? -0.01 : 0);
    if (sc > bs) { bs = sc; best = x; }
  }
  return bs >= 0.34 ? best : '';
}
function cleanFood(o, dbNames) {
  if (o.error) return { error: String(o.error).slice(0, 120) };
  const dbSet = dbNames ? new Set(dbNames) : null;
  if (RU && dbNames && Array.isArray(o.items)) o.items.forEach(x => { if (x && !dbSet.has(String(x.db || ''))) x.db = matchFood(x.n || x.name, dbNames); });
  const n = x => { const m = String(x == null ? '' : x).replace(',', '.').match(/\d+(\.\d+)?/); return m ? parseFloat(m[0]) : 0; };
  const v = (...ks) => { for (const k of ks) if (o[k] != null) return o[k]; return 0; };
  const items = (Array.isArray(o.items) ? o.items : []).slice(0, 10).map(x => ({
    n: String(x.n || x.name || 'Продукт').slice(0, 50), g: Math.round(n(x.g)) || 100,
    ...(dbSet && dbSet.has(String(x.db || '')) ? { db: String(x.db) } : {}),
    k100: Math.round(n(x.k100)), p100: Math.round(n(x.p100) * 10) / 10, f100: Math.round(n(x.f100) * 10) / 10, c100: Math.round(n(x.c100) * 10) / 10
  })).filter(x => x.g > 0 && (x.k100 > 0 || x.p100 + x.f100 + x.c100 > 0));
  items.forEach(x => { if (!x.k100) x.k100 = Math.round(x.p100 * 4 + x.f100 * 9 + x.c100 * 4); });
  const meta = { conf: ['high', 'mid', 'low'].includes(o.conf) ? o.conf : 'mid', ask: String(o.ask || '').slice(0, 140), ...(o.see ? { see: String(o.see).slice(0, 300) } : {}) };
  if (items.length) {
    const t = k => Math.round(items.reduce((a, x) => a + x[k + '100'] * x.g / 100, 0));
    return { n: String(o.n || items.map(x => x.n).join(', ')).slice(0, 80), g: items.reduce((a, x) => a + x.g, 0), k: t('k'), p: t('p'), f: t('f'), c: t('c'), items, ...meta };
  }
  return { n: String(o.n || o.name || 'Блюдо').slice(0, 80), g: Math.round(n(v('g', 'weight', 'grams'))) || 250, k: Math.round(n(v('k', 'kcal', 'calories'))),
    p: Math.round(n(v('p', 'protein'))), f: Math.round(n(v('f', 'fat'))), c: Math.round(n(v('c', 'carbs'))), ...meta };
}
// Сопоставляем ответ ИИ со списком упражнений приложения, даже если название записано чуть иначе.
const normEx = t => String(t || '').toLowerCase().replace(/ё/g, 'е').replace(/[^а-яa-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
function matchEx(name, allowed) {
  const a = normEx(name);
  if (!a) return '';
  const exact = allowed.find(x => normEx(x) === a);
  if (exact) return exact;
  const st = w => w.slice(0, Math.max(4, w.length - 2));
  const aw = a.split(' ').filter(w => w.length > 2).map(st);
  const OPP = [['верхн', 'нижн', 'горизонт', 'к поясу'], ['сид', 'леж', 'стоя'], ['сгиб', 'разгиб'], ['узк', 'широк'], ['ног', 'рук']];
  const clash = x => OPP.some(g => { const p = g.filter(w => a.includes(w)), q = g.filter(w => normEx(x).includes(w)); return p.length && q.length && !p.some(w => q.includes(w)); });
  let best = '', bs = 0;
  for (const x of allowed) {
    if (clash(x)) continue;
    const xw = normEx(x).split(' ').filter(w => w.length > 2).map(st);
    const common = aw.filter(w => xw.includes(w)).length, sc = common / Math.max(aw.length, xw.length);
    if (sc > bs) { bs = sc; best = x; }
  }
  return bs >= 0.66 ? best : '';
}

const LABEL_PROMPT = 'Ты читаешь фото упаковки продукта. Верни только JSON: {"code":"цифры штрихкода EAN/UPC под полосками, если видны, иначе пустая строка","n":"название продукта по-русски и бренд, если видны","k100":ккал на 100 г,"p100":белки на 100 г,"f100":жиры на 100 г,"c100":углеводы на 100 г}. Значения бери из таблицы «Пищевая ценность»; если они указаны на порцию — пересчитай на 100 г. Если таблицы не видно — k100: 0. Ничего не выдумывай.';
// Open Food Facts: открытая база штрихкодов, в т.ч. российских товаров.
async function offLookup(code) {
  try {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 7000);
    const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=product_name,product_name_ru,brands,nutriments`, { headers: { 'User-Agent': 'Trener24/1.0 (Telegram mini app)' }, signal: ac.signal });
    clearTimeout(t);
    if (!r.ok) return null;
    const j = await r.json();
    if (j.status !== 1 || !j.product) return null;
    const p = j.product, nu = p.nutriments || {}, num = x => Math.round((+x || 0) * 10) / 10;
    let k = Math.round(+nu['energy-kcal_100g'] || 0);
    if (!k && nu.energy_100g) k = Math.round(nu.energy_100g / 4.184);
    const n = [p.product_name_ru || p.product_name, p.brands && String(p.brands).split(',')[0]].filter(Boolean).join(' · ').slice(0, 60);
    return { n, k100: k, p100: num(nu.proteins_100g), f100: num(nu.fat_100g), c100: num(nu.carbohydrates_100g) };
  } catch (e) { return null; }
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const b = req.body || {};
  // Запросы бота с российского сервера: подписаны HMAC от токена бота, данных пользователей не содержат.
  const psig = req.headers['x-t24-proxy'];
  if (psig && b.type === 'raw') {
    const want = crypto.createHmac('sha256', process.env.BOT_TOKEN || '').update('t24-proxy').digest('hex');
    if (psig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(psig), Buffer.from(want))) return res.status(401).json({ error: 'bad sig' });
    if (limited('bot', 'chat')) return res.status(429).json({ error: 'limit' });
    try {
      const out = await openai([{ role: 'system', content: String(b.system || '').slice(0, 4000) }, { role: 'user', content: String(b.user || '').slice(0, 4000) }], !!b.json, Math.min(1500, +b.maxTokens || 500), 0.8, process.env.CHAT_MODEL || 'gpt-4.1-mini');
      return res.json({ out });
    } catch (e) { return res.status(502).json({ error: 'ИИ временно недоступен' }); }
  }
  // Российский сервер сам проверяет пользователя и лимиты, а сюда шлёт запрос без имени и ID, подписанный HMAC от токена бота.
  const viaSrv = !!psig && (() => { const w = crypto.createHmac('sha256', process.env.BOT_TOKEN || '').update('t24-proxy').digest('hex'); return psig.length === w.length && crypto.timingSafeEqual(Buffer.from(psig), Buffer.from(w)); })();
  if (psig && !viaSrv) return res.status(401).json({ error: 'bad sig' });
  const user = viaSrv ? { id: 'srv' } : checkInitData(b.initData, process.env.BOT_TOKEN);
  if (!user) return res.status(401).json({ error: 'Открой приложение через Telegram-бота' });
  if (b.type === 'sub') { // обязательная подписка на канал новостей; при ошибке не блокируем
    try {
      const ch = process.env.NEWS_ID || '-1005811785963';
      const r = await (await fetch(`https://api.telegram.org/bot${process.env.BOT_TOKEN}/getChatMember?chat_id=${ch}&user_id=${user.id}`)).json();
      if (!r.ok) return res.json({ sub: null });
      const st = r.result.status;
      return res.json({ sub: ['creator', 'administrator', 'member'].includes(st) || (st === 'restricted' && !!r.result.is_member) });
    } catch (e) { return res.json({ sub: null }); }
  }
  if (!viaSrv && limited(user.id || 'anon', b.type)) return res.status(429).json({ error: b.type === 'chat' ? 'Слишком много сообщений подряд — передохни пару минут' : 'Лимит на сегодня исчерпан — попробуй завтра' });
  try {
    if (b.type === 'extip') { // перевод упражнения из открытой базы: только с нашего сервера, результат кэшируется там
      if (!viaSrv) return res.status(403).json({ error: 'forbidden' });
      const en = String(b.name || '').slice(0, 120);
      const steps = (Array.isArray(b.steps) ? b.steps : []).slice(0, 12).map(x => String(x).slice(0, 600));
      if (!en) return res.status(400).json({ error: 'Нет названия' });
      const out = await openai([
        { role: 'system', content: 'Ты — опытный русскоязычный тренер и редактор фитнес-приложения «Тренер 24». Переведи упражнение с английского так, как его называют в российских залах, грамотным русским языком. ' +
          'Ответ — JSON: {"n": "название по-русски, до 60 символов, с большой буквы, без английских слов", "steps": ["3–6 коротких шагов техники на «ты», каждый — одно предложение до 160 символов"]}. ' +
          'Название: привычное в зале, существительное во множественном числе для повторяющихся движений, все слова согласованы по роду и числу. Примеры: Alternate Hammer Curl → Попеременные сгибания «молот»; ' +
          'Incline Dumbbell Press → Жим гантелей на наклонной скамье; Seated Cable Rows → Тяга нижнего блока сидя; Standing Calf Raises → Подъёмы на носки стоя; Lying Leg Curls → Сгибания ног лёжа в тренажёре; ' +
          'Hanging Leg Raise → Подъёмы ног в висе; Kettlebell Windmill → Мельница с гирей; Adductor (foam roll) → Прокатка приводящих мышц роллом; Romanian Deadlift → Румынская тяга; Arnold Dumbbell Press → Жим Арнольда; Kettlebell Swing → Махи гирей; Child\'s Pose → Поза ребёнка; 90/90 Hamstring → Растяжка задней поверхности бедра 90/90. ' +
          'Шаги — по сути исходной инструкции, без выдуманных деталей; переводи дюймы в сантиметры; убери «повтори нужное число раз», «это исходное положение» и подобные пустые фразы. ' +
          'Термины: штанга, гантели, гиря, блок, кроссовер, тренажёр, скамья, резинка, фитбол, медбол, турник, брусья, EZ-гриф.' },
        { role: 'user', content: 'Название: ' + en + '\nИнструкция:\n' + steps.map((s, i) => (i + 1) + '. ' + s).join('\n') }
      ], true, 900, 0.2, VISION); // точная модель: перевод делается один раз на упражнение и хранится на сервере
      const r = JSON.parse(out);
      let n = String(r.n || '').trim().replace(/"/g, '');
      if (/^«[^«»]*»$/.test(n)) n = n.slice(1, -1); // всё название в кавычках — снимаем, внутренние «молот» оставляем
      n = n.slice(0, 60);
      const st = (Array.isArray(r.steps) ? r.steps : []).map(x => String(x).trim().slice(0, 220)).filter(Boolean).slice(0, 7);
      if (!n || !st.length) return res.status(502).json({ error: 'Пустой перевод' });
      return res.json({ n, steps: st });
    }
    if (b.type === 'photo') {
      if (typeof b.image !== 'string' || !b.image.startsWith('data:image/') || b.image.length > 3e6)
        return res.status(400).json({ error: 'Нет фото' });
      const db = Array.isArray(b.db) ? b.db.slice(0, 600).map(x => String(x).slice(0, 60)) : (appRef().products.length ? appRef().products : null); // бот — база приложения
      const vm = viaSrv && VISION_MODELS.has(b.vmodel) ? b.vmodel : (process.env.PHOTO_MODEL || 'gpt-4.1'); // 03.12.2026: gpt-4.1 точнее gpt-4o на фото еды (сырники, порции) и дешевле
      const out = await openai([
        // OpenAI: справочник в системном сообщении (кэшируется). Kimi на Cloud.ru: без справочника — сверка на нашей стороне (matchFood), фото вдвое дешевле
        { role: 'system', content: FOOD_PROMPT + (db && !RU ? DB_RULE + db.join('; ') + '.' : '') },
        { role: 'user', content: [{ type: 'text', text: 'Что на фото и сколько это калорий?' + (b.hint ? ' Уточнение от человека: ' + String(b.hint).slice(0, 200) : '') }, { type: 'image_url', image_url: { url: b.image, detail: 'high' } }] }
      ], true, 1000, 0.1, vm);
      return res.json(fromAppDB(cleanFood(JSON.parse(out), db)));
    }
    if (b.type === 'text') {
      const t = String(b.text || '').slice(0, 300);
      if (!t) return res.status(400).json({ error: 'Пустое описание' });
      const out = await openai([{ role: 'system', content: FOOD_PROMPT }, { role: 'user', content: 'Я съел: ' + t }], true, 600, 0.2);
      const ref = appRef().products;
      return res.json(fromAppDB(cleanFood(JSON.parse(out), ref.length ? ref : null))); // калории — из базы приложения, если продукт в ней есть
    }
    if (b.type === 'barcode') { // штрихкод: цифры или фото упаковки → КБЖУ на 100 г
      let code = String(b.code || '').replace(/\D/g, '');
      const img = typeof b.image === 'string' && b.image.startsWith('data:image/') && b.image.length < 3e6 ? b.image : '';
      let label = null;
      if (img) {
        try {
          label = JSON.parse(await openai([{ role: 'system', content: LABEL_PROMPT }, { role: 'user', content: [{ type: 'text', text: 'Прочитай штрихкод и таблицу пищевой ценности.' }, { type: 'image_url', image_url: { url: img, detail: 'high' } }] }], true, 300, 0, VISION));
        } catch (e) { label = null; }
        if (!code && label && label.code) code = String(label.code).replace(/\D/g, '');
      }
      if (!code && !img) return res.status(400).json({ error: 'Нет штрихкода' });
      const off = /^\d{8,14}$/.test(code) ? await offLookup(code) : null;
      const num = x => Math.round((+String(x == null ? 0 : x).replace(',', '.') || 0) * 10) / 10;
      if (off && off.k100 > 0) return res.json({ found: true, src: 'off', code, ...off });
      if (label && num(label.k100) > 0) return res.json({ found: true, src: 'label', code, n: String(label.n || (off && off.n) || 'Продукт').slice(0, 60), k100: Math.round(num(label.k100)), p100: num(label.p100), f100: num(label.f100), c100: num(label.c100) });
      return res.json({ found: false, code, n: (off && off.n) || (label && label.n) || '' });
    }
    if (b.type === 'machine') {
      if (typeof b.image !== 'string' || !b.image.startsWith('data:image/') || b.image.length > 3e6)
        return res.status(400).json({ error: 'Нет фото' });
      let allowed = (Array.isArray(b.allowed) ? b.allowed : []).slice(0, 150).map(x => String(x).slice(0, 60));
      if (!allowed.length) allowed = appRef().ex.slice(); // бот — все упражнения приложения
      const out = await openai([
        { role: 'system', content: MACH_RULES + ' Список упражнений приложения: ' + allowed.join('; ') + '.' },
        { role: 'user', content: [{ type: 'text', text: 'Данные человека: ' + who(b.profile || {}) + 'Что это за тренажёр и как на нём заниматься?' }, { type: 'image_url', image_url: { url: b.image, detail: 'high' } }] }
      ], true, 1500, 0.2, VISION);
      const r = JSON.parse(out);
      if (Array.isArray(r.ex)) r.ex.forEach(x => { x.match = allowed.includes(x.match) ? x.match : matchEx(x.match, allowed) || matchEx(x.n, allowed); if (x.match && appRef().tech.get(x.match)) x.tech = appRef().tech.get(x.match); });
      return res.json(r);
    }
    if (b.type === 'program') {
      const P = b.profile || {};
      const allowed = (Array.isArray(b.allowed) ? b.allowed : []).slice(0, 150).map(x => String(x).slice(0, 60));
      if (!allowed.length) return res.status(400).json({ error: 'Нет доступных упражнений' });
      const sys = 'Ты — опытный тренер приложения «Тренер 24». Составь программу тренировок на неделю по запросу пользователя с учётом его данных. ' +
        'Используй ТОЛЬКО упражнения из этого списка, копируя названия точно: ' + allowed.join('; ') + '. ' +
        'Учитывай цель, уровень, число тренировок и инвентарь. Список упражнений уже отфильтрован приложением с учётом здоровья — бери только из него. Если указан щадящий режим — умеренная нагрузка, 2–3 подхода. ' +
        'Новичкам — 2–3 подхода и простые варианты. Между тренировками одних и тех же мышц — минимум 48 часов. В день 4–7 упражнений: сначала базовые, затем изолирующие, кардио — в конце. ' +
        'Ответь строго JSON: {"name":"короткое название","why":"2–3 предложения, почему программа именно такая","days":[{"dow":0,"t":"название дня","why":"почему этот день и в таком порядке","ex":[{"n":"название из списка","s":3,"r":"10–12","rest":60,"why":"зачем это упражнение, одно предложение"}]}]}. ' +
        'dow — день недели: 0 понедельник, 1 вторник, 2 среда, 3 четверг, 4 пятница, 5 суббота, 6 воскресенье. r — повторения или время строкой, rest — отдых в секундах.';
      const user = `Запрос: ${String(b.wish || '').slice(0, 500)}\nДанные: пол ${P.sex === 'f' ? 'женский' : 'мужской'}, возраст ${P.age}, рост ${P.h} см, вес ${P.w} кг, желаемый вес ${P.goalW} кг, ` +
        `цель ${P.goal === 'cut' ? 'похудеть' : P.goal === 'bulk' ? 'набрать массу' : 'держать форму'}, уровень ${P.levelText || 'новичок'}, тренировок в неделю ${P.days || 3}, ` +
        `где и с чем: ${P.equipText || 'свой вес'}${P.gentle ? ', режим нагрузки: щадящий' : ''}.`;
      const out = await openai([{ role: 'system', content: sys }, { role: 'user', content: user }], true, 2200);
      return res.json({ program: JSON.parse(out) });
    }
    if (b.type === 'meal') {
      const P = b.profile || {}, N = b.norm || {};
      // Неделя одним запросом не успевала за лимит времени и обрывалась — пишем двумя частями параллельно, с повтором.
      const DN = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];
      const user = `Норма: ${num(N.k)} ккал, белки ${num(N.p)} г, жиры ${num(N.f)} г, углеводы ${num(N.c)} г. ${who(P)}` +
        `Пожелания: ${String(b.wish || P.foodWish || 'нет').slice(0, 300)}.`;
      const part = async (from, cnt) => {
        const rules = MEAL_RULES.replace('на 7 дней (понедельник–воскресенье)', `на ${cnt} дн. (${DN.slice(from, from + cnt).join(', ')})`)
          .replace('В days ровно 7 элементов.', `В days ровно ${cnt} элемента(ов).`) + (from ? ' Блюда бери другие, чем в начале недели обычно: рыба, индейка, бобовые, запеканки.' : '');
        for (let t = 0; t < 2; t++) {
          try {
            const o = JSON.parse(await openai([{ role: 'system', content: rules }, { role: 'user', content: user }], true, 2200, 0.6));
            if (Array.isArray(o.days) && o.days.length) return o;
          } catch (e) { /* повторяем ещё раз */ }
        }
        return null;
      };
      const [a, c] = await Promise.all([part(0, 4), part(4, 3)]);
      if (!a && !c) return res.status(502).json({ error: 'ИИ не ответил' });
      const days = [...(a ? a.days.slice(0, 4) : []), ...(c ? c.days.slice(0, 3) : [])];
      while (days.length < 7) days.push(days[days.length % Math.max(1, days.length)]);
      const shop = [...new Set([...((a && a.shop) || []), ...((c && c.shop) || [])])].slice(0, 25);
      const m = a || c;
      return res.json({ meal: { name: m.name || 'Рацион от ИИ', why: m.why || '', days, shop } });
    }
    if (b.type === 'chat') {
      const P = b.profile || {}, N = b.norm || {}, E = b.eaten || {};
      const data = `${who(P)}Текущая программа: ${String(P.planName || '—').slice(0, 60)}. Рацион: ${String(P.mealName || '—').slice(0, 60)}. ` +
        `Местное время: ${String(P.localTime || '').slice(0, 30)} (${String(P.tz || '').slice(0, 40)}). ` +
        `Норма в день: ${num(N.k)} ккал, белки ${num(N.p)} г, жиры ${num(N.f)} г, углеводы ${num(N.c)} г. Сегодня съедено: ${num(E.k)} ккал, белки ${num(E.p)} г, жиры ${num(E.f)} г, углеводы ${num(E.c)} г. ` +
        String(P.regime || '').slice(0, 600) + ' ' + (P.strength ? 'Рабочие веса (первый → последний): ' + String(P.strength).slice(0, 500) + '. ' : '') +
        String(b.context || '').slice(0, 3000);
      // модель выбирает наш сервер (по тарифу человека); из приложения напрямую выбрать нельзя
      // по умолчанию gpt-4.1-mini: по сравнению 01.12.2026 качество как у gpt-4o, а цена в ~8 раз ниже
      const chatModel = viaSrv && CHAT_MODELS.has(b.model) ? b.model : (process.env.CHAT_MODEL || 'gpt-4.1-mini');
      const hist = (Array.isArray(b.messages) ? b.messages : []).slice(-12)
        .map(m => ({ role: m.a ? 'assistant' : 'user', content: String(m.t || '').slice(0, 1500) }));
      const out = await openai([{ role: 'system', content: CHAT_RULES }, { role: 'system', content: 'Данные пользователя: ' + data }, ...hist], false, 1200, 0.6, chatModel);
      return res.json({ reply: out });
    }
    return res.status(400).json({ error: 'Неизвестный запрос' });
  } catch (e) {
    if (e && e.badImage) return res.status(422).json({ error: 'Не получилось прочитать фото — сфотографируй ещё раз' });
    console.error(e);
    return res.status(502).json({ error: 'ИИ временно недоступен' });
  }
};
