// Небольшие помощники для построения экранов.
import { t, tList } from './i18n.js';
import { icon } from './icons.js';

/** Создать элемент. Текст всегда вставляется как текст (безопасно). */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else if (k === 'selected') el.selected = !!v;
      else if (k === 'disabled') el.disabled = !!v;
      else if (k === 'href' || k === 'src') el.setAttribute(k, safeHref(v));
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  appendAll(el, children);
  return el;
}
function appendAll(el, children) {
  for (const c of children) {
    if (c == null || c === false || c === '') continue;
    if (Array.isArray(c)) appendAll(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}
function safeHref(v) {
  const s = String(v);
  return /^(https?:|tel:|#|\/|data:image\/|blob:)/i.test(s) ? s : '#';
}

export class Redirect {
  constructor(path) {
    this.path = path;
  }
}

// ---------- Уведомления и окна ----------
export function toast(msg, kind = 'ok') {
  const box = document.getElementById('toast');
  const el = h('div', { class: 'toast ' + kind }, msg);
  box.append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 5000 : 3000);
}

export function errText(e) {
  const code = e?.code || 'server_error';
  const key = 'err.' + code;
  const s = t(key, e?.data || {});
  return s === key ? t('err.server_error') : s;
}
export function showError(e) {
  if (!(e?.status >= 400 && e?.status < 500)) console.error(e);
  toast(errText(e), 'error');
}

export function modal(content, { onClose } = {}) {
  const overlay = h('div', { class: 'modal-overlay' });
  // Крестик в углу каждого окна: закрыть, ничего не сохраняя.
  const x = h('button', { class: 'modal-x', type: 'button', 'aria-label': t('common.close'), title: t('common.close'), onclick: () => close() }, icon('x'));
  const box = h('div', { class: 'modal', role: 'dialog' }, h('div', { class: 'modal-x-wrap' }, x), content);
  overlay.append(box);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    overlay.remove();
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('hashchange', close);
    onClose?.();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener('keydown', onKey);
  window.addEventListener('hashchange', close);
  document.body.append(overlay);
  return close;
}

export function confirmDialog(text, { okText, danger } = {}) {
  return new Promise((resolve) => {
    let result = false;
    const close = modal(
      h('div', null,
        h('p', { class: 'modal-text' }, text),
        h('div', { class: 'row end' },
          h('button', { class: 'btn ghost', onclick: () => close() }, t('common.cancel')),
          h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: () => { result = true; close(); } }, okText || t('common.yes')),
        ),
      ),
      { onClose: () => resolve(result) },
    );
  });
}

/** Окно с полем ввода. Возвращает текст или null (если закрыли). */
export function promptDialog(text, { placeholder = '', okText, danger, required } = {}) {
  return new Promise((resolve) => {
    let result = null;
    const input = h('textarea', { placeholder, rows: 3, maxlength: 300 });
    const close = modal(
      h('div', { class: 'form' },
        h('p', { class: 'modal-text' }, text),
        input,
        h('div', { class: 'row end' },
          h('button', { class: 'btn ghost', onclick: () => close() }, t('common.back')),
          h('button', {
            class: 'btn ' + (danger ? 'danger' : 'primary'),
            onclick: () => {
              if (required && !input.value.trim()) return input.focus();
              result = input.value.trim();
              close();
            },
          }, okText || t('common.ok')),
        ),
      ),
      { onClose: () => resolve(result) },
    );
    setTimeout(() => input.focus(), 50);
  });
}

/** Выполнить действие, блокируя кнопку на время выполнения. */
export async function busy(btn, fn) {
  if (btn) btn.disabled = true;
  try {
    return await fn();
  } catch (e) {
    showError(e);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ---------- Форматирование ----------
export function fmtPrice(n) {
  return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ₸';
}
export function fmtPhone(d) {
  if (!d) return '';
  const s = String(d);
  if (s.length === 11 && s[0] === '7') return `+7 ${s.slice(1, 4)} ${s.slice(4, 7)} ${s.slice(7, 9)} ${s.slice(9)}`;
  return '+' + s;
}
/** Только цифры номера в виде 7XXXXXXXXXX (как на сервере) или '' */
export function normPhoneDigits(input) {
  let d = String(input ?? '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
  if (d.length === 10 && d[0] === '7') d = '7' + d;
  return d.length >= 10 && d.length <= 15 ? d : '';
}
export const telLink = (d) => 'tel:+' + d;
export const waLink = (d, text) => 'https://wa.me/' + d + (text ? '?text=' + encodeURIComponent(text) : '');

/** Время из графика: «26:00» (ночная смена) показываем как «02:00». */
export const clock = (x) => {
  if (!x) return x;
  const hh = Number(x.slice(0, 2));
  return hh >= 24 ? String(hh - 24).padStart(2, '0') + x.slice(2) : x;
};

// Даты в формате 'YYYY-MM-DD' (без учёта часового пояса компьютера)
export const weekdayOf = (date) => (new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7;
export function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function fmtDate(date, { weekday = true } = {}) {
  const d = new Date(date + 'T00:00:00Z');
  const s = d.getUTCDate() + ' ' + tList('date.months')[d.getUTCMonth()];
  return weekday ? tList('date.wd_short')[weekdayOf(date)] + ', ' + s : s;
}
export function relDay(date, today) {
  if (date === today) return t('date.today');
  if (date === addDays(today, 1)) return t('date.tomorrow');
  return fmtDate(date);
}

export function avatar(photo, name, size = 48) {
  const initials = String(name || '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  return h('span', { class: 'avatar', style: { width: size + 'px', height: size + 'px', fontSize: Math.round(size * 0.38) + 'px' } },
    photo ? h('img', { src: photo, alt: '' }) : initials);
}
export const stars = (n) =>
  h('span', { class: 'stars', title: n + '/5' }, [1, 2, 3, 4, 5].map((i) => icon('star', i <= n ? '' : 'off')));

/** Кнопки «Позвонить» и «WhatsApp». */
export function contactButtons(phone, whatsapp, waText) {
  return h('div', { class: 'btn-row' },
    phone && h('a', { class: 'btn call small', href: telLink(phone) }, icon('phone'), ' ', t('contact.call')),
    whatsapp && h('a', { class: 'btn wa small', href: waLink(whatsapp, waText), target: '_blank', rel: 'noopener' }, icon('chat'), ' WhatsApp'),
  );
}

export function field(label, input, help) {
  const control = input?.tagName === 'INPUT' && input.type === 'password' ? passwordBox(input) : input;
  return h('div', { class: 'field' }, h('label', null, label), control, help && h('div', { class: 'help' }, help));
}

/** Поле пароля с кнопкой «глаз»: нажал — видно, что набрано; нажал ещё раз — снова точки. */
export function passwordBox(input) {
  const btn = h('button', { type: 'button', class: 'pass-eye' });
  const show = (on) => {
    input.type = on ? 'text' : 'password';
    btn.replaceChildren(icon(on ? 'eyeOff' : 'eye'));
    btn.setAttribute('aria-label', t(on ? 'auth.hide_password' : 'auth.show_password'));
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.title = btn.getAttribute('aria-label');
  };
  btn.addEventListener('click', () => {
    show(input.type === 'password');
    input.focus();
  });
  show(false);
  return h('div', { class: 'pass-box' }, input, btn);
}

/** Уменьшить фото перед отправкой (до 800px, JPEG). */
export function resizeImage(file, max = 800) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k);
      c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(Object.assign(new Error('bad_image'), { code: 'bad_image' }));
    };
    img.src = url;
  });
}

export function statusBadge(status) {
  const cls = { active: 'info', done: 'ok', cancelled: 'danger', no_show: 'warn' }[status] || '';
  return h('span', { class: 'badge ' + cls }, t('bstatus.' + status));
}

/** Просмотр фото на весь экран: стрелки, свайп, Esc. list = [{ url }] */
export function openViewer(list, start = 0) {
  if (!list.length) return;
  let i = start;
  const img = h('img', { alt: '' });
  const counter = h('div', { class: 'viewer-count' });
  const caption = h('div', { class: 'viewer-caption' });
  const show = () => {
    img.src = list[i].url;
    const it = list[i];
    caption.replaceChildren(it.href ? h('a', { class: 'btn small', href: it.href }, it.caption || '', ' ›') : '');
    counter.textContent = list.length > 1 ? `${i + 1} / ${list.length}` : '';
  };
  const step = (d) => {
    i = (i + d + list.length) % list.length;
    show();
  };
  const many = list.length > 1;
  const box = h('div', { class: 'viewer', role: 'dialog' },
    img,
    caption,
    counter,
    h('button', { class: 'viewer-close', 'aria-label': t('common.close'), onclick: () => close() }, icon('x')),
    many && h('button', { class: 'viewer-nav prev', 'aria-label': '‹', onclick: (e) => { e.stopPropagation(); step(-1); } }, '‹'),
    many && h('button', { class: 'viewer-nav next', 'aria-label': '›', onclick: (e) => { e.stopPropagation(); step(1); } }, '›'),
  );
  box.addEventListener('click', (e) => {
    if (e.target === box) close();
  });
  let x0 = null;
  box.addEventListener('touchstart', (e) => (x0 = e.touches[0].clientX), { passive: true });
  box.addEventListener('touchend', (e) => {
    if (x0 === null || !many) return;
    const dx = e.changedTouches[0].clientX - x0;
    x0 = null;
    if (Math.abs(dx) > 40) step(dx < 0 ? 1 : -1);
  });
  const onKey = (e) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowLeft' && many) step(-1);
    else if (e.key === 'ArrowRight' && many) step(1);
  };
  function close() {
    box.remove();
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('hashchange', close);
    document.body.classList.remove('no-scroll');
  }
  document.addEventListener('keydown', onKey);
  window.addEventListener('hashchange', close);
  document.body.classList.add('no-scroll');
  document.body.append(box);
  show();
}

// ---------- Кнопка «Назад» ----------
// Сколько переходов сделано внутри приложения: если есть куда вернуться — шаг назад,
// иначе (страницу открыли по ссылке) — на «родительскую» страницу.
let navDepth = 0;
let goingBack = false;
window.addEventListener('hashchange', () => {
  if (goingBack) goingBack = false;
  else navDepth++;
});
export function backButton(fallback) {
  return h('button', {
    class: 'back-btn', type: 'button',
    onclick: () => {
      if (navDepth > 0) {
        navDepth--;
        goingBack = true;
        history.back();
      } else location.hash = '#' + fallback;
    },
  }, icon('arrowLeft'), ' ', t('common.back'));
}
