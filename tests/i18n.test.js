// Проверка переводов: все тексты есть на всех языках, все ошибки сервера переведены.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dict } from '../public/js/i18n.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? read(path.join(dir, e.name)) : e.name.endsWith('.js') ? [fs.readFileSync(path.join(dir, e.name), 'utf8')] : [],
  );

const ru = dict.ru;
const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

test('у всех языков одинаковый набор ключей и плейсхолдеров', () => {
  for (const code of ['kk', 'uz']) {
    const d = dict[code];
    const missing = Object.keys(ru).filter((k) => !(k in d));
    const extra = Object.keys(d).filter((k) => !(k in ru));
    assert.deepEqual(missing, [], `${code}: нет перевода`);
    assert.deepEqual(extra, [], `${code}: лишние ключи`);
    for (const k of Object.keys(ru)) {
      assert.equal(placeholders(d[k]), placeholders(ru[k]), `${code}: плейсхолдеры в ${k}`);
      assert.equal(d[k].split('|').length, ru[k].split('|').length, `${code}: количество элементов списка в ${k}`);
      assert.ok(d[k].trim(), `${code}: пустой перевод ${k}`);
    }
  }
});

test('все тексты, которые использует интерфейс, существуют', () => {
  const code = read(path.join(root, 'public', 'js')).join('\n');
  const used = new Set([...code.matchAll(/\bt(?:List)?\('([a-z_.0-9]+)'/g)].map((m) => m[1]));
  const dynamic = {
    'booking.cancelled_by_': ['client', 'master', 'admin'],
    'bstatus.': ['active', 'done', 'cancelled', 'no_show'],
    'gender.filter_': ['all', 'men', 'women'],
    'gender.serves_': ['all', 'men', 'women'],
    'role.': ['client', 'master', 'salon', 'admin'],
    'ustatus.': ['active', 'pending', 'rejected', 'blocked'],
  };
  const missing = [];
  for (const k of used) {
    if (dynamic[k]) {
      for (const s of dynamic[k]) if (!(k + s in ru)) missing.push(k + s);
    } else if (!(k in ru)) missing.push(k);
  }
  assert.deepEqual(missing, []);
});

test('каждая ошибка сервера имеет понятный текст', () => {
  const code = read(path.join(root, 'server')).join('\n');
  const codes = new Set([
    ...[...code.matchAll(/\bbad\('([a-z_]+)'/g)].map((m) => m[1]),
    ...[...code.matchAll(/HttpError\(\d+, '([a-z_]+)'[,)]/g)].map((m) => m[1]),
    ...[...code.matchAll(/reqStr\([^,]+, '([a-z_]+)'/g)].map((m) => m[1]),
    ...[...code.matchAll(/optPhone\([^,]+, '([a-z_]+)'/g)].map((m) => m[1]),
    'account_pending', 'account_rejected', 'account_blocked', 'network', 'server_error',
  ]);
  const technical = new Set(['bad_json', 'method_not_allowed']); // пользователь их не увидит
  const missing = [...codes].filter((c) => !technical.has(c) && !(('err.' + c) in ru));
  assert.deepEqual(missing, []);
});
