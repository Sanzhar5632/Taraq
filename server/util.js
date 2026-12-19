import crypto from 'node:crypto';
import { config } from './config.js';

export class HttpError extends Error {
  constructor(status, code, extra) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
export const bad = (code, extra) => new HttpError(400, code, extra);

// ---------- Время (всегда по Шымкенту, UTC+5) ----------
let clock = () => Date.now();
/** Только для тестов: подменить "текущее время". */
export function setClock(fn) {
  clock = fn || (() => Date.now());
}
export function nowLocal() {
  const d = new Date(clock() + config.tzOffsetMin * 60000);
  return { date: d.toISOString().slice(0, 10), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}
export const isValidTime = (s) => typeof s === 'string' && TIME_RE.test(s);
export const toMin = (s) => {
  const [h, m] = s.split(':').map(Number);
  return h * 60 + m;
};
export const fromMin = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
/** День недели: 0 = понедельник ... 6 = воскресенье */
export const weekdayOf = (date) => (new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7;
export function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
/** Наступил ли уже момент date+time (по Шымкенту). */
export function isPast(date, time, now = nowLocal()) {
  return date < now.date || (date === now.date && toMin(time) <= now.minutes);
}
/** Сколько минут осталось до date+time (отрицательное — уже прошло). */
export function minutesUntil(date, time, now = nowLocal()) {
  return daysBetween(now.date, date) * 1440 + toMin(time) - now.minutes;
}

// ---------- Проверка и очистка данных ----------
/** Приводит номер к виду 77011234567. 8 701... и +7 701... считаются одним номером. */
export function normPhone(input) {
  let d = String(input ?? '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
  if (d.length === 10 && d[0] === '7') d = '7' + d;
  return d.length >= 10 && d.length <= 15 ? d : null;
}
export function str(v, max = 200) {
  if (v == null) return '';
  return String(v).trim().slice(0, max);
}
export function reqStr(v, code, max) {
  const s = str(v, max);
  if (!s) throw bad(code);
  return s;
}
export function optPhone(v, code = 'bad_phone') {
  if (v == null || String(v).trim() === '') return '';
  const p = normPhone(v);
  if (!p) throw bad(code);
  return p;
}
export function safeUrl(v) {
  const s = str(v, 500);
  if (!s) return '';
  if (!/^https?:\/\/[^\s]+$/i.test(s)) throw bad('bad_url');
  return s;
}
export function toInt(v) {
  const n = Number(v);
  return Number.isInteger(n) ? n : NaN;
}

// ---------- Пароли и сессии ----------
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return salt.toString('hex') + ':' + hash.toString('hex');
}
export function checkPassword(pw, stored) {
  const [s, h] = String(stored || '').split(':');
  if (!s || !h) return false;
  const hash = crypto.scryptSync(String(pw), Buffer.from(s, 'hex'), 64);
  const hb = Buffer.from(h, 'hex');
  return hb.length === hash.length && crypto.timingSafeEqual(hb, hash);
}
export const newToken = () => crypto.randomBytes(32).toString('hex');
