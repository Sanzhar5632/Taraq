// Экраны клиента: список мастеров, профиль и запись, мои записи.
import { api } from '../api.js';
import { t, tList } from '../i18n.js';
import {
  h, field, busy, toast, modal, promptDialog, Redirect, errText, showError, fmtPrice, fmtDate, relDay,
  addDays, weekdayOf, clock, avatar, stars, contactButtons, statusBadge, openViewer,
} from '../ui.js';
import { state, go, role } from '../app.js';
import { icon } from '../icons.js';
import { favButton, loadFavorites } from '../favorites.js';
import { shareButton } from '../share.js';

// ================= Список мастеров =================
export async function mastersPage(params, query) {
  const cities = await api.get('/api/cities');
  const qInput = h('input', { type: 'search', class: 'search', placeholder: t('masters.search'), value: query.q || '' });
  const citySel = h('select', null,
    h('option', { value: '' }, t('masters.all_cities')),
    cities.map((c) => h('option', { value: c, selected: c === query.city }, c)),
  );
  const genderSel = h('select', null,
    ['', 'men', 'women'].map((g) => h('option', { value: g, selected: g === (query.gender || '') }, t('gender.filter_' + (g || 'all')))),
  );
  const listBox = h('div', null, h('div', { class: 'loading' }));
  let onlyFav = query.fav === '1';
  // ?salon=<id> — открыли ссылку или QR-код салона: только мастера этого салона.
  let salonFilter = query.salon || '';
  const salonHead = h('div');
  const favPill = h('button', { type: 'button', class: 'pill' + (onlyFav ? ' on' : '') }, icon('heart'), t('fav.only'));
  favPill.addEventListener('click', () => {
    onlyFav = !onlyFav;
    favPill.classList.toggle('on', onlyFav);
    load();
  });
  // «Свободно сегодня»: только мастера, у которых сегодня ещё есть время, ближайшие — первыми.
  let onlyToday = query.today === '1';
  const todayPill = h('button', { type: 'button', class: 'pill' + (onlyToday ? ' on' : '') }, icon('bolt'), t('masters.today_only'));
  const setToday = (on) => {
    onlyToday = on;
    todayPill.classList.toggle('on', onlyToday);
    load();
  };
  todayPill.addEventListener('click', () => setToday(!onlyToday));

  let loadSeq = 0;
  async function load() {
    const my = ++loadSeq;
    const p = new URLSearchParams();
    if (qInput.value.trim()) p.set('q', qInput.value.trim());
    if (citySel.value) p.set('city', citySel.value);
    if (genderSel.value) p.set('gender', genderSel.value);
    if (onlyFav) p.set('fav', '1');
    if (onlyToday) p.set('today', '1');
    if (salonFilter) p.set('salon', salonFilter);
    const qs = p.toString();
    history.replaceState(null, '', '#/masters' + (qs ? '?' + qs : ''));
    try {
      const api_qs = new URLSearchParams(p);
      api_qs.delete('fav');
      if (onlyFav) api_qs.set('ids', (await loadFavorites()).join(','));
      const aq = api_qs.toString();
      const d = await api.get('/api/masters' + (aq ? '?' + aq : ''));
      if (my !== loadSeq) return;
      const empty = onlyFav
        ? h('div', { class: 'empty' }, icon('heart'), ' ', t('fav.empty'))
        : onlyToday
          ? h('div', { class: 'empty' },
              h('p', null, icon('clock'), ' ', t('masters.today_empty')),
              h('button', { class: 'btn small', type: 'button', onclick: () => setToday(false) }, t('masters.today_other_days')))
          : h('div', { class: 'empty' }, icon('search'), ' ', t('masters.empty'));
      salonHead.replaceChildren(
        salonFilter && d.salon
          ? h('div', { class: 'card salon-head' },
              h('div', null, h('small', { class: 'muted' }, t('masters.salon_only')), h('h2', { style: { margin: 0 } }, icon('home', 'gold'), ' ', d.salon.name)),
              h('button', { class: 'btn small', type: 'button', onclick: () => { salonFilter = ''; load(); } }, t('masters.show_all')),
            )
          : '',
      );
      const salons = d.salons || [];
      const items = [
        ...d.masters.map((m) => masterCard(m, d.today)),
        salons.length > 0 && d.masters.length > 0 && h('div', { class: 'section-title' }, h('h2', null, icon('home', 'gold'), ' ', t('salon_card.section'))),
        ...salons.map((s) => salonCard(s)),
      ].filter(Boolean);
      listBox.replaceChildren(...(items.length ? items : [empty]));
    } catch (e) {
      if (my === loadSeq) listBox.replaceChildren(h('div', { class: 'empty' }, errText(e)));
    }
  }
  let timer;
  qInput.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(load, 300);
  });
  citySel.addEventListener('change', load);
  genderSel.addEventListener('change', load);
  load();

  return h('div', null,
    h('h1', null, t('masters.title')),
    h('div', { class: 'filters' }, qInput, citySel, genderSel),
    h('div', { class: 'row', style: { marginBottom: '14px', gap: '8px', flexWrap: 'wrap' } }, todayPill, favPill),
    salonHead,
    listBox,
  );
}

/** Салон, у которого пока нет мастеров с онлайн-записью: адрес и запись по телефону. */
function salonCard(s) {
  return h('div', { class: 'card salon-card' },
    h('div', { class: 'mc-main' },
      avatar(s.photo, s.name, 64),
      h('div', { class: 'mc-body' },
        h('div', { class: 'mc-top' }, h('b', null, s.name), h('span', { class: 'badge info' }, icon('phone'), ' ', t('salon_card.by_phone'))),
        h('div', { class: 'muted small' }, icon('pin'), ' ' + [s.city, s.address].filter(Boolean).join(', '),
          s.map_url && h('span', null, ' · ', h('a', { href: s.map_url, target: '_blank', rel: 'noopener' }, t('master.on_map')))),
        s.description && h('div', { class: 'small mc-services' }, s.description.length > 140 ? s.description.slice(0, 140) + '…' : s.description),
        h('div', { class: 'small muted' }, t('salon_card.hint')),
      ),
    ),
    contactButtons(s.phone, s.whatsapp, t('wa.salon_text')),
  );
}

function freeBadge(nf, today) {
  if (!nf) return h('span', { class: 'badge' }, t('masters.no_free'));
  return h('span', { class: 'badge ok' }, t('masters.free_at', { day: relDay(nf.date, today), time: nf.time }));
}

function masterCard(m, today) {
  return h('a', { class: 'card master-card', href: '#/master/' + m.id },
    favButton(m.id),
    h('div', { class: 'mc-main' },
    avatar(m.photo, m.name, 64),
    h('div', { class: 'mc-body' },
      h('div', { class: 'mc-top' },
        h('b', null, m.name),
        m.reviews
          ? h('span', { class: 'rating' }, icon('star'), ' ' + m.rating, h('small', null, ' (' + m.reviews + ')'))
          : h('span', { class: 'muted small' }, t('master.new')),
      ),
      m.featured && h('div', null, h('span', { class: 'feat-badge' }, icon('crown'), ' ', t('feat.badge'))),
      m.salon_name && h('div', { class: 'muted small' }, icon('home'), ' ' + m.salon_name),
      h('div', { class: 'muted small' }, icon('pin'), ' ' + [m.city, m.address].filter(Boolean).join(', ')),
      h('div', { class: 'small mc-services' }, m.services.join(' · ')),
      h('div', null, freeBadge(m.next_free, today)),
    ),
    ),
    h('div', { class: 'mc-bottom' },
      h('span', { class: 'price' }, t('common.from_price', { price: fmtPrice(m.min_price) })),
      h('span', { class: 'mc-go' }, t('booking.book'), ' ›'),
    ),
  );
}

// ================= Профиль мастера и запись =================
export async function masterPage(params, query = {}) {
  const id = Number(params.id);
  const d = await api.get('/api/masters/' + id);
  const m = d.master;
  const today = d.today;

  // Перенос своей записи: ?move=<id записи>.
  let move = null;
  let moveBlocked = false;
  if (query.move && role() === 'client') {
    const my = await api.get('/api/my/bookings').catch(() => null);
    move = my?.bookings.find((b) => b.id === Number(query.move) && b.master_id === id) || null;
    if (!move?.can_move) {
      moveBlocked = true;
      move = null;
    }
  }

  // «Записаться снова»: сразу выбрана та же услуга.
  const wanted = Number(query.service);
  // Можно выбрать несколько услуг: время и цена складываются в одну запись.
  const first = (d.services.find((s) => s.id === wanted) || d.services[0])?.id;
  // ?services=1,2 — из листа ожидания: те же услуги
  const wantedList = String(query.services || '').split(',').map(Number).filter((x) => d.services.some((s) => s.id === x));
  let selServices = wantedList.length ? wantedList : first ? [first] : [];
  const chosen = () => d.services.filter((s) => selServices.includes(s.id));
  let selDate = null;
  let selTime = null;

  // --- услуги ---
  const servicesBox = h('div');
  const drawServices = () => {
    const list = chosen();
    servicesBox.replaceChildren(
      d.services.length > 1 ? h('p', { class: 'small muted', style: { margin: '-4px 0 10px' } }, t('booking.services_help')) : '',
      ...d.services.map((s) =>
        h('label', { class: 'service-item multi' + (selServices.includes(s.id) ? ' on' : '') },
          h('input', {
            type: 'checkbox', checked: selServices.includes(s.id),
            onchange: (e) => {
              selServices = e.target.checked ? [...selServices, s.id] : selServices.filter((x) => x !== s.id);
              drawServices();
              loadSlots();
            },
          }),
          h('span', { class: 'grow' }, h('b', null, s.name), h('span', { class: 'muted small' }, t('common.minutes', { n: s.duration }))),
          h('span', { class: 'price' }, fmtPrice(s.price)),
        ),
      ),
      list.length > 1 ? h('div', { class: 'services-total' },
        t('kassa.total_line'), ': ', h('b', null, fmtPrice(list.reduce((a, s) => a + s.price, 0))),
        ' · ', t('common.minutes', { n: list.reduce((a, s) => a + s.duration, 0) })) : '',
    );
  };
  if (move) {
    // При переносе услуга та же — показываем её без выбора.
    servicesBox.replaceChildren(
      h('div', { class: 'service-item on' },
        h('span', { class: 'grow' }, h('b', null, move.service_name), h('span', { class: 'muted small' }, move.start + '–' + move.end)),
        h('span', { class: 'price' }, fmtPrice(move.price)),
      ),
    );
  } else drawServices();

  // --- дни ---
  const schedByWd = Object.fromEntries(d.schedule.map((s) => [s.weekday, s]));
  const days = [];
  for (let i = 0; i < 14; i++) {
    const date = addDays(today, i);
    // после полуночи работает «хвост» вчерашней ночной смены
    const prev = schedByWd[weekdayOf(addDays(date, -1))];
    const night = !!prev && prev.end > '24:00' && !d.days_off.includes(addDays(date, -1));
    days.push({ date, working: (!!schedByWd[weekdayOf(date)] && !d.days_off.includes(date)) || night });
  }
  selDate = days.find((x) => x.working)?.date ?? null;
  // Пока человек сам не выбрал день — показываем ближайший день, где есть свободное время.
  let autoDay = true;
  // ?date=YYYY-MM-DD — сразу открыть этот день (например, из листа ожидания)
  if (query.date && days.some((x) => x.date === query.date && x.working)) {
    selDate = query.date;
    autoDay = false;
  }
  // Мои ожидания (лист ожидания) — чтобы показать «Вы уже ждёте этот день»
  let myWaits = role() === 'client' && !move ? (await api.get('/api/my/waitlist').catch(() => ({ items: [] }))).items : [];
  const chips = h('div', { class: 'day-chips' });
  const drawChips = () => {
    chips.replaceChildren(
      ...days.map((x) => {
        const dt = new Date(x.date + 'T00:00:00Z');
        const top = x.date === today ? t('date.today') : x.date === addDays(today, 1) ? t('date.tomorrow') : tList('date.wd_short')[weekdayOf(x.date)];
        return h('button', {
          class: 'day-chip' + (x.date === selDate ? ' on' : ''),
          disabled: !x.working,
          title: x.working ? '' : t('booking.day_off'),
          onclick: () => {
            autoDay = false;
            selDate = x.date;
            drawChips();
            loadSlots();
          },
        }, h('small', null, top), h('b', null, dt.getUTCDate()), h('small', null, tList('date.months')[dt.getUTCMonth()]));
      }),
    );
  };
  drawChips();

  // --- время ---
  const slotsBox = h('div');
  // Место работы — над временем, чтобы панель «Записаться» снизу его не закрывала
  const locLine = h('div', { class: 'small muted loc-line' });
  const summary = h('div', { class: 'summary-line' });
  const note = h('textarea', { rows: 2, maxlength: 300, placeholder: t('booking.note_ph') });
  // Комментарий спрятан за ссылкой, чтобы панель «Записаться» была маленькой и не закрывала время.
  const noteBox = h('div', { class: 'field', style: { marginBottom: '10px' }, hidden: true }, note);
  const noteLink = h('button', { class: 'link-btn small', type: 'button', onclick: () => { noteBox.hidden = false; noteLink.hidden = true; note.focus(); } }, t('booking.add_note'));
  const bookBtn = h('button', { class: 'btn primary block', disabled: true }, t('booking.book'));

  if (move) bookBtn.textContent = t('move.confirm');
  // Панель записи: прилипает к низу экрана только когда время уже выбрано.
  const bar = h('div', { class: 'card book-bar' }, summary, !move && noteLink, !move && noteBox, bookBtn);
  const updateSummary = () => {
    if (move) {
      summary.textContent = selDate && selTime
        ? t('move.summary', { from: whenText(move.date, today) + ' ' + move.start, to: whenText(selDate, today) + ' ' + selTime })
        : t('booking.choose_time');
      bookBtn.disabled = !(selDate && selTime);
      return;
    }
    const list = chosen();
    const ready = list.length && selDate && selTime;
    bar.classList.toggle('ready', !!ready);
    if (ready) {
      summary.textContent = `${list.map((s) => s.name).join(' + ')} · ${relDay(selDate, today)} · ${selTime} · ${fmtPrice(list.reduce((a, s) => a + s.price, 0))}`;
      bookBtn.disabled = false;
    } else {
      summary.textContent = t(list.length ? 'booking.choose_time' : 'booking.choose_service');
      bookBtn.disabled = true;
    }
  };

  let slotSeq = 0;
  async function loadSlots() {
    selTime = null;
    updateSummary();
    locLine.textContent = '';
    if (!move && !selServices.length) {
      slotsBox.replaceChildren(h('p', { class: 'muted' }, t('booking.choose_service')));
      return;
    }
    if (!selDate) {
      slotsBox.replaceChildren(h('p', { class: 'muted' }, t('booking.no_days')));
      return;
    }
    const my = ++slotSeq;
    slotsBox.replaceChildren(h('div', { class: 'loading' }));
    try {
      const r = await api.get(`/api/masters/${id}/slots?date=${selDate}&` + (move ? `move=${move.id}` : `services=${selServices.join(',')}`));
      if (my !== slotSeq) return;
      if (!r.working) {
        slotsBox.replaceChildren(h('p', { class: 'muted' }, t('booking.day_off')));
        return;
      }
      if (r.location) locLine.replaceChildren(icon('pin'), ' ' + t('booking.location_that_day', { place: r.location }));
      if (!r.slots.length || !r.slots.some((s) => s.free)) {
        const next = autoDay && days.find((x) => x.working && x.date > selDate);
        if (next) {
          selDate = next.date;
          drawChips();
          const on = chips.querySelector('.day-chip.on');
          if (on) chips.scrollLeft = on.offsetLeft - chips.offsetLeft - 8;
          return loadSlots();
        }
        autoDay = false;
        slotsBox.replaceChildren(
          h('p', { class: 'muted' }, t('booking.no_free_day')),
          r.slots.length ? slotGrid(r.slots) : '',
          waitBlock(),
        );
        return;
      }
      autoDay = false;
      // Окна после полуночи — это ночь с прошлого дня (ночная смена)
      const dm = (x) => { const dt = new Date(x + 'T00:00:00Z'); return dt.getUTCDate() + ' ' + tList('date.months')[dt.getUTCMonth()]; };
      const nightNote = r.slots.some((s) => s.time < '06:00') && h('p', { class: 'small muted night-hint' }, t('booking.night_note', { prev: dm(addDays(selDate, -1)), cur: dm(selDate) }));
      slotsBox.replaceChildren(
        nightNote || '',
        slotGrid(r.slots),
        h('div', { class: 'legend' }, h('span', { class: 'l-free' }, t('booking.legend_free')), h('span', { class: 'l-taken' }, t('booking.legend_taken'))),
      );
    } catch (e) {
      if (my === slotSeq) slotsBox.replaceChildren(h('p', { class: 'error-box' }, errText(e)));
    }
  }
  // «Сообщить, если освободится»: клиент встаёт в лист ожидания на выбранный день.
  function waitBlock() {
    if (move || d.call || (state.me && role() !== 'client')) return '';
    const box = h('div', { class: 'wait-box' });
    const draw = () => {
      const w = myWaits.find((x) => x.master_id === id && x.date === selDate);
      if (w) {
        box.replaceChildren(
          h('p', { class: 'small', style: { margin: '0 0 8px' } }, icon('checkCircle'), ' ', t('wait.on')),
          h('button', { class: 'btn small ghost', type: 'button', onclick: (e) => busy(e.target, async () => {
            await api.del('/api/waitlist/' + w.id);
            myWaits = myWaits.filter((x) => x !== w);
            draw();
          }) }, t('wait.remove')),
        );
        return;
      }
      box.replaceChildren(
        h('button', { class: 'btn block', type: 'button', onclick: (e) => {
          if (!state.me) {
            sessionStorage.setItem('after_login', '/master/' + id);
            return go('/login');
          }
          busy(e.target, async () => {
            await api.post('/api/waitlist', { masterId: id, date: selDate, serviceIds: selServices });
            myWaits = (await api.get('/api/my/waitlist')).items;
            draw();
          });
        } }, icon('bell'), ' ', t('wait.btn')),
      );
    };
    draw();
    return box;
  }

  function slotGrid(slots) {
    const grid = h('div', { class: 'slots' });
    for (const s of slots) {
      // При переносе текущее время записи показываем, но выбрать его нельзя.
      const current = move && selDate === move.date && s.time === move.start;
      if (current) {
        grid.append(h('button', { class: 'slot current', disabled: true }, h('span', null, s.time), h('small', null, t('move.now'))));
        continue;
      }
      const b = h('button', {
        class: 'slot' + (s.free ? '' : ' taken'),
        disabled: !s.free,
        title: s.free ? '' : t('booking.taken'),
        onclick: () => {
          selTime = s.time;
          grid.querySelectorAll('.slot.on').forEach((x) => x.classList.remove('on'));
          b.classList.add('on');
          updateSummary();
        },
      }, h('span', null, s.time), !s.free && h('small', null, t('booking.taken')));
      grid.append(b);
    }
    return grid;
  }

  bookBtn.addEventListener('click', () => {
    if (!state.me) {
      sessionStorage.setItem('after_login', '/master/' + id);
      const close = modal(h('div', { class: 'center' },
        h('p', { class: 'modal-text' }, t('booking.login_needed')),
        h('div', { class: 'stack' },
          h('a', { class: 'btn primary', href: '#/register?role=client', onclick: () => close() }, t('auth.register_client')),
          h('a', { class: 'btn', href: '#/login', onclick: () => close() }, t('auth.login')),
        ),
      ));
      return;
    }
    if (role() !== 'client') return toast(t('booking.only_clients'), 'error');
    if (move) {
      busy(bookBtn, async () => {
        try {
          const r = await api.post(`/api/bookings/${move.id}/move`, { date: selDate, time: selTime });
          showMoved(r.booking, move, today);
        } catch (e) {
          if (e.code === 'slot_taken') loadSlots();
          throw e;
        }
      });
      return;
    }
    busy(bookBtn, async () => {
      try {
        const r = await api.post('/api/bookings', { masterId: id, serviceIds: selServices, date: selDate, time: selTime, note: note.value });
        note.value = '';
        noteBox.hidden = true;
        noteLink.hidden = false;
        showBooked(r.booking, today);
        loadSlots();
      } catch (e) {
        if (e.code === 'slot_taken') loadSlots();
        throw e;
      }
    });
  });

  loadSlots();

  // --- график работы ---
  const wdNames = tList('date.wd_short');
  const todayWd = weekdayOf(today);
  const schedTable = h('div', { class: 'sched-list' },
    wdNames.map((name, wd) => {
      const s = schedByWd[wd];
      return h('div', { class: 'sched-item' + (s ? '' : ' off') + (wd === todayWd ? ' today' : '') },
        h('span', { class: 'wd' }, name),
        h('span', { class: 'hours' }, s ? `${s.start}–${clock(s.end)}` : t('schedule.day_off')),
        s?.break_start && h('span', { class: 'small muted' }, t('schedule.break_short', { from: clock(s.break_start), to: clock(s.break_end) })),
        s && h('span', { class: 'small muted' }, icon('pin'), ' ' + (s.location || m.address)),
      );
    }),
  );

  const isManager = state.me && ['master', 'salon', 'admin'].includes(role());
  // Клиент несколько раз не пришёл: сначала предупреждение, после лимита — запись только по звонку.
  const blocked = !move && !!d.call;
  const noShowBox = blocked
    ? h('div', { class: 'card no-show-box' },
        h('p', { style: { margin: '0 0 10px' } }, icon('ban'), ' ', t('noshow.blocked', { n: d.no_shows })),
        contactButtons(d.call.phone, d.call.whatsapp, t('wa.noshow_text')),
      )
    : !move && d.no_shows > 0 &&
      h('div', { class: 'banner warn' }, t('noshow.warn', { n: d.no_shows, limit: d.no_show_limit }));

  return h('div', null,
    !m.visible && h('div', { class: 'banner warn' }, t('profile.not_visible_preview')),
    move &&
      h('div', { class: 'banner move-banner' },
        h('b', null, icon('clock'), ' ', t('move.title')),
        h('div', null, t('move.now_at', { when: whenText(move.date, today) + ' · ' + move.start + '–' + move.end })),
        h('div', { class: 'small' }, t('move.choose'), ' ', h('a', { href: '#/my' }, t('move.keep'))),
      ),
    moveBlocked && h('div', { class: 'banner warn' }, t('move.unavailable')),
    h('div', { class: 'card profile-card' },
      m.visible && shareButton({
        path: '/master/' + m.id,
        title: m.name,
        subtitle: [m.salon_name, m.city].filter(Boolean).join(' · ') || t('share.book_online'),
        text: t('share.master_text', { name: m.name }),
        fileName: 'taraq-' + m.id,
      }, { flat: true }),
      favButton(m.id, { flat: true }),
      h('div', { class: 'profile-head' },
        avatar(m.photo, m.name, 76),
        h('div', null,
          h('h1', null, m.name),
          m.salon_name && h('div', { class: 'muted' }, icon('home'), ' ' + m.salon_name),
          d.reviews
            ? h('div', { class: 'rating' }, icon('star'), ' ' + d.rating, h('small', null, ' · ' + t('master.reviews_count', { n: d.reviews })))
            : h('div', { class: 'muted small' }, t('master.new')),
          h('div', { class: 'small muted' }, t('gender.serves_' + m.gender)),
        ),
      ),
      m.description && h('p', { style: { marginTop: '12px', whiteSpace: 'pre-line' } }, m.description),
      h('div', { class: 'small', style: { marginTop: '8px' } },
        icon('pin'), ' ' + [m.city, m.address].filter(Boolean).join(', '),
        m.map_url && h('span', null, ' · ', h('a', { href: m.map_url, target: '_blank', rel: 'noopener' }, t('master.on_map'))),
      ),
      h('div', { class: 'small muted', style: { marginTop: '6px' } }, icon('lock'), ' ' + t('master.contacts_after_booking')),
    ),
    d.gallery.length > 0 && [
      h('div', { class: 'section-title' }, h('h2', null, t('gallery.title')), h('span', { class: 'small muted' }, d.gallery.length)),
      h('div', { class: 'gallery-strip' },
        d.gallery.map((ph, i) =>
          h('button', { class: 'gallery-thumb', type: 'button', onclick: () => openViewer(d.gallery, i) }, h('img', { src: ph.url, alt: '', loading: 'lazy' })),
        ),
      ),
    ],

    !isManager && blocked && noShowBox,
    h('h2', { class: 'step-title' }, h('span', { class: 'step-num' }, '1'), t(move ? 'booking.step_service' : 'booking.step_services')),
    servicesBox,
    h('h2', { class: 'step-title' }, h('span', { class: 'step-num' }, '2'), t('booking.step_day')),
    days.some((x) => x.working) ? [chips, h('div', { class: 'scroll-hint' }, t('booking.scroll_days'))] : h('p', { class: 'muted' }, t('booking.no_days')),
    h('h2', { class: 'step-title' }, h('span', { class: 'step-num' }, '3'), t('booking.step_time')),
    h('div', { class: 'card' }, locLine, slotsBox),
    !isManager && !blocked && [noShowBox || '', bar],

    h('div', { class: 'section-title' }, h('h2', null, t('master.schedule'))),
    h('div', { class: 'card' }, schedTable),

    h('div', { class: 'section-title' }, h('h2', null, t('master.reviews')), d.reviews ? h('span', { class: 'rating' }, icon('star'), ' ' + d.rating) : ''),
    h('div', { class: 'card' },
      d.review_list.length
        ? d.review_list.map((r) =>
            h('div', { class: 'review' },
              h('div', { class: 'row between' }, h('b', null, r.client_name || t('review.anonymous')), stars(r.rating)),
              r.text && h('div', { style: { whiteSpace: 'pre-line' } }, r.text),
              h('div', { class: 'small muted' }, fmtDate(r.created_at.slice(0, 10), { weekday: false })),
            ),
          )
        : h('p', { class: 'muted', style: { margin: 0 } }, t('master.no_reviews')),
    ),
  );
}

/** «Завтра, 5 дек» или «Пн, 7 дек» — без повтора даты. */
function whenText(date, today) {
  const rel = relDay(date, today);
  return date === today || date === addDays(today, 1) ? rel + ', ' + fmtDate(date, { weekday: false }) : rel;
}

function showBooked(b, today) {
  const close = modal(
    h('div', { class: 'success-box' },
      h('div', { class: 'big' }, icon('check')),
      h('h2', null, t('booking.success_title')),
      h('div', { class: 'details' },
        h('div', null, h('b', null, b.master_name), b.salon_name && h('span', { class: 'muted' }, ' · ' + b.salon_name)),
        h('div', null, `${b.service_name} · ${fmtPrice(b.price)}`),
        h('div', null, icon('calendar'), ' ' + whenText(b.date, today) + ' · ' + b.start + '–' + b.end),
        b.location && h('div', null, icon('pin'), ' ' + b.location),
      ),
      h('p', { class: 'small muted' }, t('booking.success_contact')),
      contactButtons(b.phone, b.whatsapp, waTextClient(b)),
      h('div', { class: 'stack', style: { marginTop: '14px' } },
        h('a', { class: 'btn primary', href: '#/my', onclick: () => close() }, t('nav.my')),
        h('button', { class: 'btn ghost', onclick: () => close() }, t('common.close')),
      ),
    ),
  );
}

/** Запись перенесена: новое время и кнопка «Сообщить мастеру». */
function showMoved(b, old, today) {
  const from = whenText(old.date, today) + ' ' + old.start;
  const to = whenText(b.date, today) + ' ' + b.start;
  const text = t('wa.move_text', { name: state.me?.user.name || '', service: b.service_name, from, to });
  const close = modal(
    h('div', { class: 'success-box' },
      h('div', { class: 'big' }, icon('check')),
      h('h2', null, t('move.done_title')),
      h('div', { class: 'details' },
        h('div', null, h('b', null, b.master_name), b.salon_name && h('span', { class: 'muted' }, ' · ' + b.salon_name)),
        h('div', null, `${b.service_name} · ${fmtPrice(b.price)}`),
        h('div', { class: 'muted' }, h('s', null, from)),
        h('div', null, icon('calendar'), ' ' + whenText(b.date, today) + ' · ' + b.start + '–' + b.end),
        b.location && h('div', null, icon('pin'), ' ' + b.location),
      ),
      h('p', { class: 'small muted' }, t('move.tell_master')),
      contactButtons(b.phone, b.whatsapp, text),
      h('div', { class: 'stack', style: { marginTop: '14px' } },
        h('a', { class: 'btn primary', href: '#/my', onclick: () => close() }, t('nav.my')),
      ),
    ),
    { onClose: () => go('/my') },
  );
}

function waTextClient(b) {
  return t('wa.client_text', { date: fmtDate(b.date), time: b.start, service: b.service_name, name: state.me?.user.name || '' });
}

// ================= Мои записи =================
export async function myBookingsPage() {
  if (!state.me) {
    sessionStorage.setItem('after_login', '/my');
    return h('div', { class: 'card center' },
      h('p', { class: 'modal-text' }, t('my.login_needed')),
      h('div', { class: 'stack' },
        h('a', { class: 'btn primary', href: '#/login' }, t('auth.login')),
        h('a', { class: 'btn', href: '#/register?role=client' }, t('auth.register_client')),
      ),
    );
  }
  if (role() !== 'client') throw new Redirect('/');
  const [d, wl] = await Promise.all([api.get('/api/my/bookings'), api.get('/api/my/waitlist').catch(() => ({ items: [] }))]);
  const upcoming = d.bookings.filter((b) => b.status === 'active').sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  const history = d.bookings.filter((b) => b.status !== 'active');

  return h('div', null,
    h('h1', null, t('my.title')),
    wl.items.length > 0 && [
      h('div', { class: 'section-title' }, h('h2', null, icon('bell', 'gold'), ' ', t('wait.title'))),
      wl.items.map((w) => waitCard(w, d.today)),
    ],
    h('div', { class: 'section-title' }, h('h2', null, t('my.upcoming'))),
    upcoming.length
      ? upcoming.map((b) => clientBookingCard(b, d.today))
      : h('div', { class: 'card empty' }, t('my.no_upcoming'), h('div', { style: { marginTop: '12px' } }, h('a', { class: 'btn primary', href: '#/masters' }, t('my.find_master')))),
    history.length > 0 && h('div', { class: 'section-title' }, h('h2', null, t('my.history'))),
    history.map((b) => clientBookingCard(b, d.today)),
  );
}

/** Строка листа ожидания у клиента: освободилось — кнопка «Записаться», иначе «ждём». */
export function waitCard(w, today, { onRemove } = {}) {
  const when = whenText(w.date, today);
  const card = h('div', { class: 'card wait-card' + (w.free_time ? ' free' : '') },
    h('div', { class: 'bc-line' }, w.free_time
      ? h('b', null, icon('bolt'), ' ', t('wait.free', { name: w.master_name, when, time: w.free_time }))
      : h('span', null, icon('hourglass'), ' ', t('wait.waiting', { name: w.master_name, when }))),
    h('div', { class: 'btn-row' },
      w.free_time && h('a', { class: 'btn primary small', href: `#/master/${w.master_id}?date=${w.date}${w.service_ids ? '&services=' + w.service_ids : ''}` }, t('wait.book')),
      h('button', { class: 'btn small ghost', type: 'button', onclick: (e) => busy(e.target, async () => {
        await api.del('/api/waitlist/' + w.id);
        card.remove();
        onRemove?.();
      }) }, t('wait.remove')),
    ),
  );
  return card;
}

function clientBookingCard(b, today) {
  const active = b.status === 'active';
  return h('div', { class: 'card booking-card' + (active ? '' : ' dim') },
    h('div', { class: 'bc-head' },
      h('div', null,
        h('div', { class: 'bc-date' }, icon('calendar'), ' ', whenText(b.date, today)),
        h('div', { class: 'bc-time' }, b.start, '–', b.end),
        h('a', { href: '#/master/' + b.master_id }, h('b', null, b.master_name)),
        b.salon_name && h('span', { class: 'muted small' }, ' · ' + b.salon_name),
      ),
      statusBadge(b.status),
    ),
    h('div', { class: 'bc-line' }, `${b.service_name} · ${fmtPrice(b.price)}`),
    b.master_off && h('div', { class: 'banner warn', style: { margin: '8px 0' } }, icon('ban'), ' ', t('my.master_off')),
    b.location && h('div', { class: 'bc-line muted' }, icon('pin'), ' ' + b.location),
    b.note && h('div', { class: 'bc-line muted' }, icon('edit'), ' ' + b.note),
    b.moved_from && active && h('div', { class: 'bc-line small muted' }, icon('clock'), ' ', t('move.moved_from', { when: movedText(b.moved_from) })),
    b.status === 'cancelled' &&
      h('div', { class: 'bc-line small', style: { color: 'var(--danger)' } },
        t('booking.cancelled_by_' + (b.cancelled_by || 'client')), b.cancel_reason && ': ' + b.cancel_reason),
    b.review && h('div', { class: 'bc-line' }, stars(b.review.rating), b.review.text && h('span', { class: 'small muted' }, ' ' + b.review.text)),
    active && contactButtons(b.phone, b.whatsapp, waTextClient(b)),
    h('div', { class: 'btn-row' },
      b.can_move && h('a', { class: 'btn small', href: `#/master/${b.master_id}?move=${b.id}` }, icon('clock'), ' ', t('move.btn')),
      active && !b.can_move && b.moves_left === 0 && h('span', { class: 'small muted' }, t('move.limit_reached')),
      b.can_cancel &&
        h('button', {
          class: 'btn danger small',
          onclick: async (e) => {
            const reason = await promptDialog(t('booking.cancel_confirm'), { placeholder: t('booking.cancel_reason_ph'), okText: t('booking.cancel_btn'), danger: true });
            if (reason === null) return;
            await busy(e.target, async () => {
              await api.post(`/api/bookings/${b.id}/cancel`, { reason });
              toast(t('booking.cancelled_ok'));
              go('/my');
            });
          },
        }, t('booking.cancel_btn')),
      active && !b.can_cancel && h('span', { class: 'small muted' }, t('booking.cancel_call')),
      b.can_review && h('button', { class: 'btn primary small', onclick: () => reviewDialog(b) }, icon('star'), ' ', t('review.leave')),
      !active && h('a', { class: 'btn small' + (b.can_review ? '' : ' primary'), href: '#/master/' + b.master_id + (b.service_id ? '?service=' + b.service_id : '') }, icon('repeat'), ' ', t('my.book_again')),
    ),
  );
}

/** '2026-12-14 10:00' → «Пн, 14 дек · 10:00». */
export function movedText(s) {
  const [date, time] = String(s).split(' ');
  return fmtDate(date) + ' · ' + time;
}

function reviewDialog(b) {
  let rating = 0;
  const starBox = h('div', { class: 'star-input' });
  const draw = () =>
    starBox.replaceChildren(
      ...[1, 2, 3, 4, 5].map((n) => h('button', { type: 'button', class: n <= rating ? 'on' : '', onclick: () => { rating = n; draw(); } }, icon('star'))),
    );
  draw();
  const text = h('textarea', { rows: 3, maxlength: 1000, placeholder: t('review.text_ph') });
  const btn = h('button', { class: 'btn primary block' }, t('review.send'));
  const close = modal(h('div', { class: 'form' },
    h('h2', { class: 'center' }, t('review.title', { name: b.master_name })),
    starBox,
    text,
    btn,
  ));
  btn.addEventListener('click', () => {
    if (!rating) return toast(t('review.choose_stars'), 'error');
    busy(btn, async () => {
      await api.post(`/api/bookings/${b.id}/review`, { rating, text: text.value });
      close();
      toast(t('review.thanks'));
      go('/my');
    });
  });
}
