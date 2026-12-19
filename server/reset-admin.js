// Сброс пароля суперадмина, если он его забыл. Запускается на компьютере, где стоит приложение:
//   node server/reset-admin.js
// Выдаёт временный пароль; при входе с ним приложение попросит придумать новый.
// Вывод в одну строку (его читает «Сброс пароля суперадмина.vbs»):
//   OK <телефон> <временный пароль>   — пароль сброшен
//   NO_ADMIN                          — суперадмина ещё нет (приложение не настроено)
import crypto from 'node:crypto';
import { config } from './config.js';
import { openDb } from './db.js';
import { hashPassword } from './util.js';

const db = openDb(config.dbFile);
try {
  const admin = db.one("SELECT id, phone FROM users WHERE role = 'admin' ORDER BY id LIMIT 1");
  if (!admin) {
    console.log('NO_ADMIN');
  } else {
    const password = String(crypto.randomInt(10_000_000, 100_000_000));
    db.tx(() => {
      db.run('UPDATE users SET pass_hash = ?, must_change_password = 1 WHERE id = ?', hashPassword(password), admin.id);
      db.run('DELETE FROM sessions WHERE user_id = ?', admin.id);
    });
    console.log(`OK ${admin.phone} ${password}`);
  }
} finally {
  db.close();
}
