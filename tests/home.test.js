// Главная, избранное, «записаться снова» — на демо-данных.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createApp } from '../server/app.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barber-home-'));
const dbFile = path.join(tmp, 'demo.db');
let app, base;

before(async () => {
  execFileSync(process.execPath, [path.join(import.meta.dirname, '../server/seed-demo.js')], { env: { ...process.env, DB_FILE: dbFile } });
  app = createApp({ dbFile });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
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
const login = async (phone, password = '123456') => (await call('POST', '/api/login', { phone, password })).data.token;

test('главная: лучшие мастера, счётчики, фото работ', async () => {
  const r = await call('GET', '/api/home');
  assert.equal(r.status, 200);
  assert.ok(r.data.top.length >= 3);
  assert.ok(r.data.counts.masters >= 3);
  // Сначала мастера с лучшим рейтингом.
  const rated = r.data.top.filter((m) => m.reviews);
  for (let i = 1; i < rated.length; i++) assert.ok(rated[i - 1].rating >= rated[i].rating);
  assert.ok(Array.isArray(r.data.free_today));
  for (const m of r.data.free_today) assert.equal(m.next_free.date, r.data.today);
  // Телефоны мастеров на главной не показываются.
  assert.equal(JSON.stringify(r.data).includes('7705'), false);

  // Фото работ появляется на главной.
  const timur = await login('77051234567');
  const mid = r.data.top.find((m) => m.name === 'Тимур').id;
  const png = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c50000000049454e44ae426082', 'hex').toString('base64');
  assert.equal((await call('POST', `/api/manage/masters/${mid}/gallery`, { dataUrl: png }, timur)).status, 200);
  const r2 = await call('GET', '/api/home');
  assert.equal(r2.data.works[0].master_id, mid);
  assert.equal(r2.data.works[0].master_name, 'Тимур');
});

test('избранное: добавить, убрать, перенести после входа, фильтр списка', async () => {
  const client = await login('77012222222');
  assert.equal((await call('GET', '/api/favorites')).status, 401);
  const all = (await call('GET', '/api/masters')).data.masters;
  const [a, b, c] = all;
  assert.deepEqual((await call('POST', '/api/favorites/' + a.id, {}, client)).data.ids, [a.id]);
  assert.deepEqual((await call('POST', '/api/favorites/' + b.id, { on: true }, client)).data.ids.sort(), [a.id, b.id].sort());
  assert.deepEqual((await call('POST', '/api/favorites/' + a.id, { on: false }, client)).data.ids, [b.id]);
  // Отмеченные до входа переносятся (повторы и мусор не мешают).
  const merged = (await call('POST', '/api/favorites-merge', { ids: [c.id, b.id, 'x', -1, 999999] }, client)).data.ids;
  assert.deepEqual(merged.sort(), [b.id, c.id].sort());
  // Список мастеров только из избранного.
  const list = (await call('GET', '/api/masters?ids=' + merged.join(','))).data.masters.map((m) => m.id);
  assert.deepEqual(list.sort(), merged.sort());
  assert.equal((await call('GET', '/api/masters?ids=')).data.masters.length, 0);
});

test('мои записи: есть услуга — для «Записаться снова»', async () => {
  const client = await login('77012222222');
  const r = await call('GET', '/api/my/bookings', undefined, client);
  assert.ok(r.data.bookings.length > 0);
  for (const b of r.data.bookings) assert.ok(Number.isInteger(b.service_id));
});

test('значки приложения для телефона на месте', async () => {
  const man = await (await fetch(base + '/manifest.webmanifest')).json();
  for (const ic of man.icons) {
    const res = await fetch(base + ic.src);
    assert.equal(res.status, 200, ic.src);
  }
  assert.equal((await fetch(base + '/icon-180.png')).status, 200);
});
