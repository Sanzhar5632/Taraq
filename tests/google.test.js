// Вход через Google и значки интерфейса. Google здесь подменён: настоящий Google не вызывается.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { HttpError } from '../server/util.js';
import { isGoogleClientId } from '../server/google.js';

const CLIENT_ID = '1234567890-abcdefghijklmnop.apps.googleusercontent.com';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barber-google-'));
let app, base;

// «Пропуск» вида fake:<sub>:<email>:<имя>, действителен только для нашего Client ID.
async function fakeVerify(credential, clientId) {
  const [kind, sub, email, name] = credential.split(':');
  if (kind !== 'fake' || clientId !== CLIENT_ID) throw new HttpError(401, 'google_bad_token');
  return { sub, email, name };
}

before(async () => {
  app = createApp({ dbFile: path.join(tmp, 'g.db'), googleVerify: fakeVerify });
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
const get = (u, t) => call('GET', u, undefined, t);
const post = (u, b, t) => call('POST', u, b ?? {}, t);
const put = (u, b, t) => call('PUT', u, b, t);
const del = (u, t) => call('DELETE', u, undefined, t);

test('вход через Google: настройка, регистрация, вход, привязка', async () => {
  const admin = (await post('/api/setup', { name: 'Админ', phone: '77000000000', password: 'admin123' })).data.token;

  // Пока Client ID не задан — вход через Google выключен.
  assert.equal((await get('/api/auth/config')).data.google_client_id, '');
  assert.equal((await post('/api/auth/google', { credential: 'fake:1:a@b.c:A' })).data.error, 'google_off');

  // Настройку меняет только суперадмин, и только на похожее на Client ID значение.
  const client0 = (await post('/api/register', { role: 'client', name: 'К', phone: '77010000000', password: 'secret1' })).data.token;
  assert.equal((await put('/api/admin/settings', { google_client_id: CLIENT_ID }, client0)).status, 403);
  assert.equal((await put('/api/admin/settings', { google_client_id: 'abc' }, admin)).data.error, 'bad_google_client_id');
  assert.equal((await put('/api/admin/settings', { google_client_id: CLIENT_ID }, admin)).data.google_client_id, CLIENT_ID);
  assert.equal((await get('/api/auth/config')).data.google_client_id, CLIENT_ID);

  // Неверный «пропуск».
  assert.equal((await post('/api/auth/google', { credential: 'bad' })).status, 401);

  // Новый человек: сначала талон, потом имя и телефон.
  const g1 = await post('/api/auth/google', { credential: 'fake:g-100:aida@gmail.com:Аида' });
  assert.equal(g1.status, 200);
  assert.equal(g1.data.need_signup, true);
  assert.equal(g1.data.name, 'Аида');
  assert.equal(g1.data.token, undefined);

  // Телефон уже занят — подсказка войти по паролю и подключить Google.
  const taken = await post('/api/auth/google/register', { ticket: g1.data.ticket, role: 'client', name: 'Аида', phone: '77010000000' });
  assert.equal(taken.status, 409);
  assert.equal(taken.data.error, 'phone_taken_google');

  const reg = await post('/api/auth/google/register', { ticket: g1.data.ticket, role: 'client', name: 'Аида', phone: '+7 701 222 33 44' });
  assert.equal(reg.status, 200);
  assert.equal(reg.data.me.user.google, true);
  assert.equal(reg.data.me.user.email, 'aida@gmail.com');
  assert.equal(reg.data.me.user.has_password, false);
  assert.equal(reg.data.me.user.status, 'active');

  // Талон одноразовый.
  const again = await post('/api/auth/google/register', { ticket: g1.data.ticket, role: 'client', name: 'X', phone: '77013334455' });
  assert.equal(again.data.error, 'google_ticket_expired');

  // Повторный вход через Google — сразу внутрь.
  const g2 = await post('/api/auth/google', { credential: 'fake:g-100:aida@gmail.com:Аида' });
  assert.ok(g2.data.token);
  assert.equal(g2.data.me.user.phone, '77012223344');

  // Без пароля по номеру не войти (пустой пароль не подходит).
  assert.equal((await post('/api/login', { phone: '77012223344', password: '' })).status, 401);

  // Отключить Google без пароля нельзя — иначе не войти.
  assert.equal((await del('/api/me/google', g2.data.token)).data.error, 'set_password_first');
  // Пароль можно задать без старого пароля.
  assert.equal((await post('/api/me/password', { new: 'newpass1' }, g2.data.token)).status, 200);
  const me = (await get('/api/me', g2.data.token)).data;
  assert.equal(me.user.has_password, true);
  assert.equal((await post('/api/login', { phone: '77012223344', password: 'newpass1' })).status, 200);
  // Теперь старый пароль уже спрашивается.
  assert.equal((await post('/api/me/password', { new: 'other12' }, g2.data.token)).data.error, 'wrong_password');

  // Мастер через Google ждёт проверки, как и при обычной регистрации.
  const g3 = await post('/api/auth/google', { credential: 'fake:g-200:bek@gmail.com:Бек' });
  const m = await post('/api/auth/google/register', { ticket: g3.data.ticket, role: 'master', name: 'Бек', phone: '77015556677' });
  assert.equal(m.data.me.user.role, 'master');
  assert.equal(m.data.me.user.status, 'pending');
  assert.ok(m.data.me.master_id);

  // Привязка Google к существующему аккаунту; чужой Google привязать нельзя.
  assert.equal((await post('/api/me/google', { credential: 'fake:g-100:aida@gmail.com:Аида' }, client0)).data.error, 'google_taken');
  const link = await post('/api/me/google', { credential: 'fake:g-300:k@gmail.com:К' }, client0);
  assert.equal(link.data.user.google, true);
  assert.equal((await post('/api/auth/google', { credential: 'fake:g-300:k@gmail.com:К' })).data.me.user.id, link.data.user.id);
  // У этого аккаунта есть пароль — Google можно отключить.
  const unlink = await del('/api/me/google', client0);
  assert.equal(unlink.data.user.google, false);
  assert.equal((await post('/api/auth/google', { credential: 'fake:g-300:k@gmail.com:К' })).data.need_signup, true);
});

test('проверка формата Client ID', () => {
  assert.equal(isGoogleClientId(CLIENT_ID), true);
  assert.equal(isGoogleClientId('abc.apps.googleusercontent.com'), false);
  assert.equal(isGoogleClientId(''), false);
});

test('страница разрешает кнопку Google и не пускает чужие скрипты', async () => {
  const res = await fetch(base + '/');
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self' https:\/\/accounts\.google\.com\/gsi\/client;/);
  assert.match(csp, /frame-src https:\/\/accounts\.google\.com\/gsi\//);
  assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
});

test('все значки, которые использует интерфейс, существуют', async () => {
  const { ICON_NAMES } = await import('../public/js/icons.js').catch(() => ({ ICON_NAMES: null }));
  const src = fs.readFileSync(path.join(import.meta.dirname, '../public/js/icons.js'), 'utf8');
  const names = new Set(ICON_NAMES || [...src.matchAll(/^ {2}(\w+): '/gm)].map((m) => m[1]));
  const dir = path.join(import.meta.dirname, '../public/js');
  const files = [...fs.readdirSync(dir).map((f) => path.join(dir, f)), ...fs.readdirSync(path.join(dir, 'pages')).map((f) => path.join(dir, 'pages', f))]
    .filter((f) => f.endsWith('.js'));
  const used = new Set();
  for (const f of files) {
    const code = fs.readFileSync(f, 'utf8');
    for (const m of code.matchAll(/icon\('(\w+)'/g)) used.add(m[1]);
    // Эмодзи в интерфейсе больше не используем — только SVG-значки.
    if (!f.endsWith('i18n.js')) assert.doesNotMatch(code, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u, path.basename(f) + ' содержит эмодзи');
  }
  // Значки, имя которых выбирается в коде (icon(ico)), тоже должны существовать.
  for (const n of ['user', 'scissors', 'home']) used.add(n);
  const missing = [...used].filter((n) => !names.has(n));
  assert.deepEqual(missing, []);
});
