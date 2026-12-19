// Сигнал о новых записях для мастера и салона.
// Пока кабинет открыт, раз в 20 секунд спрашиваем сервер: были ли новые записи, отмены или переносы от клиентов.
// Если были — короткий звук, всплывающее сообщение и красная цифра на вкладке «Записи».
import { api } from './api.js';
import { t } from './i18n.js';
import { h, toast, fmtDate } from './ui.js';

const EVERY = 20_000;
const EVERY_CLIENT = 60_000;
let mode = 'manager'; // 'manager' — мастер/салон, 'client' — клиент (лист ожидания)
let timer = null;
let userId = null;
let events = []; // ещё не просмотренные события
let lastNow = null; // время сервера из последнего ответа
let heard = new Set(); // о каких событиях уже сообщили звуком
let first = true;
let audio = null;

const seenKey = () => 'pulse_seen_' + userId;
const evKey = (e) => e.type + e.booking_id + e.at;
export const soundOn = () => localStorage.getItem('pulse_sound') !== '0';
export const setSound = (on) => localStorage.setItem('pulse_sound', on ? '1' : '0');
export const pendingEvents = () => events.slice();

/** Включить проверку для мастера/салона (и выключить для остальных). */
export function startPulse(me) {
  const u = me?.user;
  const ok = u && ['master', 'salon', 'client'].includes(u.role) && u.status === 'active' && !u.must_change_password;
  if (!ok) return stopPulse();
  if (timer && userId === u.id) return;
  stopPulse();
  userId = u.id;
  mode = u.role === 'client' ? 'client' : 'manager';
  first = true;
  heard = new Set();
  check();
  timer = setInterval(check, mode === 'client' ? EVERY_CLIENT : EVERY);
}

export function stopPulse() {
  if (timer) clearInterval(timer);
  timer = null;
  userId = null;
  events = [];
  paintPulse();
}

let busyCheck = false;
async function check() {
  if (busyCheck || !userId) return;
  busyCheck = true;
  const me = userId;
  try {
    if (mode === 'client') return await checkClient(me);
    const seen = localStorage.getItem(seenKey()) || '';
    const r = await api.get('/api/manage/pulse?since=' + encodeURIComponent(seen));
    if (me !== userId) return;
    lastNow = r.now;
    if (!seen) {
      // Первый раз на этом устройстве: всё, что было раньше, считаем просмотренным.
      localStorage.setItem(seenKey(), r.now);
      events = [];
    } else {
      events = r.events;
    }
    const fresh = events.filter((e) => !heard.has(evKey(e)));
    events.forEach((e) => heard.add(evKey(e)));
    // При открытии приложения не пищим: цифра на вкладке и так покажет, что есть новое.
    if (fresh.length) {
      if (!first) {
        if (soundOn()) chime();
        toast(eventText(fresh[0]) + (fresh.length > 1 ? ' ' + t('pulse.more', { n: fresh.length - 1 }) : ''));
      }
      // Открытый экран «Записи» обновится сам и покажет, что нового.
      window.dispatchEvent(new CustomEvent('taraq:pulse', { detail: events }));
    }
    first = false;
    paintPulse();
  } catch {
    /* нет связи — попробуем позже */
  } finally {
    busyCheck = false;
  }
}

/** Клиент: освободилось ли время в листе ожидания. Цифра горит, пока есть освободившееся время. */
async function checkClient(me) {
  const r = await api.get('/api/my/waitlist');
  if (me !== userId) return;
  events = r.items.filter((w) => w.free_time);
  const fresh = events.filter((w) => !heard.has('w' + w.id + w.date));
  events.forEach((w) => heard.add('w' + w.id + w.date));
  if (fresh.length && !first) {
    if (soundOn()) chime();
    const w = fresh[0];
    toast(t('wait.toast_free', { name: w.master_name, when: fmtDate(w.date, { weekday: false }) + ' ' + w.free_time }));
  }
  if (fresh.length) window.dispatchEvent(new CustomEvent('taraq:waitlist', { detail: events }));
  first = false;
  paintPulse();
}

/** Пользователь посмотрел записи: цифра пропадает. */
export function markSeen() {
  if (!userId || !lastNow || mode === 'client') return;
  localStorage.setItem(seenKey(), lastNow);
  events = [];
  paintPulse();
}

/** Проверить прямо сейчас (например, когда вернулись в приложение). */
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && timer) check();
});

export function eventText(e) {
  const when = fmtDate(e.date, { weekday: false }) + ' ' + e.start;
  const name = e.client_name || '—';
  if (e.type === 'cancelled') return t('pulse.cancelled', { name, when });
  if (e.type === 'moved') return t('pulse.moved', { name, when });
  return t('pulse.new', { name, when });
}

/** Красная цифра на вкладках с data-pulse и в заголовке окна. */
export function paintPulse() {
  const n = events.length;
  document.querySelectorAll('[data-pulse]').forEach((el) => {
    let b = el.querySelector('.pulse-badge');
    if (!n) return b && b.remove();
    if (!b) {
      b = h('span', { class: 'pulse-badge' });
      el.append(b);
    }
    b.textContent = n > 9 ? '9+' : String(n);
  });
  const base = document.title.replace(/^\(\d+\+?\) /, '');
  document.title = n ? `(${n > 9 ? '9+' : n}) ${base}` : base;
}

// ---------- Звук (без файлов: два мягких тона) ----------
// Браузер разрешает звук только после первого нажатия на странице — готовим его при первом касании.
function unlockAudio() {
  if (audio) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  audio = new AC();
}
window.addEventListener('pointerdown', unlockAudio, { once: true, capture: true });
window.addEventListener('keydown', unlockAudio, { once: true, capture: true });

export function chime() {
  if (!audio) return;
  if (audio.state === 'suspended') audio.resume().catch(() => {});
  const t0 = audio.currentTime + 0.02;
  [[880, 0], [1320, 0.18]].forEach(([freq, at]) => {
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.type = 'sine';
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t0 + at);
    g.gain.exponentialRampToValueAtTime(0.25, t0 + at + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.45);
    o.connect(g).connect(audio.destination);
    o.start(t0 + at);
    o.stop(t0 + at + 0.5);
  });
}
