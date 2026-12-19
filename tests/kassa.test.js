// Касса мастера: несколько услуг, любое время без двойной записи, «пришёл сейчас», оплата, свои клиенты, отчёт.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createApp } from '../server/app.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barber-kassa-'));
const dbFile = path.join(tmp, 'demo.db');
let app, base, timur, aziza, salon, client, mid, services, today;

before(async () => {
  execFileSync(process.execPath, [path.join(import.meta.dirname, '../server/seed-demo.js')], { env: { ...process.env, DB_FILE: dbFile } });
  app = createApp({ dbFile });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  timur = await login('77051234567');
  aziza = await login('77079876543');
  salon = await login('77021112233');
  client = await login('77011111111');
  mid = (await get('/api/panel', timur)).data.master.id;
  const d = (await get('/api/manage/masters/' + mid, timur)).data;
  services = d.services;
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
const del = (u, tok) => call('DELETE', u, undefined, tok);
async function login(phone, password = '123456') {
  return (await call('POST', '/api/login', { phone, password })).data.token;
}
const plusDays = (date, n) => {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const book = (body, tok = timur) =>
  post(`/api/manage/masters/${mid}/bookings`, { clientName: 'Касса Тест', clientPhone: '+7 701 777 88 99', ...body }, tok);
const dayList = async (date, tok = timur) => (await get(`/api/manage/bookings?master=${mid}&scope=day&date=${date}`, tok)).data.bookings;

test('несколько услуг сразу: цена и время складываются, свободное время считается по общей длительности', async () => {
  const [a, b] = services;
  const dur = a.duration + b.duration;
  let date, free;
  for (let i = 1; i < 10 && !free; i++) {
    date = plusDays(today, i);
    free = (await get(`/api/manage/masters/${mid}/slots?date=${date}&duration=${dur}`, timur)).data.slots.find((s) => s.free);
  }
  assert.ok(free, 'есть свободное время');
  const r = await book({ serviceIds: [a.id, b.id], date, time: free.time });
  assert.equal(r.status, 200);
  const row = (await dayList(date)).find((x) => x.id === r.data.id);
  assert.equal(row.service_name, `${a.name} + ${b.name}`);
  assert.equal(row.price, a.price + b.price);
  const toMin = (s) => +s.slice(0, 2) * 60 + +s.slice(3);
  assert.equal(toMin(row.end) - toMin(row.start), dur);
  // Это время теперь занято и для онлайн-записи.
  const again = (await get(`/api/manage/masters/${mid}/slots?date=${date}&duration=${dur}`, timur)).data.slots;
  assert.equal(again.find((s) => s.time === free.time).free, false);
  // Чужая услуга — нельзя.
  const foreign = await book({ serviceIds: [a.id, 999999], date, time: '05:00', anyTime: true });
  assert.equal(foreign.status, 400);
  assert.equal(foreign.data.error, 'service_required');
});

test('любое время: вне графика можно, поверх другого клиента — нельзя', async () => {
  const s = services.find((x) => x.duration >= 30);
  // Рабочий день мастера (с свободным временем для онлайн-записи), начиная с 4-го дня.
  let date;
  for (let i = 4; i < 14; i++) {
    date = plusDays(today, i);
    const sl = (await get(`/api/masters/${mid}/slots?date=${date}&service=${s.id}`, client)).data.slots || [];
    if (sl.some((x) => x.free && x.time >= '12:00')) break;
  }
  const early = await book({ serviceIds: [s.id], date, time: '05:00', anyTime: true });
  assert.equal(early.status, 200, JSON.stringify(early.data));
  // Пересекается с только что записанным — ошибка с временем занятого клиента.
  const clash = await book({ serviceIds: [s.id], date, time: '05:10', anyTime: true });
  assert.equal(clash.status, 409);
  assert.equal(clash.data.error, 'busy_at');
  assert.equal(clash.data.from, '05:00');
  // Сразу после — можно.
  const end = (await dayList(date)).find((x) => x.id === early.data.id).end;
  const next = await book({ serviceIds: [s.id], date, time: end, anyTime: true });
  assert.equal(next.status, 200);
  // Поверх онлайн-записи клиента — нельзя.
  const online = (await get(`/api/masters/${mid}/slots?date=${date}&service=${s.id}`, client)).data.slots.find((x) => x.free);
  const ob = await post('/api/bookings', { masterId: mid, serviceId: s.id, date, time: online.time }, client);
  assert.equal(ob.status, 200);
  const over = await book({ serviceIds: [s.id], date, time: online.time, anyTime: true });
  assert.equal(over.status, 409);
  assert.equal(over.data.error, 'busy_at');
  // После полуночи заканчиваться нельзя; прошедшие дни — нельзя.
  const late = await book({ serviceIds: [s.id], date, time: '23:50', anyTime: true });
  assert.equal(late.data.error, 'past_midnight');
  const past = await book({ serviceIds: [s.id], date: plusDays(today, -1), time: '12:00', anyTime: true });
  assert.equal(past.data.error, 'bad_date');
});

test('пришёл сейчас и оплата: сумму можно изменить, оплаченную запись нельзя отменить, отчёт считает деньги', async () => {
  const s = services[0];
  // Сегодня задним числом (рано утром) — как «пришёл и уже подстригли».
  const r = await book({ serviceIds: [s.id], date: today, time: '00:05', anyTime: true, clientName: 'Пришёл сам', clientPhone: '' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const id = r.data.id;

  // Будущую запись оплатить нельзя.
  const fut = await book({ serviceIds: [s.id], date: plusDays(today, 20), time: '03:00', anyTime: true });
  assert.equal((await post(`/api/bookings/${fut.data.id}/pay`, { amount: 100, method: 'cash' }, timur)).data.error, 'cannot_pay_future');

  // Проверки суммы и способа.
  assert.equal((await post(`/api/bookings/${id}/pay`, { amount: -5, method: 'cash' }, timur)).data.error, 'bad_amount');
  assert.equal((await post(`/api/bookings/${id}/pay`, { amount: 100, method: 'bitcoin' }, timur)).data.error, 'bad_pay_method');
  // Чужой мастер и клиент оплатить не могут.
  assert.equal((await post(`/api/bookings/${id}/pay`, { amount: 100, method: 'cash' }, aziza)).status, 403);
  assert.equal((await post(`/api/bookings/${id}/pay`, { amount: 100, method: 'cash' }, client)).status, 403);

  const amount = s.price - 500; // скидка
  const paid = await post(`/api/bookings/${id}/pay`, { amount, method: 'kaspi' }, timur);
  assert.equal(paid.status, 200);
  const row = (await dayList(today)).find((x) => x.id === id);
  assert.equal(row.paid_amount, amount);
  assert.equal(row.pay_method, 'kaspi');
  assert.equal(row.raw_status, 'done', 'оплатил — значит пришёл');
  assert.equal(row.can_cancel, false);

  // Оплаченную нельзя отменить или отметить «не пришёл».
  assert.equal((await post(`/api/bookings/${id}/cancel`, { reason: 'x' }, timur)).data.error, 'is_paid');
  assert.equal((await post(`/api/bookings/${id}/status`, { status: 'no_show' }, timur)).data.error, 'is_paid');

  // Отчёт за день: деньги по способам.
  const cash = (await get(`/api/manage/cash?master=${mid}&period=${today}`, timur)).data;
  assert.equal(cash.total, amount);
  assert.equal(cash.methods.kaspi, amount);
  assert.equal(cash.paid_count, 1);
  // Салон видит свою кассу, но не чужую.
  assert.equal((await get(`/api/manage/cash?master=all&period=week`, salon)).status, 200);
  assert.equal((await get(`/api/manage/cash?master=${mid}&period=week`, salon)).status, 404);

  // Отмена оплаты — сумма уходит из кассы, запись снова можно менять.
  assert.equal((await del(`/api/bookings/${id}/pay`, timur)).status, 200);
  const after = (await get(`/api/manage/cash?master=${mid}&period=${today}`, timur)).data;
  assert.equal(after.total, 0);
  assert.equal((await dayList(today)).find((x) => x.id === id).paid_amount, null);
});

test('свои клиенты: онлайн и из кассы, поиск по номеру, без чужих мастеров', async () => {
  const r = (await get(`/api/manage/clients?master=${mid}`, timur)).data;
  assert.ok(r.clients.length >= 3);
  const guest = r.clients.find((c) => c.phone === '77017778899');
  assert.ok(guest, 'клиент из кассы есть в списке');
  assert.equal(guest.name, 'Касса Тест');
  assert.ok(guest.next, 'видна следующая запись');
  // Онлайн-клиент с прошлыми визитами (из демо-данных).
  const regular = r.clients.find((c) => c.phone === '77011111111');
  assert.ok(regular && regular.visits >= 1);
  // Поиск по части номера.
  const found = (await get(`/api/manage/clients?master=${mid}&q=7778`, timur)).data.clients;
  assert.deepEqual(found.map((c) => c.phone), ['77017778899']);
  // У другого мастера этих клиентов нет, чужой список не открыть.
  const other = (await get('/api/manage/clients?master=all', aziza)).data.clients;
  assert.ok(!other.some((c) => c.phone === '77017778899'));
  assert.equal((await get(`/api/manage/clients?master=${mid}`, aziza)).status, 404);
  assert.equal((await get(`/api/manage/clients?master=${mid}`, client)).status, 403);
});
