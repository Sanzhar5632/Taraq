// Кабинет мастера и салона.
import { api } from '../api.js';
import { t, tList } from '../i18n.js';
import {
  h, field, busy, toast, modal, confirmDialog, promptDialog, Redirect, errText, fmtPrice, fmtPhone, fmtDate, relDay, addDays, clock,
  avatar, stars, contactButtons, statusBadge, resizeImage, openViewer, waLink, telLink, backButton,
} from '../ui.js';
import { state, go, role, render, logout } from '../app.js';
import { icon } from '../icons.js';
import { shareDialog } from '../share.js';
import { kassaView, bookingDialog, payDialog, methodName, noteLine, noShowLine } from './kassa.js';
import { markSeen, pendingEvents, eventText, soundOn, setSound, chime } from '../pulse.js';

const CITIES = ['Шымкент', 'Сайрам', 'Аксукент', 'Ленгер', 'Туркестан', 'Кентау', 'Арысь', 'Сарыагаш'];
const DURATIONS = [10, 15, 20, 30, 40, 45, 60, 75, 90, 120, 150, 180, 240];


function requireProviderRole() {
  if (!state.me) {
    sessionStorage.setItem('after_login', '/panel');
    throw new Redirect('/login');
  }
  const r = role();
  if (r === 'admin') throw new Redirect('/admin');
  if (r === 'client') throw new Redirect('/masters');
}

// ================= Главная кабинета =================
export async function panelPage(params) {
  requireProviderRole();
  const p = await api.get('/api/panel');
  if (p.status !== 'active') return statusScreen(p);

  if (p.kind === 'master') {
    return masterWorkspace(p.master.id, params.tab || 'bookings', { base: '/panel', own: true });
  }

  return salonPanel(p, params.tab || 'bookings', { base: '/panel', qs: '' });
}

/** Админ открывает кабинет салона, чтобы заполнить его за владельца. */
export async function adminSalonPage(params) {
  if (!state.me) throw new Redirect('/login');
  if (role() !== 'admin') throw new Redirect('/');
  const qs = '?salon=' + Number(params.uid);
  const p = await api.get('/api/panel' + qs);
  return salonPanel(p, params.tab || 'masters', { base: '/admin/salon/' + params.uid, qs, back: '/admin/providers' });
}

function salonPanel(p, tab, { base, qs, back }) {
  const tabs = [
    ['bookings', [icon('calendar'), ' ' + t('panel.tab_bookings')]],
    ['kassa', [icon('wallet'), ' ' + t('panel.tab_kassa')]],
    ['masters', [icon('scissors'), ' ' + t('panel.tab_masters')]],
    ['salon', [icon('home'), ' ' + t('panel.tab_salon')]],
    ['stats', [icon('chart'), ' ' + t('panel.tab_stats')]],
  ];
  // У админа нет «своих» записей и статистики салона — только заполнение.
  const shownTabs = p.by_admin ? tabs.filter(([k]) => k === 'masters' || k === 'salon') : tabs;
  let content;
  if (tab === 'stats' && !p.by_admin) content = statsView('all');
  else if (tab === 'kassa' && !p.by_admin) content = p.masters.length ? kassaView({ mid: 'all', masters: p.masters }) : h('div', { class: 'card empty' }, t('kassa.no_masters'));
  else if (tab === 'salon') content = salonForm(p.salon, qs);
  else if (tab === 'masters' || p.by_admin) content = salonMasters(p, qs);
  else content = bookingsView('all', { showMaster: true });

  const visible = p.masters.some((m) => m.visible);
  // Пошагово: что ещё нужно, чтобы клиенты могли записываться онлайн.
  const step = (ok, label, k) => h('li', null, ok ? icon('checkCircle', 'ok') : icon('square', 'muted'), ' ', ok ? label : h('a', { href: '#' + base + '/' + k }, label));
  const setup = !visible &&
    h('div', { class: 'banner warn' },
      h('b', null, t('salon_setup.title')),
      h('ul', { class: 'checklist' },
        step(p.salon_complete, t('salon_setup.step_salon'), 'salon'),
        step(p.masters.length > 0, t('salon_setup.step_add'), 'masters'),
        step(visible, t('salon_setup.step_fill'), 'masters'),
      ),
      p.salon_complete && h('div', { class: 'small' }, t('salon_setup.phone_only')),
    );
  const shareBtn = p.salon_complete &&
    h('button', {
      class: 'btn small', type: 'button',
      onclick: () => shareDialog({
        path: '/masters?salon=' + p.salon.id,
        title: p.salon.name,
        subtitle: [p.salon.city, p.salon.address].filter(Boolean).join(', '),
        text: t('share.salon_text', { name: p.salon.name }),
        fileName: 'taraq-salon-' + p.salon.id,
      }),
    }, icon('qr'), ' ', t('share.link_qr'));

  return h('div', null,
    back && backButton(back),
    h('div', { class: 'row between', style: { marginBottom: '8px' } },
      h('h1', { style: { margin: 0 } }, p.salon.name || t('panel.my_salon')),
      shareBtn,
    ),
    p.by_admin && h('div', { class: 'hint' }, icon('shield'), ' ', t('salon_setup.admin_mode')),
    setup,
    h('div', { class: 'tabs' }, shownTabs.map(([k, label]) => h('a', { href: '#' + base + '/' + k, class: k === tab ? 'on' : '', 'data-pulse': (k === 'bookings' && !p.by_admin) || null }, label))),
    content,
  );
}

function statusScreen(p) {
  const box = h('div', { class: 'card center' });
  if (p.status === 'pending') {
    box.append(
      h('div', { class: 'status-big warn' }, icon('hourglass')),
      h('h2', null, t('panel.pending_title')),
      h('p', { class: 'muted' }, t('panel.pending_text')),
      h('button', { class: 'btn primary', onclick: () => render() }, t('panel.check_again')),
    );
  } else if (p.status === 'rejected') {
    const btn = h('button', { class: 'btn primary' }, t('panel.reapply'));
    btn.addEventListener('click', () =>
      busy(btn, async () => {
        state.me = await api.post('/api/me/reapply');
        toast(t('panel.reapplied'));
        render();
      }),
    );
    box.append(
      h('div', { class: 'status-big danger' }, icon('xCircle')),
      h('h2', null, t('panel.rejected_title')),
      p.reject_reason && h('p', null, t('panel.reason'), ': ', h('b', null, p.reject_reason)),
      h('p', { class: 'muted' }, t('panel.rejected_text')),
      btn,
    );
  } else {
    box.append(h('div', { class: 'status-big danger' }, icon('ban')), h('h2', null, t('panel.blocked_title')), h('p', { class: 'muted' }, t('panel.blocked_text')));
  }
  return h('div', null, box, h('button', { class: 'btn ghost block', onclick: () => logout() }, t('account.logout')));
}

// ================= Страница мастера салона (или для админа) =================
export async function panelMasterPage(params) {
  if (!state.me) throw new Redirect('/login');
  const r = role();
  if (r !== 'salon' && r !== 'admin') throw new Redirect('/panel');
  return masterWorkspace(Number(params.mid), params.tab || 'bookings', {
    base: '/panel/m/' + params.mid,
    back: r === 'admin' ? '/admin/providers' : '/panel/masters',
  });
}

async function masterWorkspace(mid, tab, { base, own, back }) {
  const data = await api.get('/api/manage/masters/' + mid);
  const m = data.master;
  const c = data.checklist;
  const tabs = [
    ['bookings', [icon('calendar'), ' ' + t('panel.tab_bookings')]],
    ['kassa', [icon('wallet'), ' ' + t('panel.tab_kassa')]],
    ['profile', [icon('user'), ' ' + t('panel.tab_profile')]],
    ['services', [icon('scissors'), ' ' + t('panel.tab_services')]],
    ['schedule', [icon('clock'), ' ' + t('panel.tab_schedule')]],
    ['stats', [icon('chart'), ' ' + t('panel.tab_stats')]],
  ];
  const link = (k) => '#' + base + '/' + k;

  let content;
  if (tab === 'stats') content = statsView(mid);
  else if (tab === 'kassa') content = kassaView({ mid });
  else if (tab === 'profile') content = profileForm(data);
  else if (tab === 'services') content = servicesEditor(data);
  else if (tab === 'schedule') content = scheduleEditor(data);
  else content = bookingsView(mid, { data });

  const check = (ok, label, k) => h('li', null, ok ? icon('checkCircle', 'ok') : icon('square', 'muted'), ' ', ok ? label : h('a', { href: link(k) }, label));
  let banner;
  if (!m.active) {
    banner = h('div', { class: 'banner warn' }, t('panel.hidden_text'), ' ', activeToggle(mid, true));
  } else if (!data.visible) {
    banner = h('div', { class: 'banner warn' },
      h('b', null, t('panel.not_visible_title')),
      h('ul', { class: 'checklist' },
        check(c.profile, t('panel.check_profile'), 'profile'),
        check(c.services, t('panel.check_services'), 'services'),
        check(c.schedule, t('panel.check_schedule'), 'schedule'),
      ),
    );
  } else {
    banner = h('div', { class: 'banner ok row between' },
      h('span', null, icon('check'), ' ', t('panel.visible_text')),
      h('span', { class: 'row' },
        h('a', { href: '#/master/' + mid }, t('panel.view_as_client')),
        h('button', {
          class: 'btn small primary', type: 'button',
          onclick: () => shareDialog({
            path: '/master/' + mid,
            title: m.name,
            subtitle: [m.salon_name, m.city].filter(Boolean).join(' · ') || t('share.book_online'),
            text: t('share.master_text', { name: m.name }),
            fileName: 'taraq-' + mid,
          }),
        }, icon('qr'), ' ', t('share.link_qr')),
        activeToggle(mid, false),
      ),
    );
  }

  return h('div', null,
    back && backButton(back),
    h('div', { class: 'row', style: { marginBottom: '12px' } },
      avatar(m.photo, m.name, 48),
      h('div', null, h('h1', { style: { margin: 0 } }, m.name || t('panel.no_name')), m.salon_name && h('div', { class: 'muted small' }, icon('home'), ' ' + m.salon_name)),
    ),
    banner,
    h('div', { class: 'tabs' }, tabs.map(([k, label]) => h('a', { href: link(k), class: k === tab ? 'on' : '', 'data-pulse': k === 'bookings' || null }, label))),
    content,
  );
}

function activeToggle(mid, makeActive) {
  const btn = h('button', { class: 'btn small' + (makeActive ? ' primary' : '') }, makeActive ? t('panel.show_again') : t('panel.hide'));
  btn.addEventListener('click', async () => {
    if (!makeActive && !(await confirmDialog(t('panel.hide_confirm')))) return;
    busy(btn, async () => {
      await api.post(`/api/manage/masters/${mid}/active`, { active: makeActive });
      render();
    });
  });
  return btn;
}

// ================= Профиль мастера =================
function photoEditor(photo, name, url) {
  const box = h('div', { class: 'photo-edit' });
  const fileIn = h('input', { type: 'file', accept: 'image/*' });
  const label = h('label', { class: 'btn small' }, icon('camera'), ' ', photo ? t('profile.change_photo') : t('profile.add_photo'), fileIn);
  const draw = (p) => box.replaceChildren(avatar(p, name, 72), label);
  fileIn.addEventListener('change', async () => {
    const f = fileIn.files[0];
    if (!f) return;
    await busy(null, async () => {
      const dataUrl = await resizeImage(f);
      const r = await api.post(url, { dataUrl });
      draw(r.photo);
      toast(t('profile.photo_saved'));
    });
    fileIn.value = '';
  });
  draw(photo);
  return box;
}

function cityInput(value, placeholder) {
  const id = 'cities-' + Math.random().toString(36).slice(2);
  return [
    h('input', { value: value || '', list: id, maxlength: 60, placeholder: placeholder || '' }),
    h('datalist', { id }, CITIES.map((c) => h('option', { value: c }))),
  ];
}

function profileForm(data) {
  const m = data.master;
  const sd = data.salon_defaults;
  const ph = (v) => (sd && v ? t('profile.from_salon', { v }) : '');
  const name = h('input', { value: m.name, maxlength: 80, required: true });
  const phone = h('input', { type: 'tel', value: m.phone ? fmtPhone(m.phone) : '', placeholder: ph(sd?.phone && fmtPhone(sd.phone)) || '+7 7__ ___ __ __' });
  const wa = h('input', { type: 'tel', value: m.whatsapp ? fmtPhone(m.whatsapp) : '', placeholder: t('profile.wa_ph') });
  const [city, cityList] = cityInput(m.city, ph(sd?.city));
  const address = h('input', { value: m.address, maxlength: 200, placeholder: ph(sd?.address) || t('profile.address_ph') });
  const mapUrl = h('input', { type: 'url', value: m.map_url, maxlength: 500, placeholder: 'https://2gis.kz/...' });
  const gender = h('select', null, ['all', 'men', 'women'].map((g) => h('option', { value: g, selected: m.gender === g }, t('gender.serves_' + g))));
  const desc = h('textarea', { rows: 4, maxlength: 1000, placeholder: t('profile.desc_ph') }, m.description);
  desc.value = m.description;
  const btn = h('button', { class: 'btn primary block', type: 'submit' }, t('common.save'));

  const form = h('form', { class: 'form' },
    sd && h('div', { class: 'hint' }, t('profile.salon_hint')),
    field(t('profile.name'), name),
    field(t('auth.phone'), phone, t('profile.phone_help')),
    field('WhatsApp', wa, t('profile.wa_help')),
    h('div', { class: 'field' }, h('label', null, t('profile.city')), city, cityList),
    field(t('profile.address'), address, t('profile.address_help')),
    field(t('profile.map'), mapUrl, t('profile.map_help')),
    field(t('profile.serves'), gender),
    field(t('profile.about'), desc),
    btn,
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(btn, async () => {
      await api.put('/api/manage/masters/' + m.id, {
        name: name.value, phone: phone.value, whatsapp: wa.value, city: city.value, address: address.value,
        map_url: mapUrl.value, gender: gender.value, description: desc.value,
      });
      toast(t('common.saved'));
      render();
    });
  });
  return h('div', null,
    h('div', { class: 'card' }, photoEditor(m.photo, m.name, `/api/manage/masters/${m.id}/photo`)),
    h('div', { class: 'card' }, form),
    galleryEditor(m.id, data.gallery, data.gallery_max),
  );
}

// ================= Фото работ =================
function galleryEditor(mid, gallery, max) {
  let list = gallery;
  const card = h('div', { class: 'card' });
  const fileIn = h('input', { type: 'file', accept: 'image/*', multiple: true });
  const addLabel = h('label', { class: 'btn small primary' }, icon('camera'), ' ', t('gallery.add'), fileIn);

  const draw = () => {
    card.replaceChildren(
      h('div', { class: 'row between' },
        h('h2', { style: { margin: 0 } }, t('gallery.title')),
        h('span', { class: 'small muted' }, t('gallery.count', { n: list.length, max })),
      ),
      h('p', { class: 'small muted' }, t('gallery.help', { max })),
      list.length
        ? h('div', { class: 'gallery-grid' },
            list.map((ph, i) => {
              const del = h('button', { class: 'gallery-del', type: 'button', title: t('common.delete') }, icon('x'));
              del.addEventListener('click', async (e) => {
                e.stopPropagation();
                if (!(await confirmDialog(t('gallery.delete_confirm'), { danger: true, okText: t('common.delete') }))) return;
                busy(del, async () => {
                  list = (await api.del(`/api/manage/masters/${mid}/gallery/${ph.id}`)).gallery;
                  draw();
                });
              });
              return h('div', { class: 'gallery-item', onclick: () => openViewer(list, i) }, h('img', { src: ph.url, alt: '', loading: 'lazy' }), del);
            }),
          )
        : h('p', { class: 'muted' }, t('gallery.empty')),
      list.length < max && h('div', { style: { marginTop: '12px' } }, addLabel),
    );
  };

  fileIn.addEventListener('change', async () => {
    const files = [...fileIn.files].slice(0, Math.max(0, max - list.length));
    fileIn.value = '';
    if (!files.length) return;
    let added = 0;
    addLabel.classList.add('disabled');
    try {
      for (const f of files) {
        const ok = await busy(null, async () => {
          const dataUrl = await resizeImage(f, 1280);
          list = (await api.post(`/api/manage/masters/${mid}/gallery`, { dataUrl })).gallery;
          return true;
        });
        if (!ok) break;
        added++;
        draw();
      }
    } finally {
      addLabel.classList.remove('disabled');
    }
    if (added) toast(t('gallery.added', { n: added }));
  });

  draw();
  return card;
}

// ================= Услуги =================
function servicesEditor(data) {
  const mid = data.master.id;
  const rows = data.services.map((s) => ({ ...s }));
  const list = h('div');

  const draw = () => {
    list.replaceChildren(
      ...rows.map((r, i) => {
        const durs = DURATIONS.includes(r.duration) ? DURATIONS : [...DURATIONS, r.duration].sort((a, b) => a - b);
        return h('div', { class: 'svc-row' },
          h('label', { class: 'n' }, h('span', { class: 'lbl' }, t('services.name')),
            h('input', { class: 'n', value: r.name, maxlength: 80, placeholder: t('services.name_ph'), oninput: (e) => (r.name = e.target.value) })),
          h('label', { class: 'p' }, h('span', { class: 'lbl' }, t('services.price')),
            h('input', { class: 'p', type: 'number', min: 0, step: 100, value: r.price ?? '', placeholder: '₸', inputmode: 'numeric', oninput: (e) => (r.price = e.target.value) })),
          h('label', { class: 'd' }, h('span', { class: 'lbl' }, t('services.duration')),
            h('select', { class: 'd', onchange: (e) => (r.duration = Number(e.target.value)) },
              durs.map((d) => h('option', { value: d, selected: d === r.duration }, t('common.minutes', { n: d }))))),
          h('button', { class: 'icon-btn x', type: 'button', title: t('common.delete'), onclick: () => { rows.splice(i, 1); draw(); } }, icon('trash')),
        );
      }),
      ...(rows.length === 0 ? [h('p', { class: 'muted' }, t('services.empty'))] : []),
    );
  };
  draw();

  const add = (name = '', duration = 30) => {
    rows.push({ name, price: '', duration });
    draw();
    const inputs = list.querySelectorAll('.svc-row input.' + (name ? 'p' : 'n'));
    inputs[inputs.length - 1]?.focus();
  };
  const quick = tList('services.quick').map((s) => {
    const [n, d] = s.split(':');
    return h('button', { type: 'button', onclick: () => add(n, Number(d) || 30) }, '+ ' + n);
  });
  const saveBtn = h('button', { class: 'btn primary block' }, t('common.save'));
  saveBtn.addEventListener('click', () => {
    for (const r of rows) {
      if (!String(r.name).trim()) return toast(t('err.service_name_required'), 'error');
      if (r.price === '' || r.price == null || Number(r.price) < 0) return toast(t('err.bad_price', { service: r.name }), 'error');
    }
    busy(saveBtn, async () => {
      await api.put(`/api/manage/masters/${mid}/services`, {
        services: rows.map((r) => ({ id: r.id, name: r.name, price: Math.round(Number(r.price)), duration: r.duration })),
      });
      toast(t('common.saved'));
      render();
    });
  });

  return h('div', { class: 'card' },
    h('h2', null, t('services.title')),
    h('p', { class: 'muted small' }, t('services.help')),
    list,
    h('button', { class: 'btn small', type: 'button', onclick: () => add() }, '＋ ', t('services.add')),
    h('div', { class: 'quick-chips' }, h('span', { class: 'small muted' }, t('services.quick_title')), quick),
    saveBtn,
  );
}

// ================= График работы =================
function scheduleEditor(data) {
  const mid = data.master.id;
  const wdNames = tList('date.wd_long');
  const defaultPlace = data.master.address || data.salon_defaults?.address || '';
  const rows = wdNames.map((_, wd) => {
    const s = data.schedule.find((x) => x.weekday === wd);
    return s
      ? { on: true, start: s.start, end: clock(s.end), hasBreak: !!s.break_start, break_start: clock(s.break_start) || '13:00', break_end: clock(s.break_end) || '14:00', location: s.location }
      : { on: false, start: '09:00', end: '19:00', hasBreak: false, break_start: '13:00', break_end: '14:00', location: '' };
  });
  const box = h('div');

  const draw = () => {
    box.replaceChildren(
      ...rows.map((r, wd) => {
        const timeIn = (key, after) => h('input', { type: 'time', value: r[key], step: 300, oninput: (e) => { r[key] = e.target.value; after?.(); } });
        const nightLine = h('div', { class: 'small muted night-hint' });
        const paintNight = () => { const n = r.end && r.start && r.end <= r.start; nightLine.hidden = !n; nightLine.textContent = !n ? '' : r.end === '00:00' ? t('schedule.till_midnight') : t('schedule.till_night', { time: r.end }); };
        paintNight();
        return h('div', { class: 'day-row' + (r.on ? '' : ' off') },
          h('div', { class: 'row between' },
            h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: r.on, onchange: (e) => { r.on = e.target.checked; draw(); } }), wdNames[wd]),
            !r.on && h('span', { class: 'muted small' }, t('schedule.day_off')),
          ),
          r.on && h('div', { class: 'times' },
            h('div', null, h('label', null, t('schedule.from')), timeIn('start', paintNight)),
            h('div', null, h('label', null, t('schedule.to')), timeIn('end', paintNight)),
          ),
          r.on && nightLine,
          r.on && h('label', { class: 'check small', style: { marginTop: '10px', fontWeight: 400 } },
            h('input', { type: 'checkbox', checked: r.hasBreak, onchange: (e) => { r.hasBreak = e.target.checked; draw(); } }), t('schedule.has_break')),
          r.on && r.hasBreak && h('div', { class: 'times' },
            h('div', null, h('label', null, t('schedule.break_from')), timeIn('break_start')),
            h('div', null, h('label', null, t('schedule.break_to')), timeIn('break_end')),
          ),
          r.on && h('div', { class: 'place', style: { marginTop: '10px' } },
            h('label', null, t('schedule.location')),
            h('input', { value: r.location, maxlength: 200, placeholder: defaultPlace || t('schedule.location_ph'), oninput: (e) => (r.location = e.target.value) }),
          ),
        );
      }),
    );
  };
  draw();

  const copyBtn = h('button', { class: 'btn small', type: 'button' }, t('schedule.copy_first'));
  copyBtn.addEventListener('click', () => {
    const first = rows.find((r) => r.on);
    if (!first) return toast(t('schedule.no_working_day'), 'error');
    rows.forEach((r) => {
      if (r.on && r !== first) Object.assign(r, { start: first.start, end: first.end, hasBreak: first.hasBreak, break_start: first.break_start, break_end: first.break_end });
    });
    draw();
  });

  const saveBtn = h('button', { class: 'btn primary block' }, t('common.save'));
  saveBtn.addEventListener('click', () => {
    // Конец не позже начала = после полуночи (до 08:00 утра). Переводим в минуты «от начала смены».
    const mins = (x) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3));
    const onShift = (r, x) => { const v = mins(x); return v > mins(r.start) ? v : v <= 480 ? v + 1440 : null; };
    for (const [wd, r] of rows.entries()) {
      if (!r.on) continue;
      if (!r.start || !r.end || onShift(r, r.end) == null) return toast(t('err.bad_hours', { weekday: wd }), 'error');
      if (r.hasBreak) {
        if (!r.break_start || !r.break_end) return toast(t('err.bad_break', { weekday: wd }), 'error');
        const bs = r.break_start === r.start ? mins(r.start) : onShift(r, r.break_start);
        const be = onShift(r, r.break_end);
        if (bs == null || be == null || bs >= be || be > onShift(r, r.end)) return toast(t('err.bad_break', { weekday: wd }), 'error');
      }
    }
    busy(saveBtn, async () => {
      await api.put(`/api/manage/masters/${mid}/schedule`, {
        days: rows
          .map((r, wd) => ({ r, wd }))
          .filter((x) => x.r.on)
          .map(({ r, wd }) => ({
            weekday: wd, start: r.start, end: r.end,
            break_start: r.hasBreak ? r.break_start : null, break_end: r.hasBreak ? r.break_end : null,
            location: r.location,
          })),
      });
      toast(t('common.saved'));
      render();
    });
  });

  // ---- выходные дни и отпуск (несколько дней подряд) ----
  let daysOff = [...data.days_off];
  const offList = h('div', { class: 'daysoff-list' });
  // Идущие подряд дни показываем одной строкой: «20 дек – 25 дек».
  const ranges = () => {
    const out = [];
    for (const d of daysOff) {
      const last = out[out.length - 1];
      if (last && addDays(last.to, 1) === d) last.to = d;
      else out.push({ from: d, to: d });
    }
    return out;
  };
  const drawOff = () =>
    offList.replaceChildren(
      ...(daysOff.length
        ? ranges().map((r) =>
            h('span', { class: 'chip' }, r.from === r.to ? fmtDate(r.from) : fmtDate(r.from) + ' – ' + fmtDate(r.to),
              h('button', {
                type: 'button', title: t('common.delete'),
                onclick: () => busy(null, async () => {
                  daysOff = (await api.del(`/api/manage/masters/${mid}/daysoff/${r.from}?to=${r.to}`)).days_off;
                  drawOff();
                }),
              }, icon('x'))),
          )
        : [h('span', { class: 'muted small' }, t('schedule.no_days_off'))]),
    );
  drawOff();
  const offFrom = h('input', { type: 'date', min: data.today });
  const offTo = h('input', { type: 'date', min: data.today });
  offFrom.addEventListener('change', () => {
    offTo.min = offFrom.value || data.today;
    if (!offTo.value || offTo.value < offFrom.value) offTo.value = offFrom.value;
  });
  const offBtn = h('button', { class: 'btn small primary', type: 'button' }, t('off.add'));
  offBtn.addEventListener('click', () => {
    if (!offFrom.value) return offFrom.focus();
    busy(offBtn, async () => {
      const r = await api.post(`/api/manage/masters/${mid}/daysoff`, { from: offFrom.value, to: offTo.value || offFrom.value });
      daysOff = r.days_off;
      offFrom.value = '';
      offTo.value = '';
      drawOff();
      if (r.affected) modal(h('div', null, h('p', { class: 'modal-text' }, icon('ban'), ' ', t('off.affected', { n: r.affected }))));
      else toast(t('common.saved'));
    });
  });

  return h('div', null,
    h('div', { class: 'card' },
      h('div', { class: 'row between' }, h('h2', { style: { margin: 0 } }, t('schedule.title')), copyBtn),
      h('p', { class: 'muted small' }, t('schedule.help')),
      box,
      saveBtn,
    ),
    h('div', { class: 'card' },
      h('h2', null, t('schedule.days_off_title')),
      h('p', { class: 'muted small' }, t('schedule.days_off_help')),
      h('div', { class: 'times' },
        h('div', null, h('label', null, t('off.from')), offFrom),
        h('div', null, h('label', null, t('off.to')), offTo),
      ),
      h('div', { style: { marginTop: '10px' } }, offBtn),
      offList,
    ),
  );
}

// ================= Записи (для мастера/салона) =================
function bookingsView(mid, { showMaster, data } = {}) {
  const scopes = [['today', t('panel.scope_today')], ['upcoming', t('panel.scope_upcoming')], ['past', t('panel.scope_past')]];
  let scope = sessionStorage.getItem('panel_scope') || 'upcoming';
  const scopeBar = h('div', { class: 'tabs seg' });
  const list = h('div');

  const drawScopes = () =>
    scopeBar.replaceChildren(
      ...scopes.map(([k, label]) =>
        h('button', { class: k === scope ? 'on' : '', onclick: () => { scope = k; sessionStorage.setItem('panel_scope', k); drawScopes(); load(); } }, label),
      ),
    );

  let seq = 0;
  async function load() {
    const my = ++seq;
    list.replaceChildren(h('div', { class: 'loading' }));
    try {
      const r = await api.get(`/api/manage/bookings?master=${mid}&scope=${scope}`);
      if (my !== seq) return;
      list.replaceChildren(
        ...(r.bookings.length
          ? groupByDate(r.bookings, r.today, (b) => managerBookingCard(b, r.today, { showMaster, reload: load }))
          : [h('div', { class: 'card empty' }, t('panel.no_bookings'))]),
      );
    } catch (e) {
      if (my === seq) list.replaceChildren(h('div', { class: 'card error-box' }, errText(e)));
    }
  }
  drawScopes();
  load();

  // Что нового с прошлого раза (новые записи, отмены, переносы от клиентов) — показываем и отмечаем просмотренным.
  const news = h('div');
  const drawNews = (list) => {
    news.replaceChildren(
      ...(list.length
        ? [h('div', { class: 'card news-card' },
            h('h2', { style: { margin: '0 0 6px' } }, icon('bell'), ' ', t('pulse.title')),
            list.slice(0, 8).map((e) => h('div', { class: 'stat-line' }, icon(e.type === 'cancelled' ? 'xCircle' : e.type === 'moved' ? 'clock' : 'checkCircle'), h('span', null, eventText(e), showMaster && e.master_name ? ' · ' + e.master_name : ''))),
          )]
        : []),
    );
  };
  drawNews(pendingEvents());
  setTimeout(markSeen, 0);
  const onPulse = (ev) => {
    if (!wrap.isConnected) return window.removeEventListener('taraq:pulse', onPulse);
    drawNews(ev.detail);
    markSeen();
    load();
    loadWaits();
  };
  window.addEventListener('taraq:pulse', onPulse);

  const soundBtn = h('button', { class: 'btn small ghost sound-toggle' });
  const drawSound = () => soundBtn.replaceChildren(icon(soundOn() ? 'volume' : 'volumeOff'), ' ', t(soundOn() ? 'pulse.sound_on' : 'pulse.sound_off'));
  soundBtn.addEventListener('click', () => { setSound(!soundOn()); drawSound(); if (soundOn()) chime(); });
  drawSound();

  // Лист ожидания: кто ждёт свободного времени
  const waits = h('div');
  const loadWaits = () => api.get(`/api/manage/waitlist?master=${mid}`).then((r) => {
    waits.replaceChildren(
      ...(r.items.length
        ? [h('div', { class: 'card wait-card' },
            h('h2', { style: { margin: '0 0 4px' } }, icon('clock'), ' ', t('wait.master_title')),
            h('p', { class: 'small muted', style: { margin: '0 0 8px' } }, t('wait.master_help')),
            r.items.map((w) => h('div', { class: 'wait-line' },
              h('div', { class: 'grow' },
                h('b', null, w.client_name), ' · ', fmtDate(w.date),
                showMaster ? h('span', { class: 'muted' }, ' · ' + w.master_name) : '',
                h('div', { class: 'small ' + (w.free_time ? 'ok-text' : 'muted') }, w.free_time ? t('wait.master_free', { time: w.free_time }) : t('wait.master_busy')),
              ),
              w.client_phone && h('a', { class: 'btn small call', href: telLink(w.client_phone) }, icon('phone')),
              w.client_phone && h('a', { class: 'btn small wa', href: waLink(w.client_phone, t('wait.wa_text', { name: w.client_name, date: fmtDate(w.date) })), target: '_blank', rel: 'noopener' }, icon('chat')),
            )),
          )]
        : []),
    );
  }).catch(() => {});
  loadWaits();

  const wrap = h('div', null,
    news,
    waits,
    soundBtn,
    data && data.services.length > 0 &&
      h('button', { class: 'btn primary block', style: { marginBottom: '12px' }, onclick: () => bookingDialog({ mid, onDone: load }) }, icon('userPlus'), ' ', t('manual.add')),
    scopeBar,
    list,
  );
  return wrap;
}

function groupByDate(bookings, today, card) {
  const out = [];
  let last = null;
  for (const b of bookings) {
    if (b.date !== last) {
      last = b.date;
      const near = b.date === today || b.date === addDays(today, 1);
      out.push(h('h3', { style: { margin: '16px 0 8px' } }, relDay(b.date, today), near ? ', ' + fmtDate(b.date, { weekday: false }) : ''));
    }
    out.push(card(b));
  }
  return out;
}

function managerBookingCard(b, today, { showMaster, reload }) {
  const active = b.raw_status === 'active';
  const waText = t('wa.master_text', { name: b.client_name, date: fmtDate(b.date), time: b.start, service: b.service_name });
  const remindText = t('wa.remind_text', {
    name: b.client_name, date: relDay(b.date, today) + (b.date === today || b.date === addDays(today, 1) ? ', ' + fmtDate(b.date, { weekday: false }) : ''),
    time: b.start, service: b.service_name, master: b.master_name, place: b.location || '—',
  });
  // Напоминание: открываем WhatsApp с готовым текстом и отмечаем запись как «напомнили».
  const remindBtn = b.can_remind &&
    h('a', {
      class: 'btn small' + (b.reminded ? '' : ' wa'), href: waLink(b.client_phone, remindText), target: '_blank', rel: 'noopener',
      onclick: () => {
        api.post(`/api/bookings/${b.id}/reminded`).then(() => {
          b.reminded = true;
          remindBtn.className = 'btn small';
          remindBtn.replaceChildren(icon('bell'), ' ' + t('remind.again'));
          remindMark.hidden = false;
        }).catch(() => {});
      },
    }, icon('bell'), ' ', t(b.reminded ? 'remind.again' : 'remind.btn'));
  const remindMark = h('span', { class: 'badge ok', style: { marginLeft: '6px' }, hidden: !b.reminded }, icon('check'), ' ', t('remind.done'));
  const markBtn = (status, label, cls) =>
    h('button', {
      class: 'btn small ' + cls,
      onclick: (e) => busy(e.target, async () => {
        await api.post(`/api/bookings/${b.id}/status`, { status });
        reload();
      }),
    }, label);

  return h('div', { class: 'card booking-card' + (b.status === 'cancelled' ? ' dim' : '') },
    h('div', { class: 'bc-head' },
      h('div', null,
        h('div', { class: 'bc-time' }, b.start, '–', b.end),
        showMaster && h('div', { class: 'small muted' }, icon('scissors'), ' ' + b.master_name),
      ),
      h('div', null, statusBadge(b.status), remindMark),
    ),
    h('div', { class: 'bc-line' }, h('b', null, b.client_name), b.client_phone && h('span', { class: 'muted' }, ' · ' + fmtPhone(b.client_phone)), b.manual && h('span', { class: 'badge', style: { marginLeft: '6px' } }, t('manual.badge'))),
    h('div', { class: 'bc-line' }, `${b.service_name} · ${fmtPrice(b.price)}`),
    b.location && h('div', { class: 'bc-line muted small' }, icon('pin'), ' ' + b.location),
    b.note && h('div', { class: 'bc-line' }, icon('edit'), ' ' + b.note),
    noteLine(b.client_note),
    b.master_off && h('div', { class: 'bc-line off-flag' }, icon('ban'), ' ', t('off.booking_flag')),
    noShowLine(b),
    b.moved_from && b.status !== 'cancelled' &&
      h('div', { class: 'bc-line moved' }, icon('clock'), ' ', t('move.master_note', { when: movedWhen(b.moved_from) })),
    b.status === 'cancelled' && h('div', { class: 'bc-line small', style: { color: 'var(--danger)' } }, t('booking.cancelled_by_' + (b.cancelled_by || 'client')), b.cancel_reason && ': ' + b.cancel_reason),
    b.paid_amount != null && h('div', { class: 'bc-line pay-line' }, icon('wallet'), ' ', t('kassa.paid_line', { sum: fmtPrice(b.paid_amount), method: methodName(b.pay_method) })),
    b.review && h('div', { class: 'bc-line' }, stars(b.review.rating), b.review.text && h('span', { class: 'small muted' }, ' ' + b.review.text)),
    b.can_remind
      ? h('div', { class: 'btn-row' }, remindBtn, h('a', { class: 'btn call small', href: telLink(b.client_phone) }, icon('phone'), ' ', t('contact.call')))
      : b.status !== 'cancelled' && b.client_phone && contactButtons(b.client_phone, b.client_phone, waText),
    h('div', { class: 'btn-row' },
      b.can_cancel &&
        h('button', {
          class: 'btn danger small',
          onclick: async (e) => {
            const reason = await promptDialog(t('panel.cancel_confirm'), { placeholder: t('panel.cancel_reason_ph'), okText: t('booking.cancel_btn'), danger: true });
            if (reason === null) return;
            busy(e.target, async () => {
              await api.post(`/api/bookings/${b.id}/cancel`, { reason });
              toast(t('booking.cancelled_ok'));
              reload();
            });
          },
        }, t('booking.cancel_btn')),
      b.can_pay && b.paid_amount == null && h('button', { class: 'btn small primary', onclick: () => payDialog(b, reload) }, icon('wallet'), ' ', t('kassa.pay')),
      b.can_mark && b.raw_status !== 'done' && b.paid_amount == null && markBtn('done', [icon('check'), ' ' + t('panel.mark_done')], ''),
      b.can_mark && b.raw_status !== 'no_show' && !b.review && b.paid_amount == null && markBtn('no_show', [icon('ban'), ' ' + t('panel.mark_no_show')], ''),
    ),
  );
}

/** '2026-12-14 10:00' → «Пн, 14 дек · 10:00». */
function movedWhen(s) {
  const [date, time] = String(s).split(' ');
  return fmtDate(date) + ' · ' + time;
}

// ================= Салон: данные и мастера =================
function salonForm(s, qs = '') {
  const name = h('input', { value: s.name, maxlength: 80, required: true });
  const phone = h('input', { type: 'tel', value: s.phone ? fmtPhone(s.phone) : '', placeholder: '+7 7__ ___ __ __' });
  const wa = h('input', { type: 'tel', value: s.whatsapp ? fmtPhone(s.whatsapp) : '', placeholder: t('profile.wa_ph') });
  const [city, cityList] = cityInput(s.city);
  const address = h('input', { value: s.address, maxlength: 200, placeholder: t('profile.address_ph') });
  const mapUrl = h('input', { type: 'url', value: s.map_url, maxlength: 500, placeholder: 'https://2gis.kz/...' });
  const desc = h('textarea', { rows: 4, maxlength: 1000 });
  desc.value = s.description;
  const btn = h('button', { class: 'btn primary block', type: 'submit' }, t('common.save'));
  const form = h('form', { class: 'form' },
    field(t('reg.salon_name'), name),
    field(t('auth.phone'), phone, t('profile.salon_phone_help')),
    field('WhatsApp', wa, t('profile.wa_help')),
    h('div', { class: 'field' }, h('label', null, t('profile.city')), city, cityList),
    field(t('profile.address'), address),
    field(t('profile.map'), mapUrl, t('profile.map_help')),
    field(t('profile.about'), desc),
    btn,
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(btn, async () => {
      await api.put('/api/panel/salon' + qs, {
        name: name.value, phone: phone.value, whatsapp: wa.value, city: city.value, address: address.value, map_url: mapUrl.value, description: desc.value,
      });
      toast(t('common.saved'));
      render();
    });
  });
  return h('div', null,
    h('div', { class: 'card' }, photoEditor(s.photo, s.name, '/api/panel/salon/photo' + qs)),
    h('div', { class: 'card' }, form),
  );
}

function salonMasters(p, qs = '') {
  const name = h('input', { maxlength: 80, placeholder: t('panel.new_master_ph') });
  const addBtn = h('button', { class: 'btn primary', type: 'submit' }, '＋ ', t('panel.add_master'));
  const form = h('form', { class: 'row' }, h('div', { class: 'grow' }, name), addBtn);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!name.value.trim()) return name.focus();
    busy(addBtn, async () => {
      const r = await api.post('/api/panel/masters' + qs, { name: name.value });
      go(`/panel/m/${r.id}/profile`);
    });
  });

  return h('div', null,
    h('div', { class: 'card' }, h('h2', null, t('panel.add_master')), h('p', { class: 'muted small' }, t('panel.add_master_help')), form),
    p.masters.length === 0 && h('div', { class: 'card empty' }, t('panel.no_masters')),
    p.masters.map((m) => {
      const removeBtn = h('button', { class: 'btn danger small' }, t('common.delete'));
      removeBtn.addEventListener('click', async () => {
        if (!(await confirmDialog(t('panel.remove_master_confirm', { name: m.name }), { danger: true, okText: t('common.delete') }))) return;
        busy(removeBtn, async () => {
          await api.post(`/api/panel/masters/${m.id}/remove` + qs);
          toast(t('common.deleted'));
          render();
        });
      });
      return h('div', { class: 'card' },
        h('div', { class: 'list-row' },
          avatar(m.photo, m.name, 52),
          h('div', { class: 'grow' },
            h('b', null, m.name),
            h('div', null,
              !m.active ? h('span', { class: 'badge warn' }, t('panel.badge_hidden'))
                : m.visible ? h('span', { class: 'badge ok' }, t('panel.badge_visible'))
                : h('span', { class: 'badge warn' }, t('panel.badge_incomplete')),
            ),
          ),
        ),
        h('div', { class: 'btn-row' },
          h('a', { class: 'btn small primary', href: `#/panel/m/${m.id}/bookings` }, icon('calendar'), ' ', t('panel.tab_bookings')),
          h('a', { class: 'btn small', href: `#/panel/m/${m.id}/profile` }, icon('edit'), ' ', t('panel.edit')),
          removeBtn,
        ),
      );
    }),
  );
}

// ================= Статистика =================
function statsView(mid) {
  const box = h('div', null, h('div', { class: 'loading' }));
  let period = sessionStorage.getItem('stats_period') || 'week';
  const periods = [['week', t('stats.week')], ['month', t('stats.month')], ['prev_month', t('stats.prev_month')]];

  function draw(d) {
    const s = d[period];
    const stat = (n, label, extra) => h('div', { class: 'stat' }, h('b', null, n), h('span', null, label), extra && h('small', { class: 'muted', style: { display: 'block' } }, extra));
    const range = fmtDate(s.from, { weekday: false }) + ' – ' + fmtDate(s.to, { weekday: false });
    const empty = !s.visits && !s.upcoming && !s.no_show && !s.cancelled;
    box.replaceChildren(
      h('div', { class: 'tabs seg' },
        periods.map(([k, label]) =>
          h('button', { class: k === period ? 'on' : '', onclick: () => { period = k; sessionStorage.setItem('stats_period', k); draw(d); } }, label),
        ),
      ),
      h('p', { class: 'small muted', style: { marginTop: 0 } }, range),
      empty
        ? h('div', { class: 'card empty' }, t('stats.empty'))
        : [
            h('div', { class: 'stats' },
              stat(fmtPrice(s.revenue), t('stats.revenue'), s.upcoming_revenue ? t('stats.expected', { sum: fmtPrice(s.upcoming_revenue) }) : ''),
              stat(s.visits, t('stats.visits')),
              stat(s.upcoming, t('stats.upcoming')),
              stat(s.no_show, t('stats.no_show')),
              stat(s.cancelled, t('stats.cancelled')),
            ),
            s.masters.length > 0 &&
              h('div', { class: 'card' },
                h('h2', null, t('stats.by_master')),
                s.masters.map((m) =>
                  h('div', { class: 'row between stat-line' }, h('span', null, icon('scissors'), ' ', m.name), h('span', null, t('stats.clients', { n: m.visits }), ' · ', h('b', null, fmtPrice(m.revenue)))),
                ),
              ),
            s.services.length > 0 &&
              h('div', { class: 'card' },
                h('h2', null, t('stats.top_services')),
                s.services.map((x) => h('div', { class: 'row between stat-line' }, h('span', null, x.name), h('b', null, x.count))),
              ),
            h('p', { class: 'small muted' }, t('stats.note')),
          ],
    );
  }

  api.get('/api/manage/stats?master=' + mid).then(draw, (e) => box.replaceChildren(h('div', { class: 'card error-box' }, errText(e))));
  return box;
}
