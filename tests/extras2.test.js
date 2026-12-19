// Заметки о клиентах, расходы в кассе, сигнал о новых записях и подготовка к интернету.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createApp } from '../server/app.js';
import { config } from '../server/config.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barber-extras2-'));
const dbFile = path.join(tmp, 'demo.db');
let app, base, timur, aziza, salon, client, admin, mid, azizaMid, services, today;

before(async () => {
  execFileSync(process.execPath, [path.join(import.meta.dirname, '../server/seed-demo.js')], { env: { ...process.env, DB_FILE: dbFile } });
  app = createApp({ dbFile });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  timur = await login('77051234567');
  aziza = await login('77079876543');
  salon = await login('77021112233');
  client = await login('77011111111');
  admin = await login('77000000000', 'admin123');
  mid = (await get('/api/panel', timur)).data.master.id;
  azizaMid = (await get('/api/panel', aziza)).data.master.id;
  const d = (await get('/api/manage/masters/' + mid, timur)).data;
  services = d.services;
  today = d.today;
});
after(() => {
  app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function call(method, url, body, token, headers = {}) {
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null), headers: res.headers };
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

test('заметка о клиенте: видна в списке клиентов и в записях, чужой мастер её не видит', async () => {
  const s = services[0];
  const r = await post(`/api/manage/masters/${mid}/bookings`, {
    serviceIds: [s.id], date: today, time: '00:10', anyTime: true, clientName: 'Заметкин', clientPhone: '+7 701 555 44 33',
  }, timur);
  assert.equal(r.status, 200);
  const list = (await get(`/api/manage/clients?master=${mid}`, timur)).data.clients;
  const c = list.find((x) => x.phone === '77015554433');
  assert.equal(c.note, '');

  const saved = await put('/api/manage/client-note', { master: mid, key: c.key, note: '  Насадка 2, аллергия на краску ' }, timur);
  assert.equal(saved.status, 200);
  assert.equal(saved.data.note, 'Насадка 2, аллергия на краску');

  const again = (await get(`/api/manage/clients?master=${mid}`, timur)).data.clients.find((x) => x.key === c.key);
  assert.equal(again.note, 'Насадка 2, аллергия на краску');
  // Поиск по тексту заметки.
  const byNote = (await get(`/api/manage/clients?master=${mid}&q=аллергия`, timur)).data.clients;
  assert.ok(byNote.some((x) => x.key === c.key));
  // В записях дня заметка тоже видна.
  const day = (await get(`/api/manage/bookings?master=${mid}&scope=day&date=${today}`, timur)).data.bookings;
  assert.equal(day.find((b) => b.id === r.data.id).client_note, 'Насадка 2, аллергия на краску');

  // Другой мастер не может писать в заметки Тимура и не видит их.
  const foreign = await put('/api/manage/client-note', { master: mid, key: c.key, note: 'чужое' }, aziza);
  assert.equal(foreign.status, 404);
  const azizaClients = (await get(`/api/manage/clients?master=${azizaMid}`, aziza)).data.clients;
  assert.ok(!azizaClients.some((x) => x.note === 'Насадка 2, аллергия на краску'));
  // Клиент приложения — нет доступа.
  assert.equal((await put('/api/manage/client-note', { master: mid, key: c.key, note: 'x' }, client)).status, 403);
  // Пустой текст — заметка удаляется.
  await put('/api/manage/client-note', { master: 'all', key: c.key, note: '' }, timur);
  assert.equal((await get(`/api/manage/clients?master=${mid}`, timur)).data.clients.find((x) => x.key === c.key).note, '');
  // Плохой ключ.
  assert.equal((await put('/api/manage/client-note', { master: mid, key: 'x', note: 'a' }, timur)).data.error, 'bad_client');
});

test('заметка салона общая для всех его мастеров', async () => {
  const p = (await get('/api/panel', salon)).data;
  const m1 = p.masters[0].id;
  const svc = (await get('/api/manage/masters/' + m1, salon)).data.services[0];
  const r = await post(`/api/manage/masters/${m1}/bookings`, {
    serviceIds: [svc.id], date: today, time: '00:20', anyTime: true, clientName: 'Салонный клиент', clientPhone: '',
  }, salon);
  assert.equal(r.status, 200);
  const key = 'nсалонный клиент';
  assert.equal((await put('/api/manage/client-note', { master: 'all', key, note: 'Любит короче' }, salon)).status, 200);
  const one = (await get(`/api/manage/clients?master=${m1}`, salon)).data.clients.find((x) => x.key === key);
  assert.equal(one.note, 'Любит короче');
  // Админ в режиме «все» писать не может — нужно выбрать мастера.
  assert.equal((await put('/api/manage/client-note', { master: 'all', key, note: 'x' }, admin)).data.error, 'pick_master');
});

test('расходы: добавить, отчёт показывает прибыль, удалить, чужие не видны', async () => {
  // Оплаченная запись сегодня: 3000.
  const s = services[0];
  const b = await post(`/api/manage/masters/${mid}/bookings`, {
    serviceIds: [s.id], date: today, time: '03:00', anyTime: true, clientName: 'Платящий', clientPhone: '',
  }, timur);
  assert.equal((await post(`/api/bookings/${b.data.id}/pay`, { amount: 3000, method: 'cash' }, timur)).status, 200);

  const before = (await get(`/api/manage/cash?master=${mid}&period=${today}`, timur)).data;
  assert.equal(before.expenses_total, 0);
  assert.equal(before.profit, before.total);

  const e1 = await post('/api/manage/expenses', { master: mid, amount: 1200, category: 'materials', note: 'бритвы' }, timur);
  assert.equal(e1.status, 200);
  const e2 = await post('/api/manage/expenses', { master: 'all', amount: 500, category: 'other', date: today }, timur);
  assert.equal(e2.status, 200);

  const rep = (await get(`/api/manage/cash?master=${mid}&period=${today}`, timur)).data;
  assert.equal(rep.expenses_total, 1700);
  assert.equal(rep.expenses.materials, 1200);
  assert.equal(rep.profit, rep.total - 1700);
  const list = (await get(`/api/manage/expenses?master=all&period=week`, timur)).data;
  assert.equal(list.total, 1700);
  assert.equal(list.items.length, 2);

  // Проверки ввода.
  assert.equal((await post('/api/manage/expenses', { master: mid, amount: 0, category: 'rent' }, timur)).data.error, 'bad_amount');
  assert.equal((await post('/api/manage/expenses', { master: mid, amount: 10, category: 'cars' }, timur)).data.error, 'bad_category');
  assert.equal((await post('/api/manage/expenses', { master: mid, amount: 10, category: 'rent', date: plusDays(today, 40) }, timur)).data.error, 'bad_date');
  // Чужой мастер: не видит и не удаляет.
  assert.equal((await get(`/api/manage/expenses?master=${mid}&period=week`, aziza)).status, 404);
  assert.equal((await get(`/api/manage/expenses?master=all&period=week`, aziza)).data.total, 0);
  assert.equal((await del('/api/manage/expenses/' + e1.data.id, aziza)).status, 404);
  assert.equal((await post('/api/manage/expenses', { master: mid, amount: 10, category: 'rent' }, client)).status, 403);

  assert.equal((await del('/api/manage/expenses/' + e1.data.id, timur)).status, 200);
  assert.equal((await get(`/api/manage/cash?master=${mid}&period=${today}`, timur)).data.expenses_total, 500);
});

test('расходы салона: общие и по мастеру', async () => {
  const p = (await get('/api/panel', salon)).data;
  const [m1, m2] = p.masters.map((m) => m.id);
  await post('/api/manage/expenses', { master: 'all', amount: 50000, category: 'rent' }, salon);
  await post('/api/manage/expenses', { master: m1, amount: 2000, category: 'materials' }, salon);
  const all = (await get('/api/manage/cash?master=all&period=month', salon)).data;
  assert.equal(all.expenses_total, 52000);
  const one = (await get(`/api/manage/cash?master=${m1}&period=month`, salon)).data;
  assert.equal(one.expenses_total, 2000);
  if (m2) assert.equal((await get(`/api/manage/cash?master=${m2}&period=month`, salon)).data.expenses_total, 0);
  // Мастер Тимур не видит расходы салона.
  assert.equal((await get('/api/manage/cash?master=all&period=month', timur)).data.expenses.rent, undefined);
});

test('сигнал: новая запись, перенос и отмена клиентом видны мастеру, свои записи из кассы — нет', async () => {
  const first = (await get('/api/manage/pulse', timur)).data;
  assert.deepEqual(first.events, []);
  assert.match(first.now, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  // Время в базе с точностью до секунды — ждём следующую секунду.
  await new Promise((r) => setTimeout(r, 1100));
  const since = first.now;

  // Мастер сам записал по звонку — это не новость для него.
  await post(`/api/manage/masters/${mid}/bookings`, { serviceIds: [services[0].id], date: today, time: '01:30', anyTime: true, clientName: 'Сам', clientPhone: '' }, timur);
  assert.equal((await get('/api/manage/pulse?since=' + encodeURIComponent(since), timur)).data.events.length, 0);

  // Клиент записался онлайн.
  let date, slots;
  for (let i = 2; i < 12; i++) {
    date = plusDays(today, i);
    slots = (await get(`/api/masters/${mid}/slots?date=${date}&service=${services[0].id}`, client)).data.slots?.filter((s) => s.free) || [];
    if (slots.length >= 2) break;
  }
  const bk = await post('/api/bookings', { masterId: mid, serviceId: services[0].id, date, time: slots[0].time }, client);
  assert.equal(bk.status, 200);
  let ev = (await get('/api/manage/pulse?since=' + encodeURIComponent(since), timur)).data.events;
  assert.equal(ev.length, 1);
  assert.equal(ev[0].type, 'new');
  assert.equal(ev[0].booking_id, bk.data.booking.id);
  // Другой мастер этого не видит.
  assert.equal((await get('/api/manage/pulse?since=' + encodeURIComponent(since), aziza)).data.events.length, 0);

  // Перенос и отмена.
  assert.equal((await post(`/api/bookings/${bk.data.booking.id}/move`, { date, time: slots[1].time }, client)).status, 200);
  assert.equal((await post(`/api/bookings/${bk.data.booking.id}/cancel`, {}, client)).status, 200);
  ev = (await get('/api/manage/pulse?since=' + encodeURIComponent(since), timur)).data.events;
  assert.deepEqual(ev.map((e) => e.type).sort(), ['cancelled', 'moved', 'new']);

  // Клиенту сигнал недоступен.
  assert.equal((await get('/api/manage/pulse', client)).status, 403);
});

test('подготовка к интернету: проверка «жив ли сайт», вход устаревает, лимит регистраций', async () => {
  const h = await get('/api/health');
  assert.equal(h.status, 200);
  assert.equal(h.data.ok, true);

  // Старый, давно не использованный вход перестаёт работать.
  const tok = await login('77012222222');
  app.db.run("UPDATE sessions SET last_used = datetime('now', ?) WHERE token = ?", `-${config.sessionDays + 1} days`, tok);
  assert.equal((await get('/api/me', tok)).status, 401);
  // Свежий вход работает, а чистка удаляет только старые.
  const fresh = await login('77012222222');
  app.db.run("INSERT INTO sessions(token, user_id, created_at) VALUES('old1', 1, datetime('now', '-400 days'))");
  assert.ok(app.cleanupSessions() >= 1);
  assert.equal((await get('/api/me', fresh)).status, 200);

  // Регистрации с одного адреса ограничены.
  let last;
  for (let i = 0; i < 21; i++) {
    last = await post('/api/register', { role: 'client', name: 'Бот ' + i, phone: '+7 702 000 00 ' + String(i).padStart(2, '0'), password: '123456' });
  }
  assert.equal(last.status, 429);
  assert.equal(last.data.error, 'too_many_attempts');
});
