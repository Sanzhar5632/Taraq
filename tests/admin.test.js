// Админка: поиск, карточка человека, заметка, «Рекомендуем», объявление, график по дням — на демо-данных.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createApp } from '../server/app.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barber-admin-'));
const dbFile = path.join(tmp, 'demo.db');
let app, base, admin;

before(async () => {
  execFileSync(process.execPath, [path.join(import.meta.dirname, '../server/seed-demo.js')], { env: { ...process.env, DB_FILE: dbFile } });
  app = createApp({ dbFile });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  admin = await login('77000000000', 'admin123');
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
const get = (u, tok = admin) => call('GET', u, undefined, tok);
const post = (u, b, tok = admin) => call('POST', u, b ?? {}, tok);
const put = (u, b, tok = admin) => call('PUT', u, b, tok);
async function login(phone, password = '123456') {
  return (await call('POST', '/api/login', { phone, password })).data.token;
}

test('поиск мастеров и салонов: по имени, телефону, городу, мастеру салона', async () => {
  const all = (await get('/api/admin/providers')).data;
  assert.ok(all.length >= 3);
  const byName = (await get('/api/admin/providers?q=' + encodeURIComponent('тимур'))).data;
  assert.equal(byName.length, 1);
  assert.equal(byName[0].name, 'Тимур');
  const byPhone = (await get('/api/admin/providers?q=' + encodeURIComponent('705 123'))).data;
  assert.ok(byPhone.some((x) => x.name === 'Тимур'));
  const none = (await get('/api/admin/providers?q=zzzz')).data;
  assert.equal(none.length, 0);
  // Только суперадмин.
  const client = await login('77012222222');
  assert.equal((await get('/api/admin/providers?q=a', client)).status, 403);
});

test('поиск записей и фильтр по датам и статусу', async () => {
  const all = (await get('/api/admin/bookings')).data;
  assert.ok(all.length > 0);
  const b = all[0];
  const byMaster = (await get('/api/admin/bookings?q=' + encodeURIComponent(b.master_name.toLowerCase()))).data;
  assert.ok(byMaster.length > 0 && byMaster.every((x) => x.master_name === b.master_name || x.client_name.includes(b.master_name)));
  const day = (await get(`/api/admin/bookings?from=${b.date}&to=${b.date}`)).data;
  assert.ok(day.length > 0 && day.every((x) => x.date === b.date));
  const cancelled = (await get('/api/admin/bookings?status=cancelled')).data;
  assert.ok(cancelled.every((x) => x.status === 'cancelled'));
  const full = (await get('/api/admin/bookings?full=1')).data;
  assert.ok(full.length >= all.length);
});

test('карточка клиента: история, сводка, заметка админа', async () => {
  const clients = (await get('/api/admin/clients')).data;
  const c = clients.find((x) => x.bookings > 0);
  const card = (await get('/api/admin/user/' + c.id)).data;
  assert.equal(card.user.id, c.id);
  assert.equal(card.bookings.length, c.bookings);
  assert.equal(card.summary.total, c.bookings);

  const saved = await post(`/api/admin/user/${c.id}/note`, { note: '  Постоянный клиент  ' });
  assert.equal(saved.data.admin_note, 'Постоянный клиент');
  assert.equal((await get('/api/admin/user/' + c.id)).data.user.admin_note, 'Постоянный клиент');
  // По заметке тоже ищется.
  const found = (await get('/api/admin/clients?q=' + encodeURIComponent('постоянный'))).data;
  assert.deepEqual(found.map((x) => x.id), [c.id]);
  // Заметку не видит сам человек.
  const me = await call('GET', '/api/me', undefined, await login(c.phone));
  assert.equal(JSON.stringify(me.data).includes('Постоянный'), false);
});

test('карточка мастера: записи как мастер, выручка, рейтинг', async () => {
  const p = (await get('/api/admin/providers?q=' + encodeURIComponent('тимур'))).data[0];
  const card = (await get('/api/admin/user/' + p.id)).data;
  assert.equal(card.user.role, 'master');
  assert.equal(card.masters.length, 1);
  assert.ok(card.bookings.every((b) => b.master_id === card.masters[0].id));
  assert.equal((await get('/api/admin/user/999999')).status, 404);
});

test('«Рекомендуем»: мастер первым на главной и в списке', async () => {
  const masters = (await call('GET', '/api/masters')).data.masters;
  const last = masters[masters.length - 1];
  assert.equal(last.featured, false);
  assert.equal((await post(`/api/admin/masters/${last.id}/featured`, { on: true })).status, 200);
  const list = (await call('GET', '/api/masters')).data.masters;
  assert.equal(list[0].id, last.id);
  assert.equal(list[0].featured, true);
  const home = (await call('GET', '/api/home')).data;
  assert.equal(home.top[0].id, last.id);
  await post(`/api/admin/masters/${last.id}/featured`, { on: false });
  assert.equal((await call('GET', '/api/masters')).data.masters.find((m) => m.id === last.id).featured, false);
});

test('объявление на главной: включить, выключить, пустое нельзя', async () => {
  assert.equal((await call('GET', '/api/home')).data.announcement, '');
  const bad = await put('/api/admin/settings', { announce_text: '  ', announce_on: true });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error, 'announce_empty');
  const ok = await put('/api/admin/settings', { announce_text: 'Скидка 20%!', announce_on: true });
  assert.equal(ok.data.announce_on, true);
  assert.equal((await call('GET', '/api/home')).data.announcement, 'Скидка 20%!');
  // Сохранение Google не трогает объявление.
  await put('/api/admin/settings', { google_client_id: '' });
  assert.equal((await call('GET', '/api/home')).data.announcement, 'Скидка 20%!');
  await put('/api/admin/settings', { announce_on: false });
  assert.equal((await call('GET', '/api/home')).data.announcement, '');
  assert.equal((await get('/api/admin/settings')).data.announce_text, 'Скидка 20%!');
});

test('график по дням и что было в выбранный день', async () => {
  const a = (await get('/api/admin/activity')).data;
  assert.equal(a.days.length, 30);
  assert.equal(a.to, a.today);
  const sum = a.days.reduce((s, d) => s + d.new_clients, 0);
  assert.equal(sum, a.totals.new_clients);
  // Демо-клиенты зарегистрированы сегодня.
  assert.ok(a.days.at(-1).new_clients > 0);

  // Свой период; даты наоборот — тоже работает; больше года — обрезается.
  const r = (await get('/api/admin/activity?from=2026-01-10&to=2026-01-01')).data;
  assert.equal(r.from, '2026-01-01');
  assert.equal(r.days.length, 10);
  const long = (await get('/api/admin/activity?from=2020-01-01&to=2026-01-01')).data;
  assert.equal(long.days.length, 366);

  // Записи в периоде попадают на свои дни.
  const withBookings = (await get(`/api/admin/activity?from=${a.today}&to=${addDaysIso(a.today, 14)}`)).data;
  const d = withBookings.days.find((x) => x.bookings > 0);
  assert.ok(d);
  const detail = (await get('/api/admin/day?date=' + d.date)).data;
  assert.equal(detail.bookings.filter((b) => b.status !== 'cancelled' && b.status !== 'no_show').length, d.bookings);
  const todayDetail = (await get('/api/admin/day?date=' + a.today)).data;
  assert.ok(todayDetail.new_users.length > 0);
  assert.equal((await get('/api/admin/day?date=bad')).status, 400);
});

function addDaysIso(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
