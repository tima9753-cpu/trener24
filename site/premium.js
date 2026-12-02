// Тренер 24 — анимации и продающие виджеты сайта
(() => {
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fine = matchMedia('(pointer: fine)').matches;
  const mob = matchMedia('(max-width: 900px)');

  // полоса прогресса чтения, шапка, липкая полоса покупки, кнопка чата на телефоне
  const top = $('#top'), bar = $('#progress'), stick = $('#stick'), hero = $('.hero'), fin = $('.final'), fab = $('#fab'), pop = $('#pop');
  const onScroll = () => {
    const h = document.documentElement.scrollHeight - innerHeight;
    bar.style.width = (h > 0 ? scrollY / h * 100 : 0) + '%';
    top.classList.toggle('sc', scrollY > 10);
    const on = hero.getBoundingClientRect().bottom < 0 && fin.getBoundingClientRect().top > innerHeight;
    stick.classList.toggle('on', on);
    fab.classList.toggle('hide', mob.matches && !on && !pop.classList.contains('on'));
  };
  addEventListener('scroll', onScroll, { passive: true }); onScroll();

  // бегущая строка выгод
  const T = ['🎁 <b>3 дня Premium</b> бесплатно', '📸 <b>Калории по фото</b> за пару секунд', '🤖 <b>ИИ-тренер</b> 24/7', '🏋️ <b>883 упражнения</b> с техникой', '🍽 <b>Рацион</b> на неделю', '📏 <b>13 замеров</b> и пропорции', '🛡 <b>Возврат</b> 14 дней', '🇷🇺 <b>Данные</b> в России'];
  $('#tick').innerHTML = [...T, ...T].map(x => `<span>${x}</span>`).join('');

  // лента настоящих упражнений из каталога
  const EX = [['Barbell_Squat', 'Приседания со штангой'], ['Dumbbell_Bench_Press', 'Жим гантелей лёжа'], ['Romanian_Deadlift', 'Румынская тяга'], ['Pullups', 'Подтягивания'], ['Barbell_Glute_Bridge', 'Ягодичный мост'], ['Dumbbell_Lunges', 'Выпады с гантелями'], ['Seated_Cable_Rows', 'Тяга блока к поясу'], ['Side_Lateral_Raise', 'Махи в стороны'], ['Hammer_Curls', 'Молотки'], ['Pushups', 'Отжимания'], ['Leg_Press', 'Жим ногами'], ['Wide-Grip_Lat_Pulldown', 'Тяга верхнего блока'], ['Arnold_Dumbbell_Press', 'Жим Арнольда'], ['Plank', 'Планка']];
  const card = ([id, n]) => `<div class="ex"><div class="pic"><img src="/ex/${id}/0.jpg" alt="" loading="lazy"><img src="/ex/${id}/1.jpg" alt="" loading="lazy"></div><b>${n}</b></div>`;
  $('#exTrack').innerHTML = EX.map(card).join('') + EX.map(card).join('');

  // появление блоков, счётчики
  const count = el => { const n = +el.dataset.n; if (!n || reduce) return; const t0 = performance.now(); const st = t => { const p = Math.min(1, (t - t0) / 1400); el.textContent = Math.round(n * (1 - Math.pow(1 - p, 3))); if (p < 1) requestAnimationFrame(st); }; requestAnimationFrame(st); };
  const io = new IntersectionObserver(es => es.forEach(e => { if (!e.isIntersecting) return; e.target.classList.add('in'); e.target.querySelectorAll('[data-n]').forEach(count); io.unobserve(e.target); }), { threshold: .14 });
  $$('.rv').forEach(el => io.observe(el));

  if (fine && !reduce) {
    // свечение рамки за курсором
    $$('.glow').forEach(el => el.addEventListener('pointermove', e => { const r = el.getBoundingClientRect(); el.style.setProperty('--mx', (e.clientX - r.left) + 'px'); el.style.setProperty('--my', (e.clientY - r.top) + 'px'); }));
    // 3D-наклон телефонов
    const ph = $('#phones');
    if (ph) {
      ph.addEventListener('pointermove', e => { const r = ph.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - .5, y = (e.clientY - r.top) / r.height - .5; ph.querySelectorAll('.phone').forEach((p, i) => { const k = i ? 1.4 : 1; p.style.transform = `rotateY(${x * 14 * k}deg) rotateX(${-y * 10 * k}deg)${i ? ' rotate(4deg)' : ''}`; }); });
      ph.addEventListener('pointerleave', () => ph.querySelectorAll('.phone').forEach((p, i) => p.style.transform = i ? 'rotate(4deg)' : ''));
    }
    $$('.shot .phone').forEach(p => { p.parentElement.addEventListener('pointermove', e => { const r = p.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - .5, y = (e.clientY - r.top) / r.height - .5; p.style.transform = `rotateY(${x * 12}deg) rotateX(${-y * 8}deg)`; }); p.parentElement.addEventListener('pointerleave', () => p.style.transform = ''); p.parentElement.style.perspective = '1200px'; });
    // «магнитные» главные кнопки
    $$('.btn.mag').forEach(b => { b.addEventListener('pointermove', e => { const r = b.getBoundingClientRect(); b.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * .18}px, ${(e.clientY - r.top - r.height / 2) * .25}px)`; }); b.addEventListener('pointerleave', () => b.style.transform = ''); });
  }

  // чат-демо: настоящие ответы ИИ-тренера (сокращены)
  const D = [
    ['u', 'Сколько белка мне нужно в день? Вешу 70 кг, худею'],
    ['b', 'При похудении — 1,8–2,2 г на кг веса, то есть 126–154 г в день. Чем ближе к верхней границе, тем лучше сохранятся мышцы на дефиците.'],
    ['u', 'После приседаний болит колено спереди. Продолжать?'],
    ['b', 'Лучше пока убрать приседания и снизить нагрузку на колени — сегодня заменим их ягодичным мостом. Если боль не проходит, покажись врачу.'],
    ['u', 'Объясни, как работает кредитка с льготным периодом'],
    ['b', 'Если вернёшь всю сумму за льготный период (обычно 30–60 дней), проценты не начисляются. Не успел — банк начислит их на остаток. Кстати, хочешь, составлю план питания на сегодня?']
  ];
  const box = $('#msgs');
  const wait = ms => new Promise(r => setTimeout(r, reduce ? 0 : ms));
  const play = async () => {
    for (;;) {
      box.innerHTML = '';
      for (const [w, t] of D) {
        if (w === 'b') { const ty = document.createElement('div'); ty.className = 'typing'; ty.innerHTML = '<i></i><i></i><i></i>'; box.appendChild(ty); await wait(1300); ty.remove(); }
        const m = document.createElement('div'); m.className = 'msg ' + w; m.textContent = t; box.appendChild(m);
        requestAnimationFrame(() => requestAnimationFrame(() => m.classList.add('on')));
        while (box.children.length > 4) box.firstElementChild.remove();
        await wait(w === 'u' ? 900 : 2800);
      }
      await wait(2500);
      if (reduce) break;
    }
  };
  new IntersectionObserver((es, o) => es.forEach(e => { if (e.isIntersecting) { play(); o.disconnect(); } }), { threshold: .3 }).observe($('#chat'));

  // всплывающее окно: по кнопке, через 20 секунд или при уходе со страницы — один раз за визит
  let shown = false;
  const open = () => {
    pop.classList.add('on'); fab.querySelector('.bdg').hidden = true; onScroll();
    if (shown) return; shown = true; try { sessionStorage.setItem('t24pop', '1'); } catch (e) {}
    setTimeout(() => { $('#popMsg').innerHTML = '<div class="msg">Привет! 👋 Я Тренер 24. Помогу подобрать тариф и составлю план под твою цель. С чего начнём?</div>'; $('#popQs').hidden = false; $('#popGo').hidden = false; }, reduce ? 0 : 1100);
  };
  const close = () => { pop.classList.remove('on'); onScroll(); };
  fab.onclick = () => pop.classList.contains('on') ? close() : open();
  $('#popX').onclick = close;
  let seen = false; try { seen = sessionStorage.getItem('t24pop') === '1'; } catch (e) {}
  if (!seen) {
    setTimeout(() => { if (!shown) open(); }, 20000);
    document.addEventListener('mouseout', e => { if (!shown && !e.relatedTarget && e.clientY < 10) open(); });
  }
})();
