// Лист ожидания, отпуск на несколько дней.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createApp } from '../server/app.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barber-ideas-'));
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
const client2 = () => login('77012222222');

test('отпуск: несколько дней сразу, записи клиентов помечены, перенос не считается в лимит', async () => {
  const from = plusDays(today, 10);
  const to = plusDays(today, 16);
  // все дни рабочие 10–19
  assert.equal((await setDays([0, 1, 2, 3, 4, 5, 6].map((w) => ({ weekday: w, start: '10:00', end: '19:00' })))).status, 200);
  const bk = await post('/api/bookings', { masterId: mid, serviceId: svc.id, date: plusDays(today, 12), time: '11:00' }, client);
  assert.equal(bk.status, 200, JSON.stringify(bk.data));
  const r = await post(`/api/manage/masters/${mid}/daysoff`, { from, to }, aziza);
  assert.equal(r.status, 200);
  assert.equal(r.data.affected, 1);
  for (let i = 10; i <= 16; i++) assert.ok(r.data.days_off.includes(plusDays(today, i)));
  assert.equal((await slots(plusDays(today, 12))).working, false);
  // слишком длинный отпуск, прошлое
  assert.equal((await post(`/api/manage/masters/${mid}/daysoff`, { from, to: plusDays(from, 61) }, aziza)).data.error, 'too_long_off');
  assert.equal((await post(`/api/manage/masters/${mid}/daysoff`, { from: plusDays(today, -1) }, aziza)).status, 400);
  // клиент видит пометку, мастер тоже
  const my = (await get('/api/my/bookings', client)).data.bookings.find((b) => b.id === bk.data.booking.id);
  assert.equal(my.master_off, true);
  assert.equal(my.can_move, true);
  const mb = (await get(`/api/manage/bookings?master=${mid}&scope=upcoming`, aziza)).data.bookings.find((b) => b.id === bk.data.booking.id);
  assert.equal(mb.master_off, true);
  // перенос не тратит лимит
  const mv = await post(`/api/bookings/${bk.data.booking.id}/move`, { date: plusDays(today, 18), time: '12:00' }, client);
  assert.equal(mv.status, 200, JSON.stringify(mv.data));
  assert.equal(mv.data.booking.moves_left, 2);
  assert.equal(mv.data.booking.master_off, false);
  // убрать весь отпуск разом
  const d = await del(`/api/manage/masters/${mid}/daysoff/${from}?to=${to}`, aziza);
  assert.ok(!d.data.days_off.some((x) => x >= from && x <= to));
});

test('лист ожидания: клиент ждёт занятый день, после отмены видит свободное время, мастер видит, кто ждёт', async () => {
  const day = plusDays(today, 20);
  assert.equal((await setDays([{ weekday: wdOf(day), start: '10:00', end: '11:00' }])).status, 200);
  const c2 = await client2();
  const taken = await post('/api/bookings', { masterId: mid, serviceId: svc.id, date: day, time: '10:00' }, c2);
  assert.equal(taken.status, 200, JSON.stringify(taken.data));
  assert.ok(!(await slots(day)).slots.some((x) => x.free));

  assert.equal((await post('/api/waitlist', { masterId: mid, date: day, serviceIds: [svc.id] }, client)).status, 200);
  // повторно — не дублируется
  assert.equal((await post('/api/waitlist', { masterId: mid, date: day, serviceIds: [svc.id] }, client)).status, 200);
  let w = (await get('/api/my/waitlist', client)).data.items;
  assert.equal(w.length, 1);
  assert.equal(w[0].free_time, null);
  // мастер не может встать в лист ожидания, чужой мастер не видит
  assert.equal((await post('/api/waitlist', { masterId: mid, date: day, serviceIds: [svc.id] }, aziza)).status, 403);
  const mw = (await get(`/api/manage/waitlist?master=${mid}`, aziza)).data.items;
  assert.equal(mw.length, 1);
  assert.equal(mw[0].client_phone, '77013333333');
  const timur = await login('77051234567');
  assert.equal((await get(`/api/manage/waitlist?master=${mid}`, timur)).status, 404);

  // другой клиент отменил — время освободилось
  assert.equal((await post(`/api/bookings/${taken.data.booking.id}/cancel`, {}, c2)).status, 200);
  w = (await get('/api/my/waitlist', client)).data.items;
  assert.equal(w[0].free_time, '10:00');
  assert.equal(w[0].service_ids, String(svc.id));
  // записался — из листа ожидания убирается
  assert.equal((await post('/api/bookings', { masterId: mid, serviceId: svc.id, date: day, time: '10:00' }, client)).status, 200);
  assert.equal((await get('/api/my/waitlist', client)).data.items.length, 0);

  // удалить своё ожидание; не больше 5
  for (let i = 0; i < 5; i++) assert.equal((await post('/api/waitlist', { masterId: mid, date: plusDays(today, 21 + i), serviceIds: [svc.id] }, client)).status, 200);
  const six = await post('/api/waitlist', { masterId: mid, date: plusDays(today, 27), serviceIds: [svc.id] }, client);
  assert.equal(six.data.error, 'too_many_waits');
  const first = (await get('/api/my/waitlist', client)).data.items[0];
  assert.equal((await del('/api/waitlist/' + first.id, client)).status, 200);
  assert.equal((await get('/api/my/waitlist', client)).data.items.length, 4);
});
