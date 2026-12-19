// Касса мастера / салона: запись клиента по звонку или «пришёл сейчас», оплата, свои клиенты, отчёт по деньгам.
import { api } from '../api.js';
import { t } from '../i18n.js';
import {
  h, field, busy, toast, modal, confirmDialog, promptDialog, errText, fmtPrice, fmtPhone, fmtDate, relDay, addDays,
  statusBadge, waLink, telLink, normPhoneDigits,
} from '../ui.js';
import { icon } from '../icons.js';

const METHODS = ['cash', 'kaspi', 'card'];
const METHOD_KEYS = { cash: 'kassa.m_cash', card: 'kassa.m_card', kaspi: 'kassa.m_kaspi' };
/** Как replaceChildren, но пропускает false/null и раскрывает массивы (как h()). */
function fill(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false && k !== ''));
}
export const methodName = (m) => (METHOD_KEYS[m] ? t(METHOD_KEYS[m]) : m || '');
const CATS = ['rent', 'materials', 'salary', 'utilities', 'other'];
const CAT_KEYS = { rent: 'exp.c_rent', materials: 'exp.c_materials', salary: 'exp.c_salary', utilities: 'exp.c_utilities', other: 'exp.c_other' };
const catName = (c) => (CAT_KEYS[c] ? t(CAT_KEYS[c]) : c || '');

/** Заметка о клиенте (видит только мастер/салон). Возвращает новый текст или null, если закрыли. */
export function noteDialog({ mid, key, name, note }) {
  return new Promise((resolve) => {
    let result = null;
    const input = h('textarea', { rows: 4, maxlength: 500, placeholder: t('note.ph') });
    input.value = note || '';
    const save = h('button', { class: 'btn primary' }, icon('check'), ' ', t('note.save'));
    const close = modal(
      h('div', { class: 'form' },
        h('h2', null, icon('note'), ' ', t('note.title')),
        h('p', { class: 'muted', style: { margin: 0 } }, name),
        input,
        h('p', { class: 'help', style: { margin: 0 } }, t('note.help')),
        h('div', { class: 'row end' }, h('button', { class: 'btn ghost', onclick: () => close() }, t('common.back')), save),
      ),
      { onClose: () => resolve(result) },
    );
    save.addEventListener('click', () =>
      busy(save, async () => {
        const r = await api.put('/api/manage/client-note', { master: mid, key, note: input.value });
        result = r.note;
        toast(t('note.saved'));
        close();
      }),
    );
    setTimeout(() => input.focus(), 50);
  });
}

/** Строка с заметкой о клиенте (золотая, чтобы было видно сразу). */
export const noteLine = (text) => text && h('div', { class: 'client-note' }, icon('note'), ' ', text);
/** «Не пришёл N раз» — у записи клиента, который пропускал визиты. */
export function noShowLine(b) {
  if (!b.no_shows || b.status === 'cancelled') return '';
  return h('div', { class: 'bc-line off-flag' }, icon('ban'), ' ', t(b.no_show_blocked ? 'noshow.master_blocked' : 'noshow.master_flag', { n: b.no_shows }));
}

/** Новый расход: сумма, на что, дата, комментарий. */
export function expenseDialog({ mid, masters, date, today, onDone }) {
  let cat = 'materials';
  const amount = h('input', { type: 'number', inputmode: 'numeric', min: 1, step: 100 });
  const dateIn = h('input', { type: 'date', value: date || today, max: today });
  const note = h('input', { maxlength: 200, placeholder: t('exp.note_ph') });
  const forSel = mid === 'all' && masters?.length > 0 &&
    h('select', null, h('option', { value: 'all' }, t('exp.for_salon')), masters.map((m) => h('option', { value: m.id }, m.name || t('panel.no_name'))));
  const cards = h('div', { class: 'choice-cards cats' });
  const drawCards = () =>
    fill(cards, ...CATS.map((c) => h('button', { type: 'button', class: 'choice-card center' + (c === cat ? ' on' : ''), onclick: () => { cat = c; drawCards(); } }, h('b', null, catName(c)))));
  drawCards();
  const btn = h('button', { class: 'btn primary block' }, icon('check'), ' ', t('exp.save'));
  const close = modal(h('div', { class: 'form' },
    h('h2', null, icon('receipt'), ' ', t('exp.title')),
    field(t('exp.amount'), amount),
    h('div', { class: 'field' }, h('span', { class: 'label' }, t('exp.category')), cards),
    forSel && field(t('exp.for'), forSel),
    field(t('exp.date'), dateIn),
    field(t('exp.note'), note),
    btn,
  ));
  setTimeout(() => amount.focus(), 50);
  btn.addEventListener('click', () => {
    const v = Math.round(Number(amount.value));
    if (!(v >= 1)) return amount.focus();
    busy(btn, async () => {
      await api.post('/api/manage/expenses', { master: forSel ? forSel.value : mid, amount: v, category: cat, date: dateIn.value, note: note.value });
      close();
      toast(t('exp.saved', { sum: fmtPrice(v) }));
      onDone && onDone();
    });
  });
}

/** Список расходов с кнопкой «удалить». */
function expenseList(items, { showMaster, reload }) {
  return items.map((e) =>
    h('div', { class: 'row between stat-line expense-line' },
      h('span', null,
        h('b', null, catName(e.category)),
        e.note && h('span', { class: 'muted' }, ' · ' + e.note),
        showMaster && e.master_name && h('span', { class: 'muted small' }, ' · ' + e.master_name),
        h('span', { class: 'muted small' }, ' · ' + fmtDate(e.date, { weekday: false })),
      ),
      h('span', { class: 'row', style: { gap: '6px', flexWrap: 'nowrap' } },
        h('b', { class: 'minus' }, '−' + fmtPrice(e.amount)),
        h('button', {
          class: 'btn small ghost icon-btn', 'aria-label': t('exp.delete'),
          onclick: async (ev) => {
            const el = ev.currentTarget;
            if (!(await confirmDialog(t('exp.delete_confirm'), { danger: true }))) return;
            busy(el, async () => { await api.del('/api/manage/expenses/' + e.id); reload(); });
          },
        }, icon('trash')),
      ),
    ),
  );
}

/**
 * mid — id мастера или 'all' (салон: все мастера);
 * masters — список мастеров салона [{ id, name }] (для выбора в записи).
 */
export function kassaView({ mid, masters = null }) {
  const showMaster = mid === 'all';
  let section = sessionStorage.getItem('kassa_section') || 'day';
  const box = h('div');
  const seg = h('div', { class: 'tabs seg' });
  const sections = [['day', t('kassa.sec_day')], ['clients', t('kassa.sec_clients')], ['report', t('kassa.sec_report')]];

  const open = (opts) => bookingDialog({ mid, masters, ...opts, onDone: () => draw() });

  function drawSeg() {
    fill(seg, 
      ...sections.map(([k, label]) =>
        h('button', { class: k === section ? 'on' : '', onclick: () => { section = k; sessionStorage.setItem('kassa_section', k); drawSeg(); draw(); } }, label),
      ),
    );
  }
  function draw() {
    if (section === 'clients') fill(box, clientsSection({ mid, open }));
    else if (section === 'report') fill(box, reportSection({ mid, masters, showMaster }));
    else fill(box, daySection({ mid, masters, showMaster }));
  }
  drawSeg();
  draw();

  return h('div', { class: 'kassa' },
    h('div', { class: 'kassa-actions' },
      h('button', { class: 'btn primary', onclick: () => open({}) }, icon('userPlus'), ' ', t('kassa.add')),
      h('button', { class: 'btn', onclick: () => open({ walkIn: true }) }, icon('walkIn'), ' ', t('kassa.walk_in')),
    ),
    seg,
    box,
  );
}

// ================= Касса дня =================
let kassaDate = null; // выбранный день помним, пока открыт кабинет

function daySection({ mid, masters, showMaster }) {
  const wrap = h('div', null, h('div', { class: 'loading' }));
  let seq = 0;

  async function load() {
    const my = ++seq;
    try {
      const r = await api.get(`/api/manage/bookings?master=${mid}&scope=day&date=${kassaDate || ''}`);
      if (my !== seq) return;
      if (!kassaDate) kassaDate = r.today;
      const ex = await api.get(`/api/manage/expenses?master=${mid}&period=${kassaDate}`);
      if (my !== seq) return;
      draw(r, ex);
    } catch (e) {
      if (my === seq) fill(wrap, h('div', { class: 'card error-box' }, errText(e)));
    }
  }

  function draw(r, ex) {
    const today = r.today;
    const list = r.bookings;
    const live = list.filter((b) => b.status !== 'cancelled');
    const paid = live.filter((b) => b.paid_amount != null);
    const sum = (arr, f) => arr.reduce((a, b) => a + f(b), 0);
    const byMethod = METHODS.map((m) => [m, sum(paid.filter((b) => b.pay_method === m), (b) => b.paid_amount)]).filter(([, v]) => v > 0);
    const open = live.filter((b) => b.paid_amount == null && b.status !== 'no_show');
    const unpaid = open.filter((b) => b.status === 'done'); // визит уже прошёл, а оплата не отмечена
    const coming = open.filter((b) => b.status === 'active'); // ещё придут

    const dateInput = h('input', { type: 'date', value: kassaDate, onchange: () => { if (dateInput.value) { kassaDate = dateInput.value; load(); } } });
    const shift = (n) => { kassaDate = addDays(kassaDate, n); load(); };
    const isToday = kassaDate === today;
    const stat = (n, label, extra) => h('div', { class: 'stat' }, h('b', null, n), h('span', null, label), extra && h('small', { class: 'muted', style: { display: 'block' } }, extra));

    fill(wrap, 
      h('div', { class: 'day-nav' },
        h('button', { class: 'btn day-arrow', 'aria-label': t('kassa.prev_day'), onclick: () => shift(-1) }, icon('arrowLeft')),
        h('div', { class: 'grow center' },
          h('b', null, relDay(kassaDate, today)), ', ', fmtDate(kassaDate, { weekday: false }),
          h('div', null, dateInput),
        ),
        h('button', { class: 'btn day-arrow', 'aria-label': t('kassa.next_day'), onclick: () => shift(1) }, icon('arrowRight')),
      ),
      !isToday && h('p', { class: 'center', style: { margin: '0 0 10px' } }, h('button', { class: 'btn small ghost', onclick: () => { kassaDate = today; load(); } }, t('kassa.to_today'))),
      h('div', { class: 'stats mini' },
        stat(fmtPrice(sum(paid, (b) => b.paid_amount)), t('kassa.paid_sum'), t('kassa.n_clients', { n: paid.length })),
        stat(fmtPrice(sum(unpaid, (b) => b.price)), t('kassa.unpaid_sum'), t('kassa.n_clients', { n: unpaid.length })),
        stat(fmtPrice(sum(coming, (b) => b.price)), t('kassa.expected'), t('kassa.n_clients', { n: coming.length })),
      ),
      byMethod.length > 0 && h('p', { class: 'small muted', style: { marginTop: '-6px' } }, byMethod.map(([m, v]) => methodName(m) + ': ' + fmtPrice(v)).join(' · ')),
      list.length
        ? list.map((b) => kassaRow(b, { mid, showMaster, reload: load }))
        : h('div', { class: 'card empty' }, t('kassa.empty_day')),
      h('div', { class: 'card' },
        h('div', { class: 'row between' },
          h('h2', { style: { margin: 0 } }, icon('receipt'), ' ', t('exp.day_title')),
          kassaDate <= today && h('button', { class: 'btn small', onclick: () => expenseDialog({ mid, masters, date: kassaDate, today, onDone: load }) }, '+ ', t('exp.add')),
        ),
        ex.items.length
          ? [
              expenseList(ex.items, { showMaster, reload: load }),
              h('div', { class: 'row between stat-line' }, h('span', null, t('exp.left_day')), h('b', null, fmtPrice(sum(paid, (b) => b.paid_amount) - ex.total))),
            ]
          : h('p', { class: 'muted small', style: { margin: '8px 0 0' } }, t('exp.none_day')),
      ),
    );
  }

  load();
  // Пришла новая запись / отмена от клиента — касса дня обновится сама.
  const onPulse = () => (wrap.isConnected ? load() : window.removeEventListener('taraq:pulse', onPulse));
  window.addEventListener('taraq:pulse', onPulse);
  return wrap;
}

function kassaRow(b, { mid, showMaster, reload }) {
  const paid = b.paid_amount != null;
  const act = (label, cls, fn) => h('button', { class: 'btn small ' + cls, onclick: (e) => busy(e.currentTarget, async () => { await fn(); reload(); }) }, label);

  const buttons = [];
  if (b.status !== 'cancelled') {
    if (paid) {
      buttons.push(h('button', {
        class: 'btn small ghost',
        onclick: async (e) => {
          const el = e.currentTarget;
          if (!(await confirmDialog(t('kassa.unpay_confirm')))) return;
          busy(el, async () => { await api.del(`/api/bookings/${b.id}/pay`); reload(); });
        },
      }, t('kassa.unpay')));
    } else {
      if (b.can_pay) buttons.push(h('button', { class: 'btn small primary', onclick: () => payDialog(b, reload) }, icon('wallet'), ' ', t('kassa.pay')));
      if (b.can_mark && b.raw_status !== 'no_show') buttons.push(act([icon('ban'), ' ' + t('panel.mark_no_show')], '', () => api.post(`/api/bookings/${b.id}/status`, { status: 'no_show' })));
      if (b.can_cancel) {
        buttons.push(h('button', {
          class: 'btn small danger',
          onclick: async (e) => {
            const el = e.currentTarget;
            const reason = await promptDialog(t('panel.cancel_confirm'), { placeholder: t('panel.cancel_reason_ph'), okText: t('booking.cancel_btn'), danger: true });
            if (reason === null) return;
            busy(el, async () => { await api.post(`/api/bookings/${b.id}/cancel`, { reason }); toast(t('booking.cancelled_ok')); reload(); });
          },
        }, t('booking.cancel_btn')));
      }
    }
  }

  return h('div', { class: 'card booking-card kassa-row' + (b.status === 'cancelled' ? ' dim' : '') + (paid ? ' paid' : '') },
    h('div', { class: 'bc-head' },
      h('div', null,
        h('div', { class: 'bc-time' }, b.start, '–', b.end),
        showMaster && h('div', { class: 'small muted' }, icon('scissors'), ' ' + b.master_name),
      ),
      paid ? h('span', { class: 'badge ok' }, icon('check'), ' ', t('kassa.paid')) : statusBadge(b.status),
    ),
    h('div', { class: 'bc-line' },
      h('b', null, b.client_name),
      b.client_phone && h('a', { class: 'muted', href: telLink(b.client_phone), style: { marginLeft: '6px' } }, fmtPhone(b.client_phone)),
    ),
    h('div', { class: 'bc-line' }, b.service_name, ' · ', h('b', null, fmtPrice(b.price))),
    b.note && h('div', { class: 'bc-line small muted' }, icon('edit'), ' ' + b.note),
    noteLine(b.client_note),
    noShowLine(b),
    paid && h('div', { class: 'bc-line pay-line' }, icon('wallet'), ' ', t('kassa.paid_line', { sum: fmtPrice(b.paid_amount), method: methodName(b.pay_method) }),
      b.paid_amount !== b.price && h('span', { class: 'muted small' }, ' (' + t('kassa.price_was', { sum: fmtPrice(b.price) }) + ')')),
    h('div', { class: 'btn-row' }, buttons,
      b.client_name && h('button', {
        class: 'btn small ghost',
        onclick: async () => {
          const v = await noteDialog({ mid: showMaster ? b.master_id : mid, key: b.client_key, name: b.client_name, note: b.client_note });
          if (v !== null) reload();
        },
      }, icon('note'), ' ', t(b.client_note ? 'note.edit' : 'note.add')),
    ),
  );
}

/** Оплата: сумма (можно изменить — скидка или чаевые) и способ. */
export function payDialog(b, onDone) {
  let method = localStorage.getItem('kassa_method') || 'cash';
  const amount = h('input', { type: 'number', inputmode: 'numeric', min: 0, step: 100, value: b.price });
  const cards = h('div', { class: 'choice-cards three' });
  const drawCards = () =>
    fill(cards, 
      ...METHODS.map((m) => h('button', { type: 'button', class: 'choice-card center' + (m === method ? ' on' : ''), onclick: () => { method = m; drawCards(); } }, h('b', null, methodName(m)))),
    );
  drawCards();
  const btn = h('button', { class: 'btn primary block' }, icon('check'), ' ', t('kassa.pay_save'));
  const close = modal(h('div', { class: 'form' },
    h('h2', null, t('kassa.pay_title')),
    h('p', { class: 'muted', style: { margin: 0 } }, b.client_name, ' · ', b.service_name),
    field(t('kassa.amount'), amount, t('kassa.amount_help', { sum: fmtPrice(b.price) })),
    h('div', { class: 'field' }, h('span', { class: 'label' }, t('kassa.method')), cards),
    btn,
  ));
  btn.addEventListener('click', () => {
    const v = Math.round(Number(amount.value));
    if (amount.value === '' || !(v >= 0)) return amount.focus();
    busy(btn, async () => {
      await api.post(`/api/bookings/${b.id}/pay`, { amount: v, method });
      localStorage.setItem('kassa_method', method);
      close();
      toast(t('kassa.paid_ok', { sum: fmtPrice(v) }));
      onDone();
    });
  });
}

// ================= Свои клиенты =================
function clientsSection({ mid, open }) {
  const input = h('input', { type: 'search', placeholder: t('kassa.client_search_ph') });
  const list = h('div', null, h('div', { class: 'loading' }));
  let all = [];
  let today = '';

  const draw = () => {
    const q = input.value.trim().toLowerCase();
    const digits = q.replace(/\D/g, '');
    const found = q ? all.filter((c) => c.name.toLowerCase().includes(q) || c.note.toLowerCase().includes(q) || (digits.length >= 3 && c.phone.includes(digits))) : all;
    fill(list, 
      h('p', { class: 'small muted' }, t('kassa.clients_total', { n: all.length })),
      ...(found.length ? found.slice(0, 200).map((c) => clientCard(c, today, open, mid, draw)) : [h('div', { class: 'card empty' }, all.length ? t('kassa.nothing_found') : t('kassa.no_clients'))]),
    );
  };
  input.addEventListener('input', draw);
  api.get('/api/manage/clients?master=' + mid).then(
    (r) => { all = r.clients; today = r.today; draw(); },
    (e) => fill(list, h('div', { class: 'card error-box' }, errText(e))),
  );
  return h('div', null, h('div', { class: 'search-box' }, icon('search'), input), list);
}

function clientCard(c, today, open, mid, redraw) {
  const hist = h('div', { class: 'client-hist', hidden: true },
    c.history.map((x) =>
      h('div', { class: 'row between stat-line' },
        h('span', null, fmtDate(x.date, { weekday: false }), ' ', x.start, ' · ', x.service_name),
        h('span', null, x.status === 'done' ? fmtPrice(x.paid_amount ?? x.price) : statusBadge(x.status)),
      ),
    ),
  );
  const facts = [
    t('kassa.visits', { n: c.visits }),
    c.last && t('kassa.last_visit', { date: relDay(c.last, today) }),
    c.spent > 0 && fmtPrice(c.spent),
  ].filter(Boolean).join(' · ');
  return h('div', { class: 'card client-card' },
    h('div', { class: 'row between' },
      h('button', { class: 'name-link strong', onclick: () => { hist.hidden = !hist.hidden; } }, c.name || fmtPhone(c.phone)),
      c.no_show > 0 && h('span', { class: 'badge warn' }, t('kassa.no_shows', { n: c.no_show })),
    ),
    c.phone && c.name && h('div', { class: 'muted small' }, fmtPhone(c.phone)),
    h('div', { class: 'small' }, facts),
    c.next && h('div', { class: 'small', style: { color: 'var(--gold-2)' } }, icon('calendar'), ' ', t('kassa.next_visit', { date: relDay(c.next.date, today), time: c.next.start })),
    noteLine(c.note),
    hist,
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn small primary', onclick: () => open({ client: c }) }, icon('userPlus'), ' ', t('kassa.book_again')),
      c.phone && h('a', { class: 'btn small call', href: telLink(c.phone) }, icon('phone'), ' ', t('contact.call')),
      c.phone && h('a', { class: 'btn small wa', href: waLink(c.phone), target: '_blank', rel: 'noopener' }, icon('chat'), ' WhatsApp'),
      h('button', {
        class: 'btn small ghost',
        onclick: async () => {
          const v = await noteDialog({ mid, key: c.key, name: c.name || fmtPhone(c.phone), note: c.note });
          if (v === null) return;
          c.note = v;
          redraw();
        },
      }, icon('note'), ' ', t(c.note ? 'note.edit' : 'note.add')),
    ),
  );
}

// ================= Отчёт =================
function reportSection({ mid, masters, showMaster }) {
  let period = sessionStorage.getItem('kassa_period') || 'week';
  const periods = [['week', t('stats.week')], ['month', t('stats.month')], ['prev_month', t('stats.prev_month')]];
  const seg = h('div', { class: 'tabs seg' });
  const body = h('div', null, h('div', { class: 'loading' }));
  let seq = 0;

  const drawSeg = () =>
    fill(seg, ...periods.map(([k, label]) => h('button', { class: k === period ? 'on' : '', onclick: () => { period = k; sessionStorage.setItem('kassa_period', k); drawSeg(); load(); } }, label)));

  async function load() {
    const my = ++seq;
    fill(body, h('div', { class: 'loading' }));
    try {
      const [r, ex] = await Promise.all([
        api.get(`/api/manage/cash?master=${mid}&period=${period}`),
        api.get(`/api/manage/expenses?master=${mid}&period=${period}`),
      ]);
      if (my !== seq) return;
      const stat = (n, label) => h('div', { class: 'stat' }, h('b', null, n), h('span', null, label));
      fill(body, 
        h('p', { class: 'small muted', style: { marginTop: 0 } }, fmtDate(r.from, { weekday: false }) + ' – ' + fmtDate(r.to, { weekday: false })),
        h('div', { class: 'stats' },
          stat(fmtPrice(r.total), t('kassa.total')),
          ...METHODS.map((m) => stat(fmtPrice(r.methods[m]), methodName(m))),
        ),
        r.unpaid_count > 0 && h('div', { class: 'banner warn' }, t('kassa.unpaid_note', { n: r.unpaid_count, sum: fmtPrice(r.unpaid_sum) })),
        r.expected > 0 && h('p', { class: 'muted' }, t('kassa.expected_note', { sum: fmtPrice(r.expected) })),
        h('div', { class: 'stats profit-row' },
          stat('−' + fmtPrice(r.expenses_total), t('exp.total')),
          h('div', { class: 'stat' + (r.profit < 0 ? ' neg' : ' pos') }, h('b', null, fmtPrice(r.profit)), h('span', null, t('exp.profit'))),
        ),
        h('div', { class: 'card' },
          h('div', { class: 'row between' },
            h('h2', { style: { margin: 0 } }, icon('receipt'), ' ', t('exp.list_title')),
            h('button', { class: 'btn small', onclick: () => expenseDialog({ mid, masters, today: r.today, onDone: load }) }, '+ ', t('exp.add')),
          ),
          Object.keys(r.expenses).length > 0 &&
            h('p', { class: 'small muted' }, CATS.filter((c) => r.expenses[c]).map((c) => catName(c) + ': ' + fmtPrice(r.expenses[c])).join(' · ')),
          ex.items.length ? expenseList(ex.items, { showMaster, reload: load }) : h('p', { class: 'muted small', style: { margin: '8px 0 0' } }, t('exp.none_period')),
        ),
        r.masters.length > 0 &&
          h('div', { class: 'card' },
            h('h2', null, t('stats.by_master')),
            r.masters.map((m) => h('div', { class: 'row between stat-line' }, h('span', null, icon('scissors'), ' ', m.name), h('span', null, t('stats.clients', { n: m.count }), ' · ', h('b', null, fmtPrice(m.total))))),
          ),
        h('p', { class: 'small muted' }, t('kassa.report_note')),
      );
    } catch (e) {
      if (my === seq) fill(body, h('div', { class: 'card error-box' }, errText(e)));
    }
  }
  drawSeg();
  load();
  return h('div', null, seg, body);
}

// ================= Новая запись (по звонку / пришёл сейчас) =================
/**
 * mid — мастер (число) или 'all' (салон, тогда выбираем мастера из masters).
 * walkIn — клиент уже здесь: сегодня, время начала = сейчас (можно поправить).
 * client — постоянный клиент { name, phone } для «Записать снова».
 */
export function bookingDialog({ mid, masters, walkIn = false, client = null, onDone }) {
  const salon = mid === 'all';
  const masterSel = salon && h('select', null, (masters || []).map((m) => h('option', { value: m.id }, m.name || t('panel.no_name'))));
  const lastMaster = sessionStorage.getItem('kassa_master');
  if (masterSel && lastMaster && [...masterSel.options].some((o) => o.value === lastMaster)) masterSel.value = lastMaster;

  const svcBox = h('div', { class: 'svc-pick' });
  const totalLine = h('div', { class: 'svc-total' });
  const date = h('input', { type: 'date' });
  const slots = h('div', { class: 'slots' });
  const timeInput = h('input', { type: 'time', step: 300 });
  const otherToggle = h('button', { type: 'button', class: 'btn small ghost' }, icon('clock'), ' ', t('kassa.other_time'));
  const otherBox = h('div', { class: 'field', hidden: true }, h('label', null, t('kassa.other_time_label')), timeInput, h('div', { class: 'help' }, t('kassa.other_time_help')));
  const name = h('input', { maxlength: 80, placeholder: t('manual.client_name_ph'), autocomplete: 'off' });
  const phone = h('input', { type: 'tel', placeholder: '+7 7__ ___ __ __', autocomplete: 'off' });
  const suggest = h('div', { class: 'suggest' });
  const known = h('div', { class: 'small', style: { color: 'var(--gold-2)' } });
  const note = h('input', { maxlength: 300 });
  const btn = h('button', { class: 'btn primary block' }, t('manual.save'));
  const body = h('div', { class: 'form' });

  let data = null; // мастер: услуги, сегодня, текущее время
  let picked = new Set();
  let slotTime = null;
  let useOther = walkIn;
  let clients = [];

  if (client) {
    name.value = client.name || '';
    phone.value = client.phone ? fmtPhone(client.phone) : '';
  }

  const curMid = () => (salon ? Number(masterSel.value) : mid);
  const chosen = () => (data ? data.services.filter((s) => picked.has(s.id)) : []);
  const duration = () => chosen().reduce((a, s) => a + s.duration, 0);

  async function loadMaster() {
    fill(svcBox, h('div', { class: 'loading' }));
    try {
      data = await api.get('/api/manage/masters/' + curMid());
    } catch (e) {
      fill(svcBox, h('p', { class: 'error-box' }, errText(e)));
      return;
    }
    picked = new Set(data.services.length ? [data.services[0].id] : []);
    if (!date.value || date.value < data.today) date.value = data.today;
    date.min = data.today;
    if (walkIn) {
      date.value = data.today;
      const [hh, mm] = data.now.split(':').map(Number);
      const m5 = hh * 60 + mm - (mm % 5);
      timeInput.value = String(Math.floor(m5 / 60)).padStart(2, '0') + ':' + String(m5 % 60).padStart(2, '0');
    }
    drawServices();
    loadSlots();
  }

  function drawServices() {
    if (!data.services.length) {
      fill(svcBox, h('p', { class: 'banner warn', style: { margin: 0 } }, t('kassa.no_services')));
      fill(totalLine, );
      return;
    }
    fill(svcBox, 
      ...data.services.map((s) => {
        const cb = h('input', { type: 'checkbox', checked: picked.has(s.id) });
        cb.addEventListener('change', () => {
          if (cb.checked) picked.add(s.id);
          else picked.delete(s.id);
          drawTotal();
          loadSlots();
        });
        return h('label', { class: 'svc-option' + (picked.has(s.id) ? ' on' : '') }, cb,
          h('span', { class: 'grow' }, s.name), h('span', { class: 'muted small' }, t('common.minutes', { n: s.duration })), h('b', null, fmtPrice(s.price)));
      }),
    );
    drawTotal();
  }
  function drawTotal() {
    svcBox.querySelectorAll('.svc-option').forEach((l) => l.classList.toggle('on', l.querySelector('input').checked));
    const list = chosen();
    fill(totalLine, 
      list.length
        ? [t('kassa.total_line'), ': ', h('b', null, fmtPrice(list.reduce((a, s) => a + s.price, 0))), ' · ', t('common.minutes', { n: duration() })]
        : h('span', { class: 'muted' }, t('kassa.pick_service')),
    );
  }

  let seq = 0;
  async function loadSlots() {
    slotTime = null;
    if (walkIn) return;
    const my = ++seq;
    if (!data || !chosen().length) return fill(slots, );
    fill(slots, h('div', { class: 'loading' }));
    try {
      const r = await api.get(`/api/manage/masters/${curMid()}/slots?date=${date.value}&duration=${duration()}`);
      if (my !== seq) return;
      if (!r.working) {
        fill(slots, h('p', { class: 'muted' }, t('kassa.not_working_day')));
        setOther(true);
        return;
      }
      const free = r.slots.filter((s) => s.free);
      fill(slots, 
        ...(r.slots.length
          ? r.slots.map((s) => {
              const b = h('button', {
                type: 'button', class: 'slot' + (s.free ? '' : ' taken'), disabled: !s.free,
                onclick: () => {
                  slotTime = s.time;
                  setOther(false);
                  slots.querySelectorAll('.slot.on').forEach((x) => x.classList.remove('on'));
                  b.classList.add('on');
                },
              }, h('span', null, s.time), !s.free && h('small', null, t('booking.taken')));
              return b;
            })
          : []),
        !free.length && h('p', { class: 'muted' }, t('kassa.no_free_slots')),
      );
    } catch (e) {
      if (my === seq) fill(slots, h('p', { class: 'error-box' }, errText(e)));
    }
  }
  function setOther(on) {
    useOther = on;
    otherBox.hidden = !on;
    otherToggle.hidden = on;
    if (on) slots.querySelectorAll('.slot.on').forEach((x) => x.classList.remove('on'));
  }
  otherToggle.addEventListener('click', () => { setOther(true); timeInput.focus(); });
  date.addEventListener('change', () => { setOther(false); loadSlots(); });
  if (masterSel) masterSel.addEventListener('change', () => { sessionStorage.setItem('kassa_master', masterSel.value); loadMaster(); });

  // Подсказки постоянных клиентов: печатаешь имя или номер — показываем совпадения.
  api.get('/api/manage/clients?master=' + mid).then((r) => { clients = r.clients; }, () => {});
  function drawSuggest(q) {
    const s = q.trim().toLowerCase();
    const digits = s.replace(/\D/g, '');
    if (s.length < 2) return fill(suggest, );
    const found = clients.filter((c) => (c.name.toLowerCase().includes(s) && !/^\d/.test(s)) || (digits.length >= 3 && c.phone.includes(digits))).slice(0, 5);
    fill(suggest, 
      ...found.map((c) =>
        h('button', {
          type: 'button', class: 'suggest-item',
          onclick: () => {
            name.value = c.name;
            if (!c.phone) fill(known, noteLine(c.note));
            phone.value = c.phone ? fmtPhone(c.phone) : '';
            fill(suggest, );
            showKnown();
          },
        }, h('b', null, c.name || '—'), c.phone && h('span', { class: 'muted' }, ' ' + fmtPhone(c.phone)), h('span', { class: 'muted small' }, ' · ' + t('kassa.visits', { n: c.visits }))),
      ),
    );
  }
  function showKnown() {
    const d = normPhoneDigits(phone.value);
    const c = d && clients.find((x) => x.phone === d);
    fill(known, c ? [icon('check'), ' ', t('kassa.known_client', { n: c.visits }), noteLine(c.note)] : '');
  }
  name.addEventListener('input', () => drawSuggest(name.value));
  phone.addEventListener('input', () => { drawSuggest(phone.value); showKnown(); });

  fill(body,
    h('h2', null, walkIn ? t('kassa.walk_in_title') : t('manual.title')),
    h('p', { class: 'muted small', style: { margin: 0 } }, walkIn ? t('kassa.walk_in_help') : t('kassa.add_help')),
    masterSel && field(t('kassa.master'), masterSel),
    h('div', { class: 'field' }, h('span', { class: 'label' }, t('kassa.services')), svcBox, totalLine),
    walkIn
      ? field(t('kassa.start_time'), timeInput, t('kassa.start_time_help'))
      : [
          field(t('manual.date'), date),
          h('div', { class: 'field' }, h('span', { class: 'label' }, t('manual.time')), slots, h('div', { style: { marginTop: '8px' } }, otherToggle)),
          otherBox,
        ],
    field(t('manual.client_name'), name),
    suggest,
    field(t('auth.phone'), phone),
    known,
    field(t('manual.note'), note),
    btn,
  );
  const close = modal(body);

  btn.addEventListener('click', () => {
    if (!data) return;
    if (!chosen().length) return toast(t('kassa.pick_service'), 'error');
    const time = useOther ? timeInput.value : slotTime;
    if (!time) return useOther ? timeInput.focus() : toast(t('booking.choose_time'), 'error');
    if (!name.value.trim()) return name.focus();
    busy(btn, async () => {
      try {
        await api.post(`/api/manage/masters/${curMid()}/bookings`, {
          serviceIds: chosen().map((s) => s.id), date: walkIn ? data.today : date.value, time, anyTime: useOther,
          clientName: name.value, clientPhone: phone.value, note: note.value,
        });
      } catch (e) {
        if (e.code === 'slot_taken') loadSlots();
        throw e;
      }
      close();
      toast(t('manual.saved'));
      onDone && onDone();
    });
  });

  loadMaster();
}
