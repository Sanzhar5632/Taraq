// Ночная смена: работа до полуночи и после полуночи (например, 18:00–02:00).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createApp } from '../server/app.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barber-night-'));
const dbFile = path.join(tmp, 'demo.db');
let app, base, aziza, client, mid, svc, today;

before(async () => {
  execFileSync(process.execPath, [path.join(import.meta.dirname, '../server/seed-demo.js')], { env: { ...process.env, DB_FILE: dbFile } });
  app = createApp({ dbFile });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  aziza = await login('77079876543');
  client = await login('77013333333');
  mid = (await get('/api/panel', aziza)).data.master.id;
  const d = (await get('/api/manage/masters/' + mid, aziza)).data;
  svc = d.services.find((s) => s.duration <= 60) ?? d.services[0];
  today = d.today;
});
after(() => {
  app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function call(method, url, body, token) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const get = (u, tok) => call('GET', u, undefined, tok);
const post = (u, b, tok) => call('POST', u, b ?? {}, tok);
const put = (u, b, tok) => call('PUT', u, b ?? {}, tok);
const del = (u, tok) => call('DELETE', u, undefined, tok);
async function login(phone, password = '123456') {
  return (await call('POST', '/api/login', { phone, password })).data.token;
}
const plusDays = (date, n) => {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const wdOf = (date) => (new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7;
const slots = async (date) => (await get(`/api/masters/${mid}/slots?date=${date}&service=${svc.id}`)).data;
const setDays = (days) => put(`/api/manage/masters/${mid}/schedule`, { days }, aziza);

test('конец 00:00 — работа до полуночи', async () => {
  const day = plusDays(today, 3);
  const r = await setDays([{ weekday: wdOf(day), start: '10:00', end: '00:00' }]);
  assert.equal(r.status, 200);
  assert.equal(r.data.schedule[0].end, '24:00');
  const s = await slots(day);
  const last = s.slots.at(-1).time;
  const [hh, mm] = last.split(':').map(Number);
  assert.equal(hh * 60 + mm + svc.duration <= 24 * 60, true);
  assert.equal(hh * 60 + mm + svc.duration > 23 * 60, true, 'есть вечерние окна');
  // Следующий день — выходной, ночного «хвоста» нет
  assert.equal((await slots(plusDays(day, 1))).working, false);
});

test('ночная смена 18:00–02:00: после полуночи окна на следующий календарный день', async () => {
  const day = plusDays(today, 4);
  const next = plusDays(day, 1);
  const r = await setDays([{ weekday: wdOf(day), start: '18:00', end: '02:00', break_start: '23:30', break_end: '00:30' }]);
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.schedule[0].end, r.data.schedule[0].break_start, r.data.schedule[0].break_end], ['26:00', '23:30', '24:30']);

  const a = await slots(day);
  assert.equal(a.working, true);
  assert.equal(a.slots[0].time, '18:00');
  assert.ok(!a.slots.some((x) => x.time === '23:30'), 'перерыв');
  assert.ok(!a.slots.some((x) => x.time < '18:00'), 'утром не работает');

  const b = await slots(next);
  assert.equal(b.working, true, 'ночь продолжается в следующем дне');
  const times = b.slots.map((x) => x.time);
  assert.ok(!times.includes('00:00'), 'до 00:30 перерыв');
  assert.ok(times.includes('00:30'));
  assert.ok(times.every((x) => x < '02:00'));

  // Клиент записывается на 00:30 «следующего дня»
  const bk = await post('/api/bookings', { masterId: mid, serviceId: svc.id, date: next, time: '00:30' }, client);
  assert.equal(bk.status, 200, JSON.stringify(bk.data));
  assert.equal(bk.data.booking.date, next);
  assert.equal((await slots(next)).slots.find((x) => x.time === '00:30').free, false);

  // Выходной в день смены убирает и ночной «хвост»
  assert.equal((await post(`/api/manage/masters/${mid}/daysoff`, { date: day }, aziza)).status, 200);
  assert.equal((await slots(next)).working, false);
  await del(`/api/manage/masters/${mid}/daysoff/${day}`, aziza);
});

test('неверные часы: конец 09:00 при начале 10:00 — ошибка, перерыв вне смены — ошибка', async () => {
  let r = await setDays([{ weekday: 0, start: '10:00', end: '09:00' }]);
  assert.equal(r.status, 400);
  assert.equal(r.data.error, 'bad_hours');
  r = await setDays([{ weekday: 0, start: '18:00', end: '02:00', break_start: '01:00', break_end: '03:00' }]);
  assert.equal(r.status, 400);
  assert.equal(r.data.error, 'bad_break');
  r = await setDays([{ weekday: 0, start: '09:00', end: '19:00', break_start: '13:00', break_end: '14:00' }]);
  assert.equal(r.status, 200);
  assert.equal(r.data.schedule[0].end, '19:00');
});

test('клиент записывается сразу на несколько услуг: время и цена складываются, шаг 15 минут', async () => {
  const all = (await get('/api/manage/masters/' + mid, aziza)).data.services;
  const [a, b] = all;
  const day = plusDays(today, 6);
  assert.equal((await setDays([{ weekday: wdOf(day), start: '10:00', end: '19:00' }])).status, 200);
  const s = (await get(`/api/masters/${mid}/slots?date=${day}&services=${a.id},${b.id}`)).data;
  assert.deepEqual(s.slots.slice(0, 3).map((x) => x.time), ['10:00', '10:15', '10:30']);
  const r = await post('/api/bookings', { masterId: mid, serviceIds: [a.id, b.id], date: day, time: '10:15' }, client);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.booking.price, a.price + b.price);
  const end = 10 * 60 + 15 + a.duration + b.duration;
  assert.equal(r.data.booking.end, String(Math.floor(end / 60)).padStart(2, '0') + ':' + String(end % 60).padStart(2, '0'));
  // чужая услуга не подходит
  assert.equal((await post('/api/bookings', { masterId: mid, serviceIds: [a.id, 999999], date: day, time: '15:00' }, client)).status, 400);
});
