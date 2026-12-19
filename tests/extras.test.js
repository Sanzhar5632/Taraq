// Перенос записи клиентом, салоны без мастеров, подсказки админу «чего не хватает», кабинет салона для админа.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createApp } from '../server/app.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barber-extras-'));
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
const get = (u, tok) => call('GET', u, undefined, tok);
const post = (u, b, tok) => call('POST', u, b ?? {}, tok);
const put = (u, b, tok) => call('PUT', u, b, tok);
async function login(phone, password = '123456') {
  return (await call('POST', '/api/login', { phone, password })).data.token;
}

/** Ближайшие свободные времена у мастера (несколько дней). */
async function freeSlots(mid, q, tok) {
  const out = [];
  const today = (await get('/api/time')).data.date;
  for (let i = 1; i < 10 && out.length < 12; i++) {
    const d = new Date(today + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + i);
    const date = d.toISOString().slice(0, 10);
    const r = (await get(`/api/masters/${mid}/slots?date=${date}&${q}`, tok)).data;
    // Не больше трёх времён с одного дня — чтобы были и разные дни.
    for (const s of (r.slots || []).filter((x) => x.free).slice(0, 3)) out.push({ date, time: s.time });
  }
  return out;
}

test('перенос записи: свободное время, пересечение с собой, лимит, мастер видит перенос', async () => {
  const client = await login('77012222222');
  const masters = (await get('/api/masters')).data.masters;
  const timur = masters.find((m) => m.name === 'Тимур');
  const detail = (await get('/api/masters/' + timur.id)).data;
  const svc = detail.services.find((s) => s.duration >= 30);
  const slots = await freeSlots(timur.id, 'service=' + svc.id, client);
  const first = slots[0];
  const booked = await post('/api/bookings', { masterId: timur.id, serviceId: svc.id, date: first.date, time: first.time }, client);
  assert.equal(booked.status, 200);
  const b = booked.data.booking;
  assert.equal(b.can_move, true);
  assert.equal(b.moves_left, 2);

  // Слоты для переноса: своё время не мешает — можно сдвинуть на 15 минут (пересекается с собой).
  const moveSlots = (await get(`/api/masters/${timur.id}/slots?date=${first.date}&move=${b.id}`, client)).data.slots;
  const plus15 = moveSlots.find((s) => s.time > first.time && s.free);
  assert.ok(plus15, 'есть время сразу после текущего');
  // Обычные слоты считают это время занятым.
  const normal = (await get(`/api/masters/${timur.id}/slots?date=${first.date}&service=${svc.id}`, client)).data.slots;
  assert.equal(normal.find((s) => s.time === first.time)?.free, false);

  // То же время — нельзя.
  const same = await post(`/api/bookings/${b.id}/move`, { date: first.date, time: first.time }, client);
  assert.equal(same.status, 400);
  assert.equal(same.data.error, 'same_time');

  // Чужой клиент не может ни переносить, ни смотреть слоты переноса.
  const other = await login('77013333333');
  assert.equal((await post(`/api/bookings/${b.id}/move`, { date: plus15 ? first.date : first.date, time: plus15.time }, other)).status, 404);
  assert.equal((await get(`/api/masters/${timur.id}/slots?date=${first.date}&move=${b.id}`, other)).status, 404);

  // Перенос 1.
  const m1 = await post(`/api/bookings/${b.id}/move`, { date: first.date, time: plus15.time }, client);
  assert.equal(m1.status, 200);
  assert.equal(m1.data.booking.start, plus15.time);
  assert.equal(m1.data.booking.moved_from, first.date + ' ' + first.time);
  assert.equal(m1.data.booking.moves_left, 1);

  // Время, занятое другой записью, — нельзя. Занимаем его вторым клиентом.
  const later = (await get(`/api/masters/${timur.id}/slots?date=${first.date}&move=${b.id}`, client)).data.slots.filter((s) => s.free && s.time > plus15.time);
  const target = later[later.length - 1];
  assert.equal((await post('/api/bookings', { masterId: timur.id, serviceId: svc.id, date: first.date, time: target.time }, other)).status, 200);
  const taken = await post(`/api/bookings/${b.id}/move`, { date: first.date, time: target.time }, client);
  assert.equal(taken.status, 409);
  assert.equal(taken.data.error, 'slot_taken');

  // Перенос 2 на другой день, затем лимит.
  const another = slots.find((s) => s.date !== first.date);
  const m2 = await post(`/api/bookings/${b.id}/move`, another, client);
  assert.equal(m2.status, 200);
  assert.equal(m2.data.booking.can_move, false);
  const m3 = await post(`/api/bookings/${b.id}/move`, slots.find((s) => s.date !== another.date), client);
  assert.equal(m3.status, 400);
  assert.equal(m3.data.error, 'move_limit');

  // Мастер видит, что запись перенесли, и напоминание сброшено.
  const timurTok = await login('77051234567');
  const list = (await get(`/api/manage/bookings?master=${timur.id}&scope=upcoming`, timurTok)).data.bookings;
  const seen = list.find((x) => x.id === b.id);
  assert.equal(seen.date, another.date);
  assert.equal(seen.moved_from, first.date + ' ' + plus15.time);
  assert.equal(seen.reminded, false);

  // Отменённую запись перенести нельзя.
  const b2 = (await post('/api/bookings', { masterId: timur.id, serviceId: svc.id, ...slots[slots.length - 1] }, client)).data.booking;
  await post(`/api/bookings/${b2.id}/cancel`, {}, client);
  const mc = await post(`/api/bookings/${b2.id}/move`, slots[3], client);
  assert.equal(mc.data.error, 'cannot_move');
});

test('перенос: если мастер скрыл профиль — нельзя, понятная причина', async () => {
  const client = await login('77011111111');
  const aziza = (await get('/api/masters')).data.masters.find((m) => m.name === 'Азиза');
  const svc = (await get('/api/masters/' + aziza.id)).data.services[0];
  const slots = await freeSlots(aziza.id, 'service=' + svc.id, client);
  const b = (await post('/api/bookings', { masterId: aziza.id, serviceId: svc.id, ...slots[0] }, client)).data.booking;
  const azizaTok = await login('77079876543');
  await post(`/api/manage/masters/${aziza.id}/active`, { active: false }, azizaTok);
  const mine = (await get('/api/my/bookings', client)).data.bookings.find((x) => x.id === b.id);
  assert.equal(mine.can_move, false);
  const r = await post(`/api/bookings/${b.id}/move`, slots[1], client);
  assert.equal(r.data.error, 'master_unavailable');
  await post(`/api/manage/masters/${aziza.id}/active`, { active: true }, azizaTok);
});

test('салон без мастеров: виден клиентам с телефоном, пропадает из этого списка, когда появится мастер', async () => {
  const reg = await post('/api/register', { role: 'salon', name: 'Тест Салон', phone: '77070001122', password: '123456' });
  assert.equal(reg.status, 200);
  const salonTok = reg.data.token;
  const pending = (await get('/api/admin/providers?q=' + encodeURIComponent('тест салон'), admin)).data[0];
  assert.deepEqual(pending.missing, ['salon_profile', 'no_masters']);
  await post(`/api/admin/users/${pending.id}/approve`, {}, admin);

  // Пока адреса нет — клиентам не показываем.
  assert.equal((await get('/api/masters')).data.salons.some((s) => s.name === 'Тест Салон'), false);

  // Админ заполняет за салон (кабинет салона с ?salon=).
  const panel = (await get('/api/panel?salon=' + pending.id, admin)).data;
  assert.equal(panel.by_admin, true);
  assert.equal(panel.salon_complete, false);
  const saved = await put('/api/panel/salon?salon=' + pending.id, { name: 'Тест Салон', phone: '+7 707 000 11 22', city: 'Шымкент', address: 'ул. Абая, 1' }, admin);
  assert.equal(saved.status, 200);
  assert.equal(saved.data.city, 'Шымкент');

  const list = (await get('/api/masters')).data;
  const card = list.salons.find((s) => s.name === 'Тест Салон');
  assert.ok(card);
  assert.equal(card.phone, '77070001122');
  // Поиск и фильтр по городу работают и для салонов.
  assert.ok((await get('/api/masters?q=' + encodeURIComponent('абая'))).data.salons.some((s) => s.id === card.id));
  assert.equal((await get('/api/masters?city=' + encodeURIComponent('Сайрам'))).data.salons.some((s) => s.id === card.id), false);
  // Ссылка салона: ?salon=<id>.
  const only = (await get('/api/masters?salon=' + card.id)).data;
  assert.equal(only.salon.name, 'Тест Салон');
  assert.equal(only.masters.length, 0);
  assert.deepEqual(only.salons.map((s) => s.id), [card.id]);

  // В админке: не хватает только мастеров.
  const now = (await get('/api/admin/providers?q=' + encodeURIComponent('тест салон'), admin)).data[0];
  assert.deepEqual(now.missing, ['no_masters']);

  // Салон добавляет мастера и заполняет его — салон исчезает из «запись по телефону», мастер виден.
  const mid = (await post('/api/panel/masters', { name: 'Новый мастер' }, salonTok)).data.id;
  assert.deepEqual((await get('/api/admin/providers?q=' + encodeURIComponent('тест салон'), admin)).data[0].missing, ['masters_incomplete']);
  await put(`/api/manage/masters/${mid}/services`, { services: [{ name: 'Стрижка', price: 3000, duration: 30 }] }, salonTok);
  await put(`/api/manage/masters/${mid}/schedule`, { days: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: '09:00', end: '18:00' })) }, salonTok);
  const after = (await get('/api/masters?salon=' + card.id)).data;
  assert.equal(after.masters.length, 1, JSON.stringify((await get('/api/admin/providers?q=' + encodeURIComponent('тест салон'), admin)).data[0].missing));
  assert.equal(after.salons.length, 0);
  assert.deepEqual((await get('/api/admin/providers?q=' + encodeURIComponent('тест салон'), admin)).data[0].missing, []);
});

test('кабинет салона через ?salon= доступен только админу', async () => {
  const nur = await login('77021112233');
  const own = (await get('/api/panel?salon=1', nur)).data;
  assert.equal(own.by_admin, undefined); // салон видит только свой кабинет, параметр не действует
  const client = await login('77012222222');
  assert.equal((await get('/api/panel?salon=1', client)).status, 403);
  assert.equal((await put('/api/panel/salon?salon=1', { name: 'X' }, client)).status, 403);
});

test('мастер: подсказка админу, чего не хватает', async () => {
  const erbol = (await get('/api/admin/providers?q=' + encodeURIComponent('ербол'), admin)).data[0];
  assert.deepEqual(erbol.missing, ['profile', 'services', 'schedule']);
  const timur = (await get('/api/admin/providers?q=' + encodeURIComponent('тимур'), admin)).data[0];
  assert.deepEqual(timur.missing, []);
});

test('адрес приложения для ссылок и QR-кодов', async () => {
  const r = (await get('/api/app-url')).data;
  assert.equal(typeof r.url, 'string');
  assert.equal(r.public, false);
});
