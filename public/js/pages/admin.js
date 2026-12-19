// Панель суперадмина.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { h, field, busy, toast, modal, confirmDialog, promptDialog, Redirect, fmtPrice, fmtPhone, fmtDate, avatar, stars, contactButtons, statusBadge, waLink, addDays, errText } from '../ui.js';
import { state, role, render } from '../app.js';
import { icon } from '../icons.js';
import { resetGoogleConfig } from '../google.js';
import { appUrl, shareDialog } from '../share.js';

export async function adminPage(params) {
  if (!state.me) {
    sessionStorage.setItem('after_login', '/admin');
    throw new Redirect('/login');
  }
  if (role() !== 'admin') throw new Redirect('/');

  const stats = await api.get('/api/admin/stats');
  if (!params.tab) throw new Redirect('/admin/' + (stats.pending ? 'requests' : 'activity'));
  const tab = params.tab;
  const tabs = [
    ['activity', [icon('chart'), ' ', t('admin.tab_activity')]],
    ['requests', t('admin.tab_requests'), stats.pending],
    ['providers', t('admin.tab_providers')],
    ['clients', t('admin.tab_clients')],
    ['bookings', t('admin.tab_bookings')],
    ['reviews', t('admin.tab_reviews')],
    ['settings', [icon('sliders'), ' ', t('admin.tab_settings')]],
  ];

  let content;
  if (tab === 'activity') content = await activityTab();
  else if (tab === 'requests') content = await providersList('pending');
  else if (tab === 'providers') content = await providersTab();
  else if (tab === 'clients') content = await clientsTab();
  else if (tab === 'bookings') content = await bookingsTab();
  else if (tab === 'settings') content = await settingsTab();
  else content = await reviewsTab();

  const stat = (n, label) => h('div', { class: 'stat' }, h('b', null, n), h('span', null, label));
  return h('div', null,
    h('h1', null, icon('shield'), ' ', t('admin.title')),
    h('div', { class: 'stats mini' },
      stat(stats.pending, t('admin.stat_pending')),
      stat(stats.visible_masters, t('admin.stat_masters')),
      stat(stats.clients, t('admin.stat_clients')),
      stat(stats.bookings_today, t('admin.stat_today')),
      stat(stats.bookings_upcoming, t('admin.stat_upcoming')),
    ),
    h('div', { class: 'tabs' },
      tabs.map(([k, label, count]) =>
        h('a', { href: '#/admin/' + k, class: k === tab ? 'on' : '' }, label, count ? h('span', { class: 'count' }, count) : ''),
      ),
    ),
    content,
  );
}

function userStatusBadge(s) {
  const cls = { active: 'ok', pending: 'warn', rejected: 'danger', blocked: 'danger' }[s];
  return h('span', { class: 'badge ' + cls }, t('ustatus.' + s));
}

function actionBtn(label, cls, userId, action, { confirmText, askReason } = {}) {
  const btn = h('button', { class: 'btn small ' + cls }, label);
  btn.addEventListener('click', async () => {
    let body = {};
    if (askReason) {
      const reason = await promptDialog(t('admin.reject_reason'), { placeholder: t('admin.reject_reason_ph'), okText: btn.textContent.trim(), danger: true });
      if (reason === null) return;
      body = { reason };
    } else if (confirmText && !(await confirmDialog(confirmText, { danger: cls.includes('danger'), okText: btn.textContent.trim() }))) return;
    busy(btn, async () => {
      await api.post(`/api/admin/users/${userId}/${action}`, body);
      toast(t('common.done'));
      render();
    });
  });
  return btn;
}

function userActions(u) {
  const out = [];
  if (u.status === 'pending' || u.status === 'rejected') out.push(actionBtn([icon('check'), ' ' + t('admin.approve')], 'primary', u.id, 'approve'));
  if (u.status === 'pending' && u.role !== 'client') out.push(actionBtn([icon('xCircle'), ' ' + t('admin.reject')], 'danger', u.id, 'reject', { askReason: true }));
  if (u.status === 'active') out.push(actionBtn(t('admin.block'), 'danger', u.id, 'block', { confirmText: t('admin.block_confirm', { name: u.name }) }));
  if (u.status === 'blocked') out.push(actionBtn(t('admin.unblock'), '', u.id, 'unblock'));
  out.push(resetPasswordBtn(u));
  return out;
}

/** Сброс пароля: сервер выдаёт временный пароль, админ отправляет его человеку в WhatsApp. */
function resetPasswordBtn(u) {
  const btn = h('button', { class: 'btn small' }, icon('key'), ' ', t('admin.reset_password'));
  btn.addEventListener('click', async () => {
    if (!(await confirmDialog(t('admin.reset_confirm', { name: u.name }), { okText: t('admin.reset_password') }))) return;
    busy(btn, async () => {
      const r = await api.post(`/api/admin/users/${u.id}/reset_password`);
      showTempPassword(r);
    });
  });
  return btn;
}

/**
 * Окно с временным паролем. opts.invite = true — это приглашение нового мастера/салона:
 * в WhatsApp уходит текст приглашения со ссылкой на приложение.
 */
function showTempPassword(r, { invite = false } = {}) {
  const copyBtn = h('button', { class: 'btn' }, icon('copy'), ' ', t('admin.copy'));
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(r.password);
      toast(t('admin.copied'));
    } catch {
      /* старый браузер: пароль и так виден на экране */
    }
  });
  const close = modal(
    h('div', null,
      h('p', { class: 'modal-text' }, icon(invite ? 'mail' : 'key'), ' ', t(invite ? 'admin.invite_title' : 'admin.temp_password_title')),
      h('div', { class: 'small muted' }, r.name, ' · ', fmtPhone(r.phone)),
      h('div', { class: 'temp-password' }, r.password),
      h('p', { class: 'small' }, t(invite ? 'admin.invite_done_text' : 'admin.temp_password_text')),
      h('div', { class: 'stack' },
        h('a', {
          class: 'btn wa', target: '_blank', rel: 'noopener',
          href: waLink(r.phone, invite
            ? t('wa.invite_text', { name: r.name, url: r.url || location.origin, phone: fmtPhone(r.phone), password: r.password })
            : t('wa.temp_password_text', { name: r.name, password: r.password })),
        }, icon('chat'), ' ', t(invite ? 'admin.send_invite' : 'admin.send_wa')),
        copyBtn,
        h('button', { class: 'btn ghost', onclick: () => close() }, t('common.close')),
      ),
    ),
  );
}

async function providersList(status, q = '') {
  const qs = new URLSearchParams();
  if (status) qs.set('status', status);
  if (q) qs.set('q', q);
  const list = await api.get('/api/admin/providers' + (qs.size ? '?' + qs : ''));
  if (!list.length) return h('div', { class: 'card empty' }, status === 'pending' && !q ? t('admin.no_requests') : t('admin.nothing'));
  return h('div', null, q && h('p', { class: 'small muted' }, t('admin.found', { n: list.length })), list.map(providerCard));
}

function providerCard(u) {
  const isSalon = u.role === 'salon';
  return h('div', { class: 'card' },
    h('div', { class: 'list-row' },
      h('span', { style: { fontSize: '1.8rem' } }, isSalon ? icon('home') : icon('scissors')),
      h('div', { class: 'grow' },
        h('div', { class: 'row between' }, nameLink(u.id, isSalon ? u.salon.name || u.name : u.name), userStatusBadge(u.status)),
        h('div', { class: 'small muted' }, t('role.' + u.role), ' · ', fmtPhone(u.phone), ' · ', t('admin.registered'), ' ', fmtDate(u.created_at.slice(0, 10), { weekday: false })),
        u.reject_reason && h('div', { class: 'small', style: { color: 'var(--danger)' } }, t('panel.reason'), ': ', u.reject_reason),
        isSalon && (u.salon.city || u.salon.address) && h('div', { class: 'small muted' }, icon('pin'), ' ', [u.salon.city, u.salon.address].filter(Boolean).join(', ')),
        !isSalon && u.status === 'active' &&
          h('div', { class: 'small' }, u.master.visible ? h('span', { class: 'badge ok' }, t('panel.badge_visible')) : h('span', { class: 'badge warn' }, t('panel.badge_incomplete'))),
        isSalon && u.masters.length > 0 &&
          h('div', { class: 'small', style: { marginTop: '4px' } },
            t('admin.salon_masters'), ': ',
            u.masters.map((m, i) => [i ? ', ' : '', h('a', { href: `#/panel/m/${m.id}/profile` }, m.name), m.visible ? [' ', icon('checkCircle', 'ok')] : '', m.featured ? [' ', icon('crown', 'gold')] : ''])),
        !isSalon && u.master.featured && h('div', { class: 'small' }, h('span', { class: 'feat-badge' }, icon('crown'), ' ', t('feat.badge'))),
        notePreview(u.admin_note),
      ),
    ),
    missingBox(u),
    contactButtons(u.phone, u.phone, t('wa.admin_text', { name: u.name })),
    h('div', { class: 'btn-row' },
      userActions(u),
      h('button', { class: 'btn small', onclick: () => openUserCard(u.id) }, icon('clipboard'), ' ', t('admin.open_card')),
      !isSalon && u.status === 'active' && u.master.visible && featuredBtn(u.master),
      !isSalon && u.status === 'active' && u.master.visible && h('a', { class: 'btn small', href: '#/master/' + u.master.id }, t('admin.open_profile')),
      !isSalon && h('a', { class: 'btn small', href: `#/panel/m/${u.master.id}/${firstMissingTab(u)}` }, icon('edit'), ' ', t(u.missing.length ? 'fill.for_master' : 'panel.edit')),
      isSalon && h('a', { class: 'btn small', href: `#/admin/salon/${u.id}/${u.missing.includes('salon_profile') ? 'salon' : 'masters'}` }, icon('edit'), ' ', t('fill.open_salon')),
      shareLinkBtn(u),
    ),
  );
}

/** Админ сам добавляет мастера или салон (без заявки) и отправляет приглашение. */
function inviteDialog() {
  let role = 'master';
  const cards = h('div', { class: 'choice-cards' });
  const nameLabel = h('label', null, t('reg.master_name'));
  const drawCards = () =>
    cards.replaceChildren(
      ...[['master', icon('scissors'), t('reg.kind_master')], ['salon', icon('home'), t('reg.kind_salon')]].map(([k, ico, title]) =>
        h('button', {
          type: 'button', class: 'choice-card' + (role === k ? ' on' : ''),
          onclick: () => {
            role = k;
            nameLabel.textContent = t(k === 'salon' ? 'reg.salon_name' : 'reg.master_name');
            drawCards();
          },
        }, h('span', { class: 'big' }, ico), h('b', null, title)),
      ),
    );
  drawCards();
  const name = h('input', { maxlength: 80, required: true });
  const phone = h('input', { type: 'tel', inputmode: 'tel', placeholder: '+7 7__ ___ __ __', required: true });
  const btn = h('button', { class: 'btn primary block', type: 'submit' }, t('admin.invite_create'));
  const form = h('form', { class: 'form' },
    h('p', { class: 'modal-text' }, icon('mail'), ' ', t('admin.invite')),
    h('div', { class: 'hint' }, t('admin.invite_text')),
    h('div', { class: 'field' }, cards),
    h('div', { class: 'field' }, nameLabel, name),
    field(t('auth.phone'), phone),
    btn,
    h('button', { class: 'btn ghost block', type: 'button', onclick: () => close() }, t('common.cancel')),
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(btn, async () => {
      const r = await api.post('/api/admin/invite', { role, name: name.value, phone: phone.value });
      close();
      render();
      showTempPassword(r, { invite: true });
    });
  });
  const close = modal(form);
  setTimeout(() => name.focus(), 50);
}

async function providersTab() {
  const filter = sessionStorage.getItem('admin_pfilter') || '';
  const filters = [['', t('admin.filter_all')], ['active', t('ustatus.active')], ['blocked', t('ustatus.blocked')], ['rejected', t('ustatus.rejected')]];
  const search = searchBox('admin_pq', t('admin.search_providers'));
  return h('div', null,
    h('button', { class: 'btn primary block', style: { marginBottom: '12px' }, onclick: () => inviteDialog() }, icon('mail'), ' ', t('admin.invite')),
    h('div', { class: 'toolbar' }, search.el, exportBtn(exportProviders)),
    h('div', { class: 'tabs' },
      filters.map(([k, label]) =>
        h('button', { class: k === filter ? 'on' : '', onclick: () => { sessionStorage.setItem('admin_pfilter', k); render(); } }, label),
      ),
    ),
    await providersList(filter, search.q),
  );
}

async function clientsTab() {
  const search = searchBox('admin_cq', t('admin.search_clients'));
  const q = search.q;
  const list = await api.get('/api/admin/clients' + (q ? '?q=' + encodeURIComponent(q) : ''));
  return h('div', null,
    h('div', { class: 'toolbar' }, search.el, exportBtn(exportClients)),
    q && h('p', { class: 'small muted' }, t('admin.found', { n: list.length })),
    list.length === 0 && h('div', { class: 'card empty' }, t('admin.nothing')),
    list.map((c) =>
      h('div', { class: 'card' },
        h('div', { class: 'list-row' },
          avatar('', c.name, 42),
          h('div', { class: 'grow' },
            h('div', { class: 'row between' }, nameLink(c.id, c.name), userStatusBadge(c.status)),
            h('div', { class: 'small muted' }, fmtPhone(c.phone)),
            h('div', { class: 'small' }, t('admin.client_bookings', { n: c.bookings, c: c.cancelled })),
            notePreview(c.admin_note),
          ),
        ),
        h('div', { class: 'btn-row' },
          userActions({ ...c, role: 'client' }),
          h('button', { class: 'btn small', onclick: () => openUserCard(c.id) }, icon('clipboard'), ' ', t('admin.open_card')),
        ),
      ),
    ),
  );
}

/** Одна запись (в списке записей, в карточке человека, в итогах дня). */
function bookingCard(b, { compact = false } = {}) {
  return h('div', { class: 'card booking-card' + (compact ? ' compact' : '') },
    h('div', { class: 'bc-head' },
      h('div', null, h('b', null, fmtDate(b.date), ' · ', b.start, '–', b.end)),
      statusBadge(b.status),
    ),
    h('div', { class: 'bc-line' },
      icon('scissors'), ' ', h('a', { href: '#/master/' + b.master_id }, b.master_name), ' ', icon('arrowRight', 'muted'), ' ', icon('user'), ' ',
      b.client_id ? nameLink(b.client_id, b.client_name || '—', 'span') : b.client_name || '—',
      b.client_phone && ' (' + fmtPhone(b.client_phone) + ')'),
    h('div', { class: 'bc-line muted' }, `${b.service_name} · ${fmtPrice(b.price)}`),
    b.moved_from && b.status !== 'cancelled' &&
      h('div', { class: 'bc-line moved small' }, icon('clock'), ' ', t('move.master_note', { when: fmtDate(b.moved_from.slice(0, 10)) + ' · ' + b.moved_from.slice(11) })),
    b.status === 'cancelled' && h('div', { class: 'bc-line small', style: { color: 'var(--danger)' } }, t('booking.cancelled_by_' + (b.cancelled_by || 'client')), b.cancel_reason && ': ' + b.cancel_reason),
  );
}

async function bookingsTab() {
  const search = searchBox('admin_bq', t('admin.search_bookings'));
  const f = JSON.parse(sessionStorage.getItem('admin_bf') || '{}');
  const save = (patch) => {
    sessionStorage.setItem('admin_bf', JSON.stringify({ ...f, ...patch }));
    render();
  };
  const qs = new URLSearchParams();
  if (search.q) qs.set('q', search.q);
  if (f.from) qs.set('from', f.from);
  if (f.to) qs.set('to', f.to);
  if (f.status) qs.set('status', f.status);
  const list = await api.get('/api/admin/bookings' + (qs.size ? '?' + qs : ''));
  const fromIn = h('input', { type: 'date', value: f.from || '', onchange: (e) => save({ from: e.target.value }) });
  const toIn = h('input', { type: 'date', value: f.to || '', onchange: (e) => save({ to: e.target.value }) });
  const statuses = [['', t('admin.filter_all')], ['active', t('bstatus.active')], ['done', t('bstatus.done')], ['no_show', t('bstatus.no_show')], ['cancelled', t('bstatus.cancelled')]];
  const filtered = !!(search.q || f.from || f.to || f.status);
  return h('div', null,
    h('div', { class: 'toolbar' }, search.el, exportBtn(() => exportBookings(qs))),
    h('div', { class: 'date-range' },
      h('label', null, h('span', null, t('admin.from')), fromIn),
      h('label', null, h('span', null, t('admin.to')), toIn),
      (f.from || f.to) && h('button', { class: 'btn small ghost', type: 'button', onclick: () => save({ from: '', to: '' }) }, icon('x'), ' ', t('admin.reset_dates')),
    ),
    h('div', { class: 'tabs' },
      statuses.map(([k, label]) => h('button', { class: (f.status || '') === k ? 'on' : '', onclick: () => save({ status: k }) }, label)),
    ),
    filtered && h('p', { class: 'small muted' }, t('admin.found', { n: list.length })),
    list.length ? list.map((b) => bookingCard(b)) : h('div', { class: 'card empty' }, filtered ? t('admin.nothing') : t('panel.no_bookings')),
  );
}

async function reviewsTab() {
  const list = await api.get('/api/admin/reviews');
  if (!list.length) return h('div', { class: 'card empty' }, t('master.no_reviews'));
  return h('div', null,
    list.map((r) => {
      const btn = h('button', { class: 'btn small' + (r.hidden ? ' primary' : ' danger') }, r.hidden ? t('admin.show_review') : t('admin.hide_review'));
      btn.addEventListener('click', () =>
        busy(btn, async () => {
          await api.post(`/api/admin/reviews/${r.id}/hidden`, { hidden: !r.hidden });
          render();
        }),
      );
      return h('div', { class: 'card' + (r.hidden ? ' booking-card dim' : '') },
        h('div', { class: 'row between' }, stars(r.rating), r.hidden ? h('span', { class: 'badge danger' }, t('admin.hidden')) : ''),
        r.text && h('p', { style: { margin: '6px 0', whiteSpace: 'pre-line' } }, r.text),
        h('div', { class: 'small muted' },
          icon('user'), ' ', r.client_name || '—', ' ', icon('arrowRight', 'muted'), ' ', icon('scissors'), ' ', h('a', { href: '#/master/' + r.master_id }, r.master_name), ' · ', fmtDate(r.created_at.slice(0, 10), { weekday: false })),
        h('div', { class: 'btn-row' }, btn),
      );
    }),
  );
}

/** Настройки: объявление на главной и вход через Google (Client ID из Google Cloud). */
async function settingsTab() {
  const s = await api.get('/api/admin/settings');
  return h('div', null, announceCard(s), googleCard(s));
}

function googleCard(s) {
  const idIn = h('input', { value: s.google_client_id, maxlength: 200, placeholder: '1234567890-abc...apps.googleusercontent.com', spellcheck: 'false', autocomplete: 'off' });
  const btn = h('button', { class: 'btn primary', type: 'submit' }, t('common.save'));
  const status = (on) => h('span', { class: 'badge ' + (on ? 'ok' : '') }, t(on ? 'settings.status_on' : 'settings.status_off'));
  const statusBox = h('span', null, status(!!s.google_client_id));
  const form = h('form', { class: 'form' },
    field(t('settings.client_id'), idIn, t('settings.client_id_help')),
    h('div', null, btn),
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(btn, async () => {
      const r = await api.put('/api/admin/settings', { google_client_id: idIn.value });
      idIn.value = r.google_client_id;
      statusBox.replaceChildren(status(!!r.google_client_id));
      resetGoogleConfig();
      toast(t('common.saved'));
    });
  });
  const origins = [...new Set([location.origin, 'http://localhost:' + (location.port || '80')])];
  return h('div', { class: 'card' },
    h('div', { class: 'row between' }, h('h2', { style: { margin: 0 } }, t('settings.google_title')), statusBox),
    h('p', { class: 'muted' }, t('settings.google_help')),
    form,
    h('p', { class: 'small', style: { marginTop: '14px' } }, t('settings.origin')),
    h('div', { class: 'stack' }, origins.map((o) => h('code', { class: 'origin-code' }, o))),
    h('div', { class: 'hint', style: { marginTop: '12px' } }, t('settings.local_note')),
  );
}

function announceCard(s) {
  const text = h('textarea', { rows: 3, maxlength: 300, placeholder: t('announce.ph') }, s.announce_text);
  const on = h('input', { type: 'checkbox', checked: s.announce_on });
  const btn = h('button', { class: 'btn primary', type: 'submit' }, t('common.save'));
  const status = (v) => h('span', { class: 'badge ' + (v ? 'ok' : '') }, t(v ? 'announce.status_on' : 'announce.status_off'));
  const statusBox = h('span', null, status(s.announce_on));
  const previewText = h('p', null, s.announce_text);
  const preview = h('div', { class: 'announce', hidden: !s.announce_text.trim() }, h('span', { class: 'a-ico' }, icon('megaphone')), previewText);
  text.addEventListener('input', () => {
    preview.hidden = !text.value.trim();
    previewText.textContent = text.value;
  });
  const form = h('form', { class: 'form' },
    field(t('announce.text'), text, t('announce.help')),
    h('label', { class: 'check-row' }, on, h('span', null, t('announce.on'))),
    h('div', { class: 'small muted' }, t('announce.preview')),
    preview,
    h('div', null, btn),
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(btn, async () => {
      const r = await api.put('/api/admin/settings', { announce_text: text.value, announce_on: on.checked });
      statusBox.replaceChildren(status(r.announce_on));
      toast(t('common.saved'));
    });
  });
  return h('div', { class: 'card' },
    h('div', { class: 'row between' }, h('h2', { style: { margin: 0 } }, icon('megaphone', 'gold'), ' ', t('announce.title')), statusBox),
    form,
  );
}

// ================= Общие помощники админки =================

/** Поле поиска: текст хранится до закрытия вкладки, список обновляется через 0,4 сек после ввода. */
function searchBox(key, placeholder) {
  const q = sessionStorage.getItem(key) || '';
  const input = h('input', { type: 'search', value: q, placeholder, enterkeyhint: 'search', autocomplete: 'off' });
  let timer;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      sessionStorage.setItem(key, input.value.trim());
      render();
    }, 400);
  });
  if (q) {
    setTimeout(() => {
      if (!input.isConnected) return;
      input.focus();
      input.setSelectionRange(q.length, q.length);
    }, 0);
  }
  return { q: q.toLowerCase(), el: h('div', { class: 'search-box' }, icon('search'), input) };
}

/** Имя, по которому открывается карточка человека. */
function nameLink(userId, name, tag = 'b') {
  return h('button', { type: 'button', class: 'name-link' + (tag === 'b' ? ' strong' : ''), onclick: () => openUserCard(userId) }, name);
}

function notePreview(note) {
  return note && h('div', { class: 'note-preview' }, icon('note'), ' ', note);
}

/** Кнопка «Рекомендуем» для мастера: меняется сразу, без перезагрузки списка. */
function featuredBtn(m, { onChange } = {}) {
  let on = !!m.featured;
  const btn = h('button', { class: 'btn small', type: 'button' });
  const draw = () => {
    btn.className = 'btn small' + (on ? ' gold-on' : '');
    btn.replaceChildren(icon('crown'), ' ', t(on ? 'feat.off' : 'feat.on'));
  };
  draw();
  btn.addEventListener('click', () =>
    busy(btn, async () => {
      await api.post(`/api/admin/masters/${m.id}/featured`, { on: !on });
      on = !on;
      m.featured = on;
      toast(t(on ? 'feat.done_on' : 'feat.done_off'));
      onChange?.(on);
    }).then(draw, draw),
  );
  return btn;
}

// ---------- Выгрузка в Excel (CSV с «;» — так Excel на русском открывает файл сразу по столбцам) ----------
function exportBtn(fn) {
  const btn = h('button', { class: 'btn small', type: 'button', title: t('admin.export') }, icon('download'), ' Excel');
  btn.addEventListener('click', () =>
    busy(btn, async () => {
      await fn();
      toast(t('admin.exported'));
    }),
  );
  return btn;
}

function downloadCsv(name, header, rows) {
  const esc = (v) => {
    let s = String(v ?? '');
    // Защита: Excel не должен принять текст за формулу.
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[;"\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const text = '\ufeff' + [header, ...rows].map((r) => r.map(esc).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = h('a', { href: url, download: `taraq-${name}-${new Date().toISOString().slice(0, 10)}.csv` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
// Телефон без «+» в начале: Excel покажет его как текст, а не как число или формулу.
const csvPhone = (p) => (p ? fmtPhone(p).replace(/^\+/, '') : '');
const csvDate = (s) => (s ? String(s).slice(0, 10) : '');

async function exportClients() {
  const list = await api.get('/api/admin/clients');
  downloadCsv('clients',
    [t('csv.name'), t('csv.phone'), t('csv.status'), t('csv.registered'), t('csv.bookings'), t('csv.cancelled'), t('csv.note')],
    list.map((c) => [c.name, csvPhone(c.phone), t('ustatus.' + c.status), csvDate(c.created_at), c.bookings, c.cancelled, c.admin_note]));
}

async function exportProviders() {
  const list = await api.get('/api/admin/providers');
  downloadCsv('masters',
    [t('csv.name'), t('csv.role'), t('csv.phone'), t('csv.status'), t('csv.city'), t('csv.address'), t('csv.salon_masters'), t('csv.registered'), t('csv.note')],
    list.map((u) => [
      u.role === 'salon' ? u.salon.name || u.name : u.name,
      t('role.' + u.role), csvPhone(u.phone), t('ustatus.' + u.status),
      u.role === 'salon' ? u.salon.city : u.master.city || '',
      u.role === 'salon' ? u.salon.address : u.master.address || '',
      u.role === 'salon' ? u.masters.map((m) => m.name).join(', ') : '',
      csvDate(u.created_at), u.admin_note,
    ]));
}

async function exportBookings(qs) {
  const p = new URLSearchParams(qs);
  p.set('full', '1');
  const list = await api.get('/api/admin/bookings?' + p);
  downloadCsv('bookings',
    [t('csv.date'), t('csv.time'), t('csv.master'), t('csv.client'), t('csv.phone'), t('csv.service'), t('csv.price'), t('csv.status')],
    list.map((b) => [b.date, b.start + '–' + b.end, b.master_name, b.client_name, csvPhone(b.client_phone), b.service_name, b.price, t('bstatus.' + b.status)]));
}

// ================= Карточка человека =================
export async function openUserCard(id) {
  let d;
  try {
    d = await api.get('/api/admin/user/' + id);
  } catch (e) {
    toast(errText(e), 'error');
    return;
  }
  const u = d.user;
  const isClient = u.role === 'client';
  const s = d.summary;
  const stat = (n, label) => h('div', { class: 'stat' }, h('b', null, n), h('span', null, label));

  const note = h('textarea', { rows: 3, maxlength: 1000, placeholder: t('admin.note_ph') }, u.admin_note);
  const noteBtn = h('button', { class: 'btn small primary', type: 'submit' }, t('common.save'));
  const noteForm = h('form', { class: 'form note-form' }, field([icon('note'), ' ', t('admin.note')], note), h('div', null, noteBtn));
  noteForm.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(noteBtn, async () => {
      await api.post(`/api/admin/user/${u.id}/note`, { note: note.value });
      toast(t('admin.note_saved'));
      render();
    });
  });

  const SHOW = 20;
  const historyBox = h('div');
  const drawHistory = (all) => {
    const list = all ? d.bookings : d.bookings.slice(0, SHOW);
    historyBox.replaceChildren(
      ...list.map((b) => bookingCard(b, { compact: true })),
      !all && d.bookings.length > SHOW
        ? h('button', { class: 'btn block ghost', type: 'button', onclick: () => drawHistory(true) }, t('admin.show_all', { n: d.bookings.length }))
        : '',
    );
  };
  drawHistory(false);

  const close = modal(
    h('div', { class: 'user-card' },
      h('div', { class: 'list-row' },
        avatar('', u.name, 56),
        h('div', { class: 'grow' },
          h('div', { class: 'row between' }, h('b', { class: 'uc-name' }, u.name), userStatusBadge(u.status)),
          h('div', { class: 'small muted' }, t('role.' + u.role), ' · ', fmtPhone(u.phone)),
          u.role === 'salon' && u.owner_name !== u.name && h('div', { class: 'small muted' }, t('admin.owner'), ': ', u.owner_name),
          h('div', { class: 'small muted' }, t('admin.since', { date: fmtDate(u.created_at.slice(0, 10), { weekday: false }) })),
          (u.email || u.google) && h('div', { class: 'small muted' }, icon('mail'), ' ', u.email || 'Google'),
        ),
      ),
      contactButtons(u.phone, u.phone, t('wa.admin_text', { name: u.name })),
      h('div', { class: 'stats mini' },
        stat(s.total, t('admin.s_total')),
        stat(s.upcoming, t('admin.s_upcoming')),
        stat(s.done, t('admin.s_done')),
        stat(s.no_show, t('admin.s_no_show')),
        stat(s.cancelled, t('admin.s_cancelled')),
        !isClient && stat(fmtPrice(s.revenue), t('admin.s_revenue')),
        !isClient && s.rating != null && stat([icon('star', 'gold'), ' ', String(s.rating)], t('admin.s_rating')),
      ),
      noteForm,
      d.masters.length > 0 &&
        h('div', null,
          h('h3', null, t(u.role === 'salon' ? 'admin.salon_masters' : 'feat.title')),
          h('div', { class: 'small muted', style: { marginBottom: '8px' } }, t('feat.hint')),
          d.masters.map((m) =>
            h('div', { class: 'row between stat-line' },
              h('a', { href: '#/master/' + m.id }, icon('scissors'), ' ', m.name),
              m.visible ? featuredBtn(m, { onChange: () => render() }) : h('span', { class: 'badge warn' }, t('panel.badge_incomplete')),
            ),
          ),
        ),
      h('h3', null, t('admin.history')),
      d.bookings.length ? historyBox : h('div', { class: 'card empty' }, t('admin.no_history')),
      d.reviews.length > 0 &&
        h('div', null,
          h('h3', null, t(isClient ? 'admin.reviews_written' : 'admin.reviews_got')),
          d.reviews.map((r) =>
            h('div', { class: 'card compact' },
              h('div', { class: 'row between' }, stars(r.rating), h('span', { class: 'small muted' }, fmtDate(r.created_at.slice(0, 10), { weekday: false }))),
              r.text && h('p', { style: { margin: '6px 0', whiteSpace: 'pre-line' } }, r.text),
              h('div', { class: 'small muted' }, isClient ? [icon('scissors'), ' ', r.master_name] : [icon('user'), ' ', r.client_name || '—', ' ', icon('arrowRight', 'muted'), ' ', r.master_name]),
            ),
          ),
        ),
      h('button', { class: 'btn ghost block', type: 'button', style: { marginTop: '12px' }, onclick: () => close() }, t('common.close')),
    ),
  );
}

// ================= Обзор: график активности =================
const PRESETS = [['7', 7], ['30', 30], ['90', 90]];

async function activityTab() {
  const today = (await api.get('/api/time')).date;
  const saved = JSON.parse(sessionStorage.getItem('admin_act') || '{}');
  const preset = saved.preset ?? '30';
  let from = saved.from;
  let to = saved.to;
  if (preset === 'month') {
    from = today.slice(0, 8) + '01';
    to = today;
  } else if (preset !== 'custom') {
    const n = PRESETS.find(([k]) => k === preset)?.[1] || 30;
    to = today;
    from = addDays(today, -(n - 1));
  }
  const setPeriod = (p) => {
    sessionStorage.setItem('admin_act', JSON.stringify(p));
    sessionStorage.removeItem('admin_day');
    render();
  };
  const a = await api.get(`/api/admin/activity?from=${from}&to=${to}`);
  const metric = sessionStorage.getItem('admin_metric') || 'bookings';
  const T = a.totals;
  const stat = (n, label) => h('div', { class: 'stat' }, h('b', null, n), h('span', null, label));

  const fromIn = h('input', { type: 'date', value: a.from });
  const toIn = h('input', { type: 'date', value: a.to });
  const applyBtn = h('button', { class: 'btn small primary', type: 'submit' }, t('admin.show'));
  const rangeForm = h('form', { class: 'date-range' },
    h('label', null, h('span', null, t('admin.from')), fromIn),
    h('label', null, h('span', null, t('admin.to')), toIn),
    applyBtn,
  );
  rangeForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!fromIn.value || !toIn.value) return toast(t('admin.pick_dates'), 'error');
    setPeriod({ preset: 'custom', from: fromIn.value, to: toIn.value });
  });

  const metrics = [['bookings', t('admin.m_bookings')], ['new_clients', t('admin.m_clients')], ['revenue', t('admin.m_revenue')]];
  const value = (d) => (metric === 'new_clients' ? d.new_clients : metric === 'revenue' ? d.revenue : d.bookings);
  const show = (v) => (metric === 'revenue' ? fmtPrice(v) : String(v));
  const max = Math.max(1, ...a.days.map(value));
  const many = a.days.length > 31;

  const dayBox = h('div');
  let selected = sessionStorage.getItem('admin_day');
  if (!a.days.some((d) => d.date === selected)) selected = a.days.some((d) => d.date === today) ? today : a.to;
  const cols = new Map();
  const select = (date) => {
    selected = date;
    sessionStorage.setItem('admin_day', date);
    for (const [k, el] of cols) el.classList.toggle('sel', k === date);
    loadDay(dayBox, date);
  };
  const chart = h('div', { class: 'chart' + (many ? ' many' : '') },
    a.days.map((d) => {
      const v = value(d);
      const day = Number(d.date.slice(8));
      // Подписи: до 14 дней — каждый день; дальше — 1-е, 5-е, 10-е … 25-е число и сегодня, чтобы цифры не слипались.
      const label = many
        ? day === 1 || d.date === a.from ? fmtDate(d.date, { weekday: false }) : ''
        : a.days.length <= 14 || day === 1 || (day % 5 === 0 && day <= 25) || d.date === today ? String(day) : '';
      const col = h('button', {
        type: 'button',
        class: 'col' + (d.date === today ? ' today' : '') + (v ? '' : ' zero'),
        title: fmtDate(d.date) + ': ' + show(v),
        'aria-label': fmtDate(d.date) + ': ' + show(v),
        onclick: () => select(d.date),
      },
        h('span', { class: 'v' }, v && !many ? (metric === 'revenue' ? shortMoney(v) : String(v)) : ''),
        h('span', { class: 'fill', style: { height: Math.max(v ? 6 : 2, Math.round((v / max) * 100)) + '%' } }),
        h('small', null, label),
      );
      cols.set(d.date, col);
      return col;
    }),
  );
  select(selected);
  // Длинный период: сразу показать конец графика (последние дни).
  if (many) setTimeout(() => (chart.scrollLeft = chart.scrollWidth), 0);

  return h('div', null,
    h('div', { class: 'tabs seg4' },
      [['7', t('admin.period_7')], ['30', t('admin.period_30')], ['90', t('admin.period_90')], ['month', t('admin.period_month')]].map(([k, label]) =>
        h('button', { class: k === preset ? 'on' : '', onclick: () => setPeriod({ preset: k }) }, label),
      ),
    ),
    rangeForm,
    h('p', { class: 'small muted', style: { marginTop: 0 } }, fmtDate(a.from, { weekday: false }), ' – ', fmtDate(a.to, { weekday: false })),
    h('div', { class: 'stats' },
      stat(T.bookings, t('admin.t_bookings')),
      stat(fmtPrice(T.revenue), t('admin.t_revenue')),
      stat(T.new_clients, t('admin.t_new_clients')),
      stat(T.new_providers, t('admin.t_new_providers')),
      stat(T.cancelled, t('admin.t_cancelled')),
      stat(T.reviews, t('admin.t_reviews')),
    ),
    h('div', { class: 'card' },
      h('div', { class: 'tabs seg' },
        metrics.map(([k, label]) =>
          h('button', { class: k === metric ? 'on' : '', onclick: () => { sessionStorage.setItem('admin_metric', k); render(); } }, label),
        ),
      ),
      chart,
      h('div', { class: 'small muted', style: { marginTop: '8px' } }, t('admin.chart_hint')),
    ),
    dayBox,
    a.top_masters.length > 0 &&
      h('div', { class: 'card' },
        h('h2', null, icon('crown', 'gold'), ' ', t('admin.top_masters')),
        a.top_masters.map((m, i) =>
          h('div', { class: 'row between stat-line' },
            h('a', { href: '#/master/' + m.id }, h('b', { class: 'gold-num' }, i + 1 + '. '), m.name),
            h('span', null, t('admin.n_bookings', { n: m.count }), ' · ', h('b', null, fmtPrice(m.revenue))),
          ),
        ),
      ),
  );
}

function shortMoney(n) {
  if (n >= 1_000_000) return Math.round(n / 100_000) / 10 + 'M';
  if (n >= 1000) return Math.round(n / 1000) + 'k';
  return String(n);
}

/** Что было в выбранный день. Если за это время выбрали другой день — старый ответ не показываем. */
async function loadDay(box, date) {
  box.dataset.date = date;
  box.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'loading' })));
  let d;
  try {
    d = await api.get('/api/admin/day?date=' + date);
  } catch (e) {
    if (box.dataset.date === date) box.replaceChildren(h('div', { class: 'card error-box' }, errText(e)));
    return;
  }
  if (box.dataset.date !== date) return;
  const empty = !d.bookings.length && !d.new_users.length && !d.reviews.length;
  box.replaceChildren(
    h('div', { class: 'card day-card' },
      h('h2', null, icon('calendar', 'gold'), ' ', t('admin.day_title', { date: fmtDate(date) })),
      empty && h('p', { class: 'muted' }, t('admin.day_empty')),
      d.bookings.length > 0 && [
        h('h3', null, t('admin.day_bookings'), ' · ', String(d.bookings.length)),
        d.bookings.map((b) => bookingCard(b, { compact: true })),
      ],
      d.new_users.length > 0 && [
        h('h3', null, t('admin.day_new_users'), ' · ', String(d.new_users.length)),
        d.new_users.map((u) =>
          h('div', { class: 'row between stat-line' },
            h('span', null, icon(u.role === 'client' ? 'user' : u.role === 'salon' ? 'home' : 'scissors'), ' ', nameLink(u.id, u.name, 'span')),
            h('span', { class: 'small muted' }, t('role.' + u.role), ' · ', fmtPhone(u.phone)),
          ),
        ),
      ],
      d.reviews.length > 0 && [
        h('h3', null, t('admin.day_reviews'), ' · ', String(d.reviews.length)),
        d.reviews.map((r) =>
          h('div', { class: 'stat-line' },
            h('div', { class: 'row between' }, stars(r.rating), h('span', { class: 'small muted' }, r.master_name)),
            r.text && h('div', { class: 'small', style: { whiteSpace: 'pre-line' } }, r.text),
          ),
        ),
      ],
    ),
  );
}

// ================= Чего не хватает мастеру / салону =================
const MISSING_KEYS = {
  profile: 'fill.m_profile',
  services: 'fill.m_services',
  schedule: 'fill.m_schedule',
  hidden: 'fill.m_hidden',
  salon_profile: 'fill.s_profile',
  no_masters: 'fill.s_no_masters',
  masters_incomplete: 'fill.s_masters_incomplete',
};

function firstMissingTab(u) {
  if (u.missing.includes('profile')) return 'profile';
  if (u.missing.includes('services')) return 'services';
  if (u.missing.includes('schedule')) return 'schedule';
  return 'profile';
}

/** «Клиенты не видят: не хватает …» + напоминание в WhatsApp с готовым текстом. */
function missingBox(u) {
  if (!u.missing?.length || u.status === 'rejected' || u.status === 'blocked') return '';
  const items = u.missing.map((k) => t(MISSING_KEYS[k]));
  const remind = h('a', { class: 'btn small wa', target: '_blank', rel: 'noopener', href: '#' }, icon('chat'), ' ', t('fill.remind'));
  // Ссылка на приложение — адрес, который откроется у мастера (не localhost).
  appUrl().then((app) => {
    remind.setAttribute('href', waLink(u.phone, t('wa.fill_text', { name: u.name, items: items.map((x) => '• ' + x).join('\n'), url: app.url })));
  });
  return h('div', { class: 'missing-box' },
    h('div', null, icon('eye'), ' ', h('b', null, t(u.status === 'pending' ? 'fill.after_approve' : 'fill.not_visible'))),
    h('ul', null, items.map((x) => h('li', null, x))),
    u.role === 'salon' && !u.missing.includes('salon_profile') && u.missing.includes('no_masters') && h('div', { class: 'small muted' }, t('fill.salon_phone_only')),
    h('div', { class: 'btn-row' }, remind),
  );
}

/** «Ссылка и QR-код» — только когда клиенты уже могут открыть страницу. */
function shareLinkBtn(u) {
  if (u.status !== 'active') return '';
  const isSalon = u.role === 'salon';
  if (!isSalon && !u.master.visible) return '';
  if (isSalon && u.missing.includes('salon_profile')) return '';
  const name = isSalon ? u.salon.name || u.name : u.name;
  return h('button', {
    class: 'btn small', type: 'button',
    onclick: () => shareDialog(isSalon
      ? { path: '/masters?salon=' + u.salon.id, title: name, subtitle: [u.salon.city, u.salon.address].filter(Boolean).join(', '), text: t('share.salon_text', { name }), fileName: 'taraq-salon-' + u.salon.id }
      : { path: '/master/' + u.master.id, title: name, subtitle: u.master.city || t('share.book_online'), text: t('share.master_text', { name }), fileName: 'taraq-' + u.master.id }),
  }, icon('qr'), ' QR');
}
