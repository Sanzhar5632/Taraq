// Автотесты сервера: node --test tests/
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { setClock, addDays, weekdayOf } from '../server/util.js';
import { backupNow, backupDir } from '../server/backup.js';
import { DatabaseSync } from 'node:sqlite';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barber-test-'));
let app, base;

// "Сейчас" для тестов: 2027-03-01 (понедельник) 08:00 по Шымкенту (= 03:00 UTC)
const START = Date.parse('2027-03-01T03:00:00Z');
let now = START;
const TODAY = '2027-03-01';
const TOMORROW = '2027-03-02';

before(async () => {
  setClock(() => now);
  app = createApp({ dbFile: path.join(tmp, 'test.db') });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});
after(() => {
  setClock(null);
  app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function call(method, url, body, token) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}
const get = (u, t) => call('GET', u, undefined, t);
const post = (u, b, t) => call('POST', u, b ?? {}, t);
const put = (u, b, t) => call('PUT', u, b, t);
const del = (u, t) => call('DELETE', u, undefined, t);

const S = {}; // общее состояние между тестами

test('первый запуск: создание суперадмина', async () => {
  assert.equal((await get('/api/setup')).data.needed, true);
  const r = await post('/api/setup', { name: 'Админ', phone: '+7 700 000 00 00', password: 'admin123' });
  assert.equal(r.status, 200);
  S.admin = r.data.token;
  assert.equal(r.data.me.user.role, 'admin');
  assert.equal((await get('/api/setup')).data.needed, false);
  const again = await post('/api/setup', { name: 'X', phone: '77000000001', password: 'admin123' });
  assert.equal(again.status, 403);
});

test('время сервера — по Шымкенту', async () => {
  const r = await get('/api/time');
  assert.deepEqual(r.data, { date: TODAY, minutes: 8 * 60 });
});

test('регистрация: проверки и роли', async () => {
  assert.equal((await post('/api/register', { role: 'client', name: 'А', phone: '123', password: 'secret1' })).data.error, 'bad_phone');
  assert.equal((await post('/api/register', { role: 'client', name: 'А', phone: '87011111111', password: '123' })).data.error, 'short_password');
  assert.equal((await post('/api/register', { role: 'admin', name: 'А', phone: '87011111111', password: 'secret1' })).data.error, 'bad_role');

  const c1 = await post('/api/register', { role: 'client', name: 'Айгерим Ахметова', phone: '8 701 111 11 11', password: 'secret1' });
  assert.equal(c1.status, 200);
  assert.equal(c1.data.me.user.phone, '77011111111');
  S.client1 = c1.data.token;

  // тот же номер в другом формате — занят
  const dup = await post('/api/register', { role: 'client', name: 'B', phone: '+7(701)111-11-11', password: 'secret1' });
  assert.equal(dup.status, 409);

  S.client2 = (await post('/api/register', { role: 'client', name: 'Бекзат', phone: '77012222222', password: 'secret2' })).data.token;

  const m = await post('/api/register', { role: 'master', name: 'Тимур', phone: '77013333333', password: 'master1' });
  assert.equal(m.data.me.user.status, 'pending');
  S.master = m.data.token;
  S.masterUserId = m.data.me.user.id;
  S.masterId = m.data.me.master_id;
  assert.ok(S.masterId);

  const s = await post('/api/register', { role: 'salon', name: 'Салон Шарм', phone: '77014444444', password: 'salon12' });
  S.salon = s.data.token;
  S.salonUserId = s.data.me.user.id;
});

test('вход по телефону в любом формате, неверный пароль', async () => {
  const ok = await post('/api/login', { phone: '8 (701) 111-11-11', password: 'secret1' });
  assert.equal(ok.status, 200);
  const badPw = await post('/api/login', { phone: '77011111111', password: 'wrong' });
  assert.equal(badPw.status, 401);
  assert.equal(badPw.data.error, 'bad_credentials');
  // Пароль, вставленный из буфера обмена с пробелом в конце, всё равно подходит.
  const pasted = await post('/api/login', { phone: '77011111111', password: ' secret1 ' });
  assert.equal(pasted.status, 200);
  const partial = await post('/api/login', { phone: '77011111111', password: 'secret' });
  assert.equal(partial.status, 401);
});

test('мастер на проверке не может заполнять профиль', async () => {
  const p = await get('/api/panel', S.master);
  assert.equal(p.data.status, 'pending');
  const r = await put(`/api/manage/masters/${S.masterId}`, { name: 'X' }, S.master);
  assert.equal(r.status, 403);
  assert.equal(r.data.error, 'account_pending');
});

test('доступ к админке только у суперадмина', async () => {
  assert.equal((await get('/api/admin/stats', S.client1)).status, 403);
  assert.equal((await get('/api/admin/stats', S.master)).status, 403);
  assert.equal((await get('/api/admin/stats')).status, 401);
  const st = await get('/api/admin/stats', S.admin);
  assert.equal(st.data.pending, 2);
});

test('админ одобряет мастера, отклоняет и потом одобряет салон', async () => {
  const list = await get('/api/admin/providers?status=pending', S.admin);
  assert.equal(list.data.length, 2);
  assert.equal((await post(`/api/admin/users/${S.masterUserId}/approve`, {}, S.admin)).status, 200);
  await post(`/api/admin/users/${S.salonUserId}/reject`, { reason: 'Нет адреса' }, S.admin);
  let p = await get('/api/panel', S.salon);
  assert.equal(p.data.status, 'rejected');
  assert.equal(p.data.reject_reason, 'Нет адреса');
  // салон подаёт заявку заново
  assert.equal((await post('/api/me/reapply', {}, S.salon)).data.user.status, 'pending');
  await post(`/api/admin/users/${S.salonUserId}/approve`, {}, S.admin);
  p = await get('/api/panel', S.salon);
  assert.equal(p.data.status, 'active');
  assert.equal(p.data.kind, 'salon');
});

test('мастер заполняет профиль, услуги, график — и становится виден', async () => {
  let p = await get('/api/panel', S.master);
  assert.equal(p.data.master.visible, false);

  // до заполнения клиенты его не видят
  assert.equal((await get('/api/masters')).data.masters.length, 0);
  assert.equal((await get(`/api/masters/${S.masterId}`)).status, 404);

  let r = await put(`/api/manage/masters/${S.masterId}`, {
    name: 'Тимур', phone: '87013333333', whatsapp: '', city: 'Шымкент', address: 'ул. Байтурсынова 10',
    map_url: 'javascript:alert(1)', gender: 'men',
  }, S.master);
  assert.equal(r.data.error, 'bad_url');
  r = await put(`/api/manage/masters/${S.masterId}`, {
    name: 'Тимур', phone: '87013333333', city: 'Шымкент', address: 'ул. Байтурсынова 10', map_url: 'https://2gis.kz/x', gender: 'men',
    description: 'Мужские стрижки',
  }, S.master);
  assert.equal(r.status, 200);
  assert.equal(r.data.checklist.profile, true);

  r = await put(`/api/manage/masters/${S.masterId}/services`, {
    services: [
      { name: 'Мужская стрижка', price: 3000, duration: 60 },
      { name: 'Борода', price: 1500, duration: 30 },
    ],
  }, S.master);
  assert.equal(r.data.services.length, 2);
  S.svcHaircut = r.data.services[0].id;
  S.svcBeard = r.data.services[1].id;

  // неправильные часы
  r = await put(`/api/manage/masters/${S.masterId}/schedule`, { days: [{ weekday: 0, start: '18:00', end: '09:00' }] }, S.master);
  assert.equal(r.data.error, 'bad_hours');
  r = await put(`/api/manage/masters/${S.masterId}/schedule`, { days: [{ weekday: 0, start: '09:00', end: '18:00', break_start: '08:00', break_end: '10:00' }] }, S.master);
  assert.equal(r.data.error, 'bad_break');

  // Пн–Пт 09:00–18:00, перерыв 13:00–14:00; во вторник работает в другом месте; суббота до 14:00
  const days = [0, 1, 2, 3, 4].map((wd) => ({
    weekday: wd, start: '09:00', end: '18:00', break_start: '13:00', break_end: '14:00',
    location: wd === 1 ? 'Сайрам, ул. Юлдашева 5' : '',
  }));
  days.push({ weekday: 5, start: '10:00', end: '14:00' });
  r = await put(`/api/manage/masters/${S.masterId}/schedule`, { days }, S.master);
  assert.equal(r.status, 200);
  assert.equal(r.data.visible, true);

  const list = await get('/api/masters');
  assert.equal(list.data.masters.length, 1);
  const m = list.data.masters[0];
  assert.equal(m.min_price, 1500);
  // Сейчас 08:00 понедельника, мастер начинает в 09:00
  assert.deepEqual(m.next_free, { date: TODAY, time: '09:00' });
});

test('публичный профиль не показывает телефон мастера', async () => {
  const r = await get(`/api/masters/${S.masterId}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.master.phone, undefined);
  assert.equal(r.data.schedule.length, 6);
});

test('слоты: перерыв скрыт, место работы по дням', async () => {
  const r = await get(`/api/masters/${S.masterId}/slots?date=${TOMORROW}&service=${S.svcHaircut}`);
  assert.equal(r.data.working, true);
  const times = r.data.slots.map((s) => s.time);
  // услуга 60 мин, шаг 15 мин: 09:00..12:00 и 14:00..17:00, без 12:15..13:45 (перерыв 13–14)
  const grid = (from, to) => { const out = []; for (let m = from; m <= to; m += 15) out.push(String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0')); return out; };
  assert.deepEqual(times, [...grid(9 * 60, 12 * 60), ...grid(14 * 60, 17 * 60)]);
  // несколько услуг сразу: длительность складывается (60 + ещё одна услуга) — последнее время раньше
  const svcs = (await get(`/api/masters/${S.masterId}`)).data.services;
  const other = svcs.find((x) => x.id !== S.svcHaircut);
  if (other) {
    const both = await get(`/api/masters/${S.masterId}/slots?date=${TOMORROW}&services=${S.svcHaircut},${other.id}`);
    const last = both.data.slots.at(-1).time;
    const [hh, mm] = last.split(':').map(Number);
    assert.equal(hh * 60 + mm, 18 * 60 - 60 - other.duration - ((18 * 60 - 60 - other.duration) % 15));
  }
  assert.equal(r.data.location, 'Сайрам, ул. Юлдашева 5'); // вторник
  const mon = await get(`/api/masters/${S.masterId}/slots?date=${addDays(TODAY, 7)}&service=${S.svcHaircut}`);
  assert.equal(mon.data.location, 'ул. Байтурсынова 10');
  const sun = await get(`/api/masters/${S.masterId}/slots?date=${addDays(TODAY, 6)}&service=${S.svcHaircut}`);
  assert.equal(weekdayOf(addDays(TODAY, 6)), 6);
  assert.equal(sun.data.working, false);
});

test('бронирование: занятое время видно другим и не бронируется повторно', async () => {
  // мастер не может записываться как клиент
  assert.equal((await post('/api/bookings', { masterId: S.masterId, serviceId: S.svcHaircut, date: TOMORROW, time: '10:00' }, S.master)).status, 403);
  // без входа нельзя
  assert.equal((await post('/api/bookings', { masterId: S.masterId, serviceId: S.svcHaircut, date: TOMORROW, time: '10:00' })).status, 401);

  const b = await post('/api/bookings', { masterId: S.masterId, serviceId: S.svcHaircut, date: TOMORROW, time: '10:00', note: 'Коротко' }, S.client1);
  assert.equal(b.status, 200);
  assert.equal(b.data.booking.end, '11:00');
  assert.equal(b.data.booking.phone, '77013333333'); // после записи клиент видит телефон
  assert.equal(b.data.booking.whatsapp, '77013333333');
  assert.equal(b.data.booking.location, 'Сайрам, ул. Юлдашева 5');
  S.booking1 = b.data.booking.id;

  const slots = await get(`/api/masters/${S.masterId}/slots?date=${TOMORROW}&service=${S.svcHaircut}`, S.client2);
  const map = Object.fromEntries(slots.data.slots.map((s) => [s.time, s.free]));
  assert.equal(map['09:00'], true); // 09:00–10:00 не пересекается
  assert.equal(map['09:30'], false); // пересекается с 10:00–11:00
  assert.equal(map['10:00'], false);
  assert.equal(map['10:30'], false);
  assert.equal(map['11:00'], true); // "если кто-то занял 10:00, можно на 11:00"

  const dup = await post('/api/bookings', { masterId: S.masterId, serviceId: S.svcHaircut, date: TOMORROW, time: '10:30' }, S.client2);
  assert.equal(dup.status, 409);
  assert.equal(dup.data.error, 'slot_taken');

  const ok = await post('/api/bookings', { masterId: S.masterId, serviceId: S.svcBeard, date: TOMORROW, time: '11:00' }, S.client2);
  assert.equal(ok.status, 200);
  S.booking2 = ok.data.booking.id;
});

test('нельзя записаться в прошлое, в выходной, в перерыв', async () => {
  const past = await post('/api/bookings', { masterId: S.masterId, serviceId: S.svcHaircut, date: addDays(TODAY, -1), time: '10:00' }, S.client2);
  assert.equal(past.data.error, 'bad_date');
  const sunday = await post('/api/bookings', { masterId: S.masterId, serviceId: S.svcHaircut, date: addDays(TODAY, 6), time: '10:00' }, S.client2);
  assert.equal(sunday.data.error, 'slot_taken');
  const lunch = await post('/api/bookings', { masterId: S.masterId, serviceId: S.svcHaircut, date: TOMORROW, time: '13:00' }, S.client2);
  assert.equal(lunch.data.error, 'slot_taken');
  const far = await post('/api/bookings', { masterId: S.masterId, serviceId: S.svcHaircut, date: addDays(TODAY, 40), time: '10:00' }, S.client2);
  assert.equal(far.data.error, 'bad_date');
});

test('лимит активных записей у клиента', async () => {
  // у client2 уже 1 запись, лимит 3
  for (const t of ['14:00', '15:00']) {
    assert.equal((await post('/api/bookings', { masterId: S.masterId, serviceId: S.svcHaircut, date: TOMORROW, time: t }, S.client2)).status, 200);
  }
  const r = await post('/api/bookings', { masterId: S.masterId, serviceId: S.svcHaircut, date: TOMORROW, time: '16:00' }, S.client2);
  assert.equal(r.data.error, 'too_many_bookings');
  assert.equal(r.data.max, 3);
});

test('выходной день (отгул) закрывает запись', async () => {
  const d = addDays(TODAY, 2); // среда
  assert.equal((await post(`/api/manage/masters/${S.masterId}/daysoff`, { date: d }, S.master)).status, 200);
  const r = await get(`/api/masters/${S.masterId}/slots?date=${d}&service=${S.svcHaircut}`);
  assert.equal(r.data.working, false);
  await del(`/api/manage/masters/${S.masterId}/daysoff/${d}`, S.master);
  assert.equal((await get(`/api/masters/${S.masterId}/slots?date=${d}&service=${S.svcHaircut}`)).data.working, true);
});

test('отмена клиентом освобождает время; чужую запись отменить нельзя', async () => {
  const foreign = await post(`/api/bookings/${S.booking1}/cancel`, {}, S.client2);
  assert.equal(foreign.status, 404);
  const r = await post(`/api/bookings/${S.booking1}/cancel`, { reason: 'Заболел' }, S.client1);
  assert.equal(r.status, 200);
  const slots = await get(`/api/masters/${S.masterId}/slots?date=${TOMORROW}&service=${S.svcHaircut}`);
  assert.equal(slots.data.slots.find((s) => s.time === '10:00').free, true);
  const again = await post(`/api/bookings/${S.booking1}/cancel`, {}, S.client1);
  assert.equal(again.data.error, 'cannot_cancel');
  const my = await get('/api/my/bookings', S.client1);
  assert.equal(my.data.bookings[0].status, 'cancelled');
  assert.equal(my.data.bookings[0].cancelled_by, 'client');
});

test('мастер видит записи с телефоном клиента, может добавить запись вручную', async () => {
  const r = await get(`/api/manage/bookings?master=${S.masterId}&scope=upcoming`, S.master);
  const b2 = r.data.bookings.find((b) => b.id === S.booking2);
  assert.equal(b2.client_name, 'Бекзат');
  assert.equal(b2.client_phone, '77012222222');

  const manual = await post(`/api/manage/masters/${S.masterId}/bookings`, {
    serviceId: S.svcHaircut, date: TOMORROW, time: '09:00', clientName: 'Дедушка Ерлан', clientPhone: '87015555555',
  }, S.master);
  assert.equal(manual.status, 200);
  const slots = await get(`/api/masters/${S.masterId}/slots?date=${TOMORROW}&service=${S.svcBeard}`);
  assert.equal(slots.data.slots.find((s) => s.time === '09:00').free, false);

  // чужой мастер/клиент не может управлять
  assert.equal((await get(`/api/manage/masters/${S.masterId}`, S.client1)).status, 403);
  assert.equal((await get(`/api/manage/masters/${S.masterId}`, S.salon)).status, 404);
});

test('отзыв — только после визита и один раз', async () => {
  const early = await post(`/api/bookings/${S.booking2}/review`, { rating: 5, text: 'Отлично' }, S.client2);
  assert.equal(early.data.error, 'cannot_review_yet');

  // перематываем время на послезавтра
  now = START + 2 * 86400000;
  const my = await get('/api/my/bookings', S.client2);
  const b = my.data.bookings.find((x) => x.id === S.booking2);
  assert.equal(b.status, 'done');
  assert.equal(b.can_review, true);
  assert.equal(b.can_cancel, false);

  // отменить прошедшую запись нельзя
  assert.equal((await post(`/api/bookings/${S.booking2}/cancel`, {}, S.client2)).data.error, 'too_late_to_cancel');

  assert.equal((await post(`/api/bookings/${S.booking2}/review`, { rating: 9 }, S.client2)).data.error, 'bad_rating');
  assert.equal((await post(`/api/bookings/${S.booking2}/review`, { rating: 5, text: 'Отлично' }, S.client2)).status, 200);
  assert.equal((await post(`/api/bookings/${S.booking2}/review`, { rating: 4 }, S.client2)).data.error, 'already_reviewed');

  const prof = await get(`/api/masters/${S.masterId}`);
  assert.equal(prof.data.rating, 5);
  assert.equal(prof.data.reviews, 1);
  assert.equal(prof.data.review_list[0].client_name, 'Бекзат');

  // админ скрывает отзыв
  const rv = await get('/api/admin/reviews', S.admin);
  await post(`/api/admin/reviews/${rv.data[0].id}/hidden`, { hidden: true }, S.admin);
  const hiddenProf = await get(`/api/masters/${S.masterId}`);
  assert.equal(hiddenProf.data.review_list.length, 0);
  assert.equal(hiddenProf.data.reviews, 0);
  now = START;
});

test('салон: добавляет мастеров, мастер берёт адрес и телефон салона', async () => {
  let r = await put('/api/panel/salon', { name: 'Салон Шарм', phone: '87014444444', city: 'Сайрам', address: 'ул. Кожанова 1' }, S.salon);
  assert.equal(r.status, 200);
  r = await post('/api/panel/masters', { name: 'Гульнара' }, S.salon);
  const mid = r.data.id;
  S.salonMaster = mid;
  r = await put(`/api/manage/masters/${mid}`, { name: 'Гульнара', gender: 'women' }, S.salon);
  assert.equal(r.data.checklist.profile, true); // телефон/адрес взяты из салона
  await put(`/api/manage/masters/${mid}/services`, { services: [{ name: 'Женская стрижка', price: 5000, duration: 90 }] }, S.salon);
  await put(`/api/manage/masters/${mid}/schedule`, { days: [{ weekday: 1, start: '10:00', end: '20:00' }] }, S.salon);

  const list = await get('/api/masters?city=сайрам');
  assert.equal(list.data.masters.length, 1);
  assert.equal(list.data.masters[0].salon_name, 'Салон Шарм');
  assert.equal((await get('/api/masters?gender=women')).data.masters.length, 1);
  assert.equal((await get('/api/masters?gender=men')).data.masters.length, 1);
  assert.equal((await get('/api/masters?q=борода')).data.masters.length, 1);
  assert.deepEqual((await get('/api/cities')).data, ['Сайрам', 'Шымкент']);

  // запись к мастеру салона: в контактах — телефон салона
  const b = await post('/api/bookings', { masterId: mid, serviceId: (await get(`/api/masters/${mid}`)).data.services[0].id, date: TOMORROW, time: '10:00' }, S.client1);
  assert.equal(b.data.booking.phone, '77014444444');
  assert.equal(b.data.booking.location, 'ул. Кожанова 1');

  // мастера с будущими записями удалить нельзя
  assert.equal((await post(`/api/panel/masters/${mid}/remove`, {}, S.salon)).data.error, 'has_future_bookings');
  // салон видит все записи салона
  assert.equal((await get('/api/manage/bookings?master=all&scope=upcoming', S.salon)).data.bookings.length, 1);
  // частный мастер не может управлять мастером салона
  assert.equal((await get(`/api/manage/masters/${mid}`, S.master)).status, 404);
});

test('блокировка: заблокированный мастер скрыт, клиент не может записаться', async () => {
  await post(`/api/admin/users/${S.masterUserId}/block`, {}, S.admin);
  assert.equal((await get('/api/masters')).data.masters.length, 1);
  await post(`/api/admin/users/${S.masterUserId}/unblock`, {}, S.admin);
  assert.equal((await get('/api/masters')).data.masters.length, 2);

  const clients = await get('/api/admin/clients?q=айгерим', S.admin);
  assert.equal(clients.data.length, 1);
  await post(`/api/admin/users/${clients.data[0].id}/block`, {}, S.admin);
  const r = await post('/api/bookings', { masterId: S.masterId, serviceId: S.svcHaircut, date: TOMORROW, time: '16:00' }, S.client1);
  assert.equal(r.data.error, 'account_blocked');
  await post(`/api/admin/users/${clients.data[0].id}/unblock`, {}, S.admin);
});

test('мастер в отпуске (скрыт) не виден', async () => {
  await post(`/api/manage/masters/${S.masterId}/active`, { active: false }, S.master);
  assert.equal((await get('/api/masters')).data.masters.length, 1);
  await post(`/api/manage/masters/${S.masterId}/active`, { active: true }, S.master);
});

test('фото: принимается только картинка', async () => {
  const bad = await post(`/api/manage/masters/${S.masterId}/photo`, { dataUrl: 'data:image/png;base64,' + Buffer.from('hello').toString('base64') }, S.master);
  assert.equal(bad.data.error, 'bad_image');
  // минимальный PNG 1x1
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const ok = await post(`/api/manage/masters/${S.masterId}/photo`, { dataUrl: 'data:image/png;base64,' + png }, S.master);
  assert.equal(ok.status, 200);
  const img = await fetch(base + ok.data.photo);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
});

test('статика: защита от выхода из папки', async () => {
  const r = await fetch(base + '/..%2fserver%2fconfig.js');
  assert.equal(r.status, 404);
  const u = await fetch(base + '/uploads/..%2f..%2fpackage.json');
  assert.equal(u.status, 404);
});

test('смена пароля и выход', async () => {
  const login = await post('/api/login', { phone: '77012222222', password: 'secret2' });
  const t = login.data.token;
  assert.equal((await post('/api/me/password', { old: 'nope', new: 'newpass1' }, t)).data.error, 'wrong_password');
  assert.equal((await post('/api/me/password', { old: 'secret2', new: 'newpass1' }, t)).status, 200);
  // старая сессия client2 удалена
  assert.equal((await get('/api/me', S.client2)).status, 401);
  assert.equal((await get('/api/me', t)).status, 200);
  await post('/api/logout', {}, t);
  assert.equal((await get('/api/me', t)).status, 401);
});

test('фото работ: до 12 штук, видны клиентам, удаляются вместе с файлом', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const dataUrl = 'data:image/png;base64,' + png;
  const url = `/api/manage/masters/${S.masterId}/gallery`;

  // чужой человек не может добавить фото
  assert.equal((await post(url, { dataUrl }, S.client1)).status, 403);
  assert.equal((await post(url, { dataUrl })).status, 401);
  assert.equal((await post(url, { dataUrl: 'data:image/png;base64,' + Buffer.from('hi').toString('base64') }, S.master)).data.error, 'bad_image');

  let last;
  for (let i = 0; i < 12; i++) last = await post(url, { dataUrl }, S.master);
  assert.equal(last.status, 200);
  assert.equal(last.data.gallery.length, 12);
  const full = await post(url, { dataUrl }, S.master);
  assert.equal(full.data.error, 'gallery_full');
  assert.equal(full.data.max, 12);

  const pub = await get('/api/masters/' + S.masterId);
  assert.equal(pub.data.gallery.length, 12);
  const first = pub.data.gallery[0];
  assert.equal((await fetch(base + first.url)).status, 200);
  assert.equal((await get('/api/manage/masters/' + S.masterId, S.master)).data.gallery_max, 12);

  // удалить может только владелец
  assert.equal((await del(`${url}/${first.id}`, S.client1)).status, 403);
  const d = await del(`${url}/${first.id}`, S.master);
  assert.equal(d.data.gallery.length, 11);
  assert.equal((await del(`${url}/${first.id}`, S.master)).status, 404);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await fetch(base + first.url)).status, 404);
});

test('сброс пароля админом: временный пароль, обязательная смена', async () => {
  // куда писать, если забыл пароль
  assert.equal((await get('/api/support')).data.whatsapp, '77000000000');

  // сбрасывать может только админ, и не другому админу
  assert.equal((await post(`/api/admin/users/${S.masterUserId}/reset_password`, {}, S.client1)).status, 403);
  const r = await post(`/api/admin/users/${S.masterUserId}/reset_password`, {}, S.admin);
  assert.equal(r.status, 200);
  assert.match(r.data.password, /^\d{8}$/);
  assert.equal(r.data.phone, '77013333333');

  // старые входы закрыты, старый пароль не работает
  assert.equal((await get('/api/me', S.master)).status, 401);
  assert.equal((await post('/api/login', { phone: '77013333333', password: 'master1' })).status, 401);

  const login = await post('/api/login', { phone: '77013333333', password: r.data.password });
  assert.equal(login.status, 200);
  assert.equal(login.data.me.user.must_change_password, true);
  const tok = login.data.token;

  // старый пароль не спрашиваем, но новый не может совпадать с временным
  assert.equal((await post('/api/me/password', { new: r.data.password }, tok)).data.error, 'same_password');
  assert.equal((await post('/api/me/password', { new: '123' }, tok)).data.error, 'short_password');
  assert.equal((await post('/api/me/password', { new: 'master2' }, tok)).status, 200);
  assert.equal((await get('/api/me', tok)).data.user.must_change_password, false);

  // теперь при смене пароля снова нужен текущий
  assert.equal((await post('/api/me/password', { new: 'master3' }, tok)).data.error, 'wrong_password');
  assert.equal((await post('/api/login', { phone: '77013333333', password: r.data.password })).status, 401);
  assert.equal((await post('/api/login', { phone: '77013333333', password: 'master2' })).status, 200);
  S.master = tok;
});

test('админ приглашает мастера: аккаунт сразу одобрен, вход по временному паролю', async () => {
  const body = { role: 'master', name: 'Ерлан', phone: '8 701 555 55 55' };
  assert.equal((await post('/api/admin/invite', body, S.client1)).status, 403);
  assert.equal((await post('/api/admin/invite', { ...body, role: 'client' }, S.admin)).data.error, 'bad_role');
  assert.equal((await post('/api/admin/invite', { ...body, phone: '77013333333' }, S.admin)).status, 409);

  const r = await post('/api/admin/invite', body, S.admin);
  assert.equal(r.status, 200);
  assert.match(r.data.password, /^[0-9]{8}$/);
  assert.equal(r.data.phone, '77015555555');
  assert.equal(typeof r.data.url, 'string');

  const login = await post('/api/login', { phone: '77015555555', password: r.data.password });
  assert.equal(login.data.me.user.status, 'active');
  assert.equal(login.data.me.user.must_change_password, true);
  S.erlan = login.data.token;
  S.erlanId = login.data.me.master_id;
  assert.equal((await post('/api/me/password', { new: 'erlan123' }, S.erlan)).status, 200);

  // сразу может заполнять профиль (заявка не нужна)
  assert.equal((await put(`/api/manage/masters/${S.erlanId}`, { name: 'Ерлан', phone: '77015555555', city: 'Сайрам', address: 'ул. Ленина 1', gender: 'all' }, S.erlan)).status, 200);
  const sv = await put(`/api/manage/masters/${S.erlanId}/services`, { services: [{ name: 'Стрижка', price: 2000, duration: 30 }] }, S.erlan);
  S.erlanSvc = sv.data.services[0].id;
  const days = [0, 1, 2, 3, 4, 5, 6].map((wd) => ({ weekday: wd, start: '09:00', end: '18:00' }));
  assert.equal((await put(`/api/manage/masters/${S.erlanId}/schedule`, { days }, S.erlan)).data.visible, true);

  // салон тоже можно пригласить
  const salon = await post('/api/admin/invite', { role: 'salon', name: 'Салон Арай', phone: '77016666666' }, S.admin);
  assert.equal(salon.status, 200);
  const sl = await post('/api/login', { phone: '77016666666', password: salon.data.password });
  assert.ok(sl.data.me.salon_id);
});

test('напоминание клиенту и статистика мастера', async () => {
  const mk = (date, time, clientName, clientPhone) =>
    post(`/api/manage/masters/${S.erlanId}/bookings`, { serviceId: S.erlanSvc, date, time, clientName, clientPhone }, S.erlan);
  const b1 = (await mk(TODAY, '09:00', 'Алия', '77017777777')).data.id;
  const b2 = (await mk(TODAY, '10:00', 'Марат', '77018888888')).data.id;
  const b3 = (await mk(TOMORROW, '09:00', 'Данияр', '77019999999')).data.id;
  const b4 = (await mk('2027-03-20', '09:00', 'Сауле', '77011234567')).data.id;
  const b5 = (await mk('2027-03-21', '09:00', 'Без телефона', '')).data.id;
  assert.ok(b1 && b2 && b3 && b4 && b5);

  // напоминание
  let list = (await get(`/api/manage/bookings?master=${S.erlanId}&scope=upcoming`, S.erlan)).data.bookings;
  const byId = (id) => list.find((x) => x.id === id);
  assert.equal(byId(b4).can_remind, true);
  assert.equal(byId(b4).reminded, false);
  assert.equal(byId(b5).can_remind, false); // нет телефона
  assert.equal((await post(`/api/bookings/${b4}/reminded`, {}, S.client1)).status, 403);
  assert.equal((await post(`/api/bookings/${b4}/reminded`, {}, S.erlan)).status, 200);
  list = (await get(`/api/manage/bookings?master=${S.erlanId}&scope=upcoming`, S.erlan)).data.bookings;
  assert.equal(byId(b4).reminded, true);

  // время идёт: 11:00, записи на 09:00 и 10:00 уже прошли
  now = START + 3 * 3600000;
  await post(`/api/bookings/${b2}/status`, { status: 'no_show' }, S.erlan);
  await post(`/api/bookings/${b3}/cancel`, { reason: 'заболел' }, S.erlan);
  list = (await get(`/api/manage/bookings?master=${S.erlanId}&scope=today`, S.erlan)).data.bookings;
  assert.equal(byId(b1).can_remind, false); // уже прошла

  assert.equal((await get(`/api/manage/stats?master=${S.erlanId}`, S.client1)).status, 403);
  assert.equal((await get(`/api/manage/stats?master=${S.masterId}`, S.erlan)).status, 404); // чужой мастер
  const st = (await get(`/api/manage/stats?master=${S.erlanId}`, S.erlan)).data;
  assert.deepEqual([st.week.from, st.week.to], ['2027-03-01', '2027-03-07']);
  assert.deepEqual([st.month.from, st.month.to], ['2027-03-01', '2027-03-31']);
  assert.deepEqual([st.prev_month.from, st.prev_month.to], ['2027-02-01', '2027-02-28']);
  const pick = (x) => ({ visits: x.visits, revenue: x.revenue, no_show: x.no_show, cancelled: x.cancelled, upcoming: x.upcoming });
  assert.deepEqual(pick(st.week), { visits: 1, revenue: 2000, no_show: 1, cancelled: 1, upcoming: 0 });
  assert.deepEqual(pick(st.month), { visits: 1, revenue: 2000, no_show: 1, cancelled: 1, upcoming: 2 });
  assert.equal(st.month.upcoming_revenue, 4000);
  assert.deepEqual(st.month.services, [{ name: 'Стрижка', count: 1 }]);
  assert.deepEqual(pick(st.prev_month), { visits: 0, revenue: 0, no_show: 0, cancelled: 0, upcoming: 0 });
  assert.deepEqual(st.month.masters, []); // один мастер — без разбивки

  // у админа по всем мастерам есть разбивка
  const all = (await get('/api/manage/stats?master=all', S.admin)).data;
  assert.ok(all.month.masters.some((m) => m.name === 'Ерлан' && m.revenue === 2000));
  now = START;
});

test('резервные копии: раз в день, хранятся последние, копия целая', () => {
  const dbFile = path.join(tmp, 'test.db');
  fs.writeFileSync(path.join(app.uploadsDir, 'photo-test.jpg'), 'x');
  const first = backupNow({ db: app.db, dbFile, uploadsDir: app.uploadsDir, keep: 3, date: '2027-03-01' });
  assert.ok(first && fs.existsSync(first));
  assert.equal(backupNow({ db: app.db, dbFile, uploadsDir: app.uploadsDir, keep: 3, date: '2027-03-01' }), null); // за этот день уже есть
  for (const d of ['2027-03-02', '2027-03-03', '2027-03-04', '2027-03-05']) backupNow({ db: app.db, dbFile, uploadsDir: app.uploadsDir, keep: 3, date: d });
  const files = fs.readdirSync(backupDir(dbFile)).filter((n) => n.endsWith('.db')).sort();
  assert.deepEqual(files, ['test-2027-03-03.db', 'test-2027-03-04.db', 'test-2027-03-05.db']);
  assert.ok(fs.existsSync(path.join(backupDir(dbFile), 'uploads', 'photo-test.jpg')));

  const copy = new DatabaseSync(path.join(backupDir(dbFile), files[2]));
  const n = copy.prepare("SELECT COUNT(*) AS c FROM users WHERE phone = '77015555555'").get().c;
  copy.close();
  assert.equal(n, 1);
});
