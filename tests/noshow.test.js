// «Не пришёл»: предупреждение и запись только по звонку; фильтр «Свободно сегодня».
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createApp } from '../server/app.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barber-noshow-'));
const dbFile = path.join(tmp, 'demo.db');
let app, base, aziza, client, other, mid, svc, today, clientId;

before(async () => {
  execFileSync(process.execPath, [path.join(import.meta.dirname, '../server/seed-demo.js')], { env: { ...process.env, DB_FILE: dbFile } });
  app = createApp({ dbFile });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  aziza = await login('77079876543');
  client = await login('77013333333');
  other = await login('77012222222');
  clientId = (await get('/api/me', client)).data.user.id;
  mid = (await get('/api/panel', aziza)).data.master.id;
  const d = (await get('/api/manage/masters/' + mid, aziza)).data;
  svc = d.services.find((s) => s.duration <= 60) ?? d.services[0];
  today = d.today;
  await put(`/api/manage/masters/${mid}/schedule`, { days: [0, 1, 2, 3, 4, 5, 6].map((w) => ({ weekday: w, start: '10:00', end: '19:00' })) }, aziza);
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
async function login(phone, password = '123456') {
  return (await call('POST', '/api/login', { phone, password })).data.token;
}
const plusDays = (date, n) => {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/** Прошедшая запись клиента (в тестовой базе) с нужным статусом. */
const pastBooking = (daysAgo, status) =>
  Number(app.db.run(
    `INSERT INTO bookings(master_id, client_id, service_id, service_name, price, duration, date, start, end, location, status)
     VALUES(?, ?, ?, ?, ?, ?, ?, '11:00', '12:00', '', ?)`,
    mid, clientId, svc.id, svc.name, svc.price, 60, plusDays(today, -daysAgo), status,
  ).lastInsertRowid);
const book = (tok, date, time) => post('/api/bookings', { masterId: mid, serviceId: svc.id, date, time }, tok);

test('клиент не пришёл: после 2 раз — предупреждение, после 3 — только по звонку, визит всё обнуляет', async () => {
  pastBooking(40, 'done'); // давний визит — до него неявки не считаются
  pastBooking(30, 'no_show');
  pastBooking(20, 'no_show');
  let m = (await get('/api/masters/' + mid, client)).data;
  assert.equal(m.no_shows, 2);
  assert.equal(m.call, undefined);
  // ещё можно записаться, мастер видит пометку
  const b1 = await book(client, plusDays(today, 3), '11:00');
  assert.equal(b1.status, 200, JSON.stringify(b1.data));
  let mb = (await get(`/api/manage/bookings?master=${mid}&scope=upcoming`, aziza)).data.bookings.find((b) => b.id === b1.data.booking.id);
  assert.equal(mb.no_shows, 2);
  assert.equal(mb.no_show_blocked, false);

  // третья неявка — онлайн-запись закрыта
  const last = pastBooking(10, 'no_show');
  m = (await get('/api/masters/' + mid, client)).data;
  assert.equal(m.no_shows, 3);
  assert.ok(m.call && m.call.phone, 'телефон мастера для звонка');
  const b2 = await book(client, plusDays(today, 4), '11:00');
  assert.equal(b2.status, 400);
  assert.equal(b2.data.error, 'no_show_blocked');
  assert.equal((await post('/api/waitlist', { masterId: mid, date: plusDays(today, 4), serviceIds: [svc.id] }, client)).data.error, 'no_show_blocked');
  mb = (await get(`/api/manage/bookings?master=${mid}&scope=upcoming`, aziza)).data.bookings.find((b) => b.id === b1.data.booking.id);
  assert.equal(mb.no_show_blocked, true);
  // мастер может записать его сам (по звонку)
  const manual = await post(`/api/manage/masters/${mid}/bookings`, { serviceId: svc.id, date: plusDays(today, 5), time: '12:00', clientName: 'Клиент', clientPhone: '77013333333' }, aziza);
  assert.equal(manual.status, 200, JSON.stringify(manual.data));
  // гостю и другому клиенту ничего не мешает
  assert.equal((await get('/api/masters/' + mid)).data.no_shows, undefined);
  assert.equal((await get('/api/masters/' + mid, other)).data.no_shows, undefined);
  assert.equal((await book(other, plusDays(today, 4), '13:00')).status, 200);

  // мастер ошибся и исправил «Не пришёл» на «Пришёл» — запись снова открыта
  assert.equal((await post(`/api/bookings/${last}/status`, { status: 'done' }, aziza)).status, 200);
  m = (await get('/api/masters/' + mid, client)).data;
  assert.equal(m.no_shows, undefined);
  assert.equal((await book(client, plusDays(today, 4), '15:00')).status, 200);
});

test('«Свободно сегодня»: только мастера со свободным временем сегодня', async () => {
  const all = (await get('/api/masters')).data;
  const r = (await get('/api/masters?today=1')).data;
  assert.ok(r.masters.length <= all.masters.length);
  for (const m of r.masters) assert.equal(m.next_free.date, r.today);
  assert.deepEqual(r.salons, []);
  const expected = all.masters.filter((m) => m.next_free?.date === all.today).map((m) => m.id).sort();
  assert.deepEqual(r.masters.map((m) => m.id).sort(), expected);
});
