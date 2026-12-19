import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  phone         TEXT NOT NULL UNIQUE,
  pass_hash     TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('client','master','salon','admin')),
  name          TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','pending','rejected','blocked')),
  reject_reason TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Салон (аккаунт с ролью salon). Внутри салона может быть несколько мастеров.
CREATE TABLE IF NOT EXISTS salons (
  id          INTEGER PRIMARY KEY,
  owner_id    INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL DEFAULT '',
  phone       TEXT NOT NULL DEFAULT '',
  whatsapp    TEXT NOT NULL DEFAULT '',
  city        TEXT NOT NULL DEFAULT '',
  address     TEXT NOT NULL DEFAULT '',
  map_url     TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  photo       TEXT NOT NULL DEFAULT ''
);

-- Мастер: либо частный (user_id), либо сотрудник салона (salon_id).
CREATE TABLE IF NOT EXISTS masters (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  salon_id    INTEGER REFERENCES salons(id) ON DELETE CASCADE,
  name        TEXT NOT NULL DEFAULT '',
  phone       TEXT NOT NULL DEFAULT '',
  whatsapp    TEXT NOT NULL DEFAULT '',
  city        TEXT NOT NULL DEFAULT '',
  address     TEXT NOT NULL DEFAULT '',
  map_url     TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  gender      TEXT NOT NULL DEFAULT 'all' CHECK (gender IN ('men','women','all')),
  photo       TEXT NOT NULL DEFAULT '',
  active      INTEGER NOT NULL DEFAULT 1,
  removed     INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS services (
  id        INTEGER PRIMARY KEY,
  master_id INTEGER NOT NULL REFERENCES masters(id) ON DELETE CASCADE,
  name      TEXT NOT NULL,
  price     INTEGER NOT NULL,
  duration  INTEGER NOT NULL,
  sort      INTEGER NOT NULL DEFAULT 0
);

-- Рабочие дни: строка есть = день рабочий. weekday: 0=Пн ... 6=Вс.
CREATE TABLE IF NOT EXISTS schedule (
  master_id   INTEGER NOT NULL REFERENCES masters(id) ON DELETE CASCADE,
  weekday     INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start       TEXT NOT NULL,
  end         TEXT NOT NULL,
  break_start TEXT,
  break_end   TEXT,
  location    TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (master_id, weekday)
);

CREATE TABLE IF NOT EXISTS days_off (
  master_id INTEGER NOT NULL REFERENCES masters(id) ON DELETE CASCADE,
  date      TEXT NOT NULL,
  PRIMARY KEY (master_id, date)
);

CREATE TABLE IF NOT EXISTS bookings (
  id            INTEGER PRIMARY KEY,
  master_id     INTEGER NOT NULL REFERENCES masters(id) ON DELETE CASCADE,
  client_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  guest_name    TEXT NOT NULL DEFAULT '',
  guest_phone   TEXT NOT NULL DEFAULT '',
  service_id    INTEGER,
  service_name  TEXT NOT NULL,
  price         INTEGER NOT NULL,
  duration      INTEGER NOT NULL,
  date          TEXT NOT NULL,
  start         TEXT NOT NULL,
  end           TEXT NOT NULL,
  location      TEXT NOT NULL DEFAULT '',
  note          TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled','done','no_show')),
  cancelled_by  TEXT,
  cancel_reason TEXT,
  cancelled_at  TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_bookings_master_date ON bookings(master_id, date);
CREATE INDEX IF NOT EXISTS idx_bookings_client ON bookings(client_id);

CREATE TABLE IF NOT EXISTS reviews (
  id         INTEGER PRIMARY KEY,
  booking_id INTEGER NOT NULL UNIQUE REFERENCES bookings(id) ON DELETE CASCADE,
  master_id  INTEGER NOT NULL REFERENCES masters(id) ON DELETE CASCADE,
  client_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  rating     INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  text       TEXT NOT NULL DEFAULT '',
  hidden     INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_reviews_master ON reviews(master_id);

-- Фото работ мастера (галерея).
CREATE TABLE IF NOT EXISTS master_photos (
  id         INTEGER PRIMARY KEY,
  master_id  INTEGER NOT NULL REFERENCES masters(id) ON DELETE CASCADE,
  path       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_master_photos_master ON master_photos(master_id);

-- Избранные мастера клиента.
CREATE TABLE IF NOT EXISTS favorites (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  master_id  INTEGER NOT NULL REFERENCES masters(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, master_id)
);

-- Настройки, которые суперадмин меняет в приложении (например, вход через Google).
-- Заметка мастера (или салона) о своём клиенте. owner: 'm<id мастера>' — частный мастер, 's<id салона>' — салон.
-- client_key: 'p<телефон>' или 'n<имя маленькими буквами>' (как в списке клиентов кассы).
CREATE TABLE IF NOT EXISTS client_notes (
  owner      TEXT NOT NULL,
  client_key TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (owner, client_key)
);

-- Лист ожидания: клиент ждёт, когда у мастера освободится время в этот день.
CREATE TABLE IF NOT EXISTS waitlist (
  id          INTEGER PRIMARY KEY,
  client_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  master_id   INTEGER NOT NULL REFERENCES masters(id) ON DELETE CASCADE,
  date        TEXT NOT NULL,
  service_ids TEXT NOT NULL DEFAULT '',
  duration    INTEGER NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (client_id, master_id, date)
);
CREATE INDEX IF NOT EXISTS idx_waitlist_master_date ON waitlist(master_id, date);

-- Расходы в кассе (аренда, материалы ...). owner — как в client_notes; master_id — если расход одного мастера.
CREATE TABLE IF NOT EXISTS expenses (
  id         INTEGER PRIMARY KEY,
  owner      TEXT NOT NULL,
  master_id  INTEGER REFERENCES masters(id) ON DELETE SET NULL,
  date       TEXT NOT NULL,
  amount     INTEGER NOT NULL,
  category   TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_expenses_owner_date ON expenses(owner, date);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);
`;

/** Новые столбцы для баз, созданных старой версией приложения. */
function migrate(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
  // 1 = пароль выдан администратором (временный), при входе нужно придумать новый.
  if (!cols.has('must_change_password')) db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0');
  const bcols = new Set(db.prepare('PRAGMA table_info(bookings)').all().map((c) => c.name));
  // Когда мастер отправил клиенту напоминание в WhatsApp.
  if (!bcols.has('reminded_at')) db.exec('ALTER TABLE bookings ADD COLUMN reminded_at TEXT');
  // Вход через Google: постоянный номер Google-аккаунта и его почта.
  if (!cols.has('google_sub')) db.exec('ALTER TABLE users ADD COLUMN google_sub TEXT');
  if (!cols.has('email')) db.exec("ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT ''");
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google ON users(google_sub) WHERE google_sub IS NOT NULL');
  // Заметка суперадмина о человеке (видит только админ).
  if (!cols.has('admin_note')) db.exec("ALTER TABLE users ADD COLUMN admin_note TEXT NOT NULL DEFAULT ''");
  // «Рекомендуем»: мастер показывается первым на главной и в списке.
  const mcols = new Set(db.prepare('PRAGMA table_info(masters)').all().map((c) => c.name));
  if (!mcols.has('featured')) db.exec('ALTER TABLE masters ADD COLUMN featured INTEGER NOT NULL DEFAULT 0');
  // Перенос записи клиентом: откуда перенесли ('YYYY-MM-DD HH:MM'), когда и сколько раз.
  if (!bcols.has('moved_from')) db.exec('ALTER TABLE bookings ADD COLUMN moved_from TEXT');
  if (!bcols.has('moved_at')) db.exec('ALTER TABLE bookings ADD COLUMN moved_at TEXT');
  if (!bcols.has('move_count')) db.exec('ALTER TABLE bookings ADD COLUMN move_count INTEGER NOT NULL DEFAULT 0');
  // Касса: сколько клиент фактически заплатил (NULL = ещё не оплачено), чем (cash/card/kaspi) и когда.
  if (!bcols.has('paid_amount')) db.exec('ALTER TABLE bookings ADD COLUMN paid_amount INTEGER');
  if (!bcols.has('pay_method')) db.exec('ALTER TABLE bookings ADD COLUMN pay_method TEXT');
  if (!bcols.has('paid_at')) db.exec('ALTER TABLE bookings ADD COLUMN paid_at TEXT');
  // Когда сессией (входом) пользовались последний раз: давно забытые входы удаляются.
  const scols = new Set(db.prepare('PRAGMA table_info(sessions)').all().map((c) => c.name));
  if (!scols.has('last_used')) db.exec('ALTER TABLE sessions ADD COLUMN last_used TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_bookings_created ON bookings(created_at)');
}

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  migrate(db);

  const cache = new Map();
  const st = (sql) => {
    let s = cache.get(sql);
    if (!s) {
      s = db.prepare(sql);
      cache.set(sql, s);
    }
    return s;
  };
  return {
    raw: db,
    one: (sql, ...a) => st(sql).get(...a),
    all: (sql, ...a) => st(sql).all(...a),
    run: (sql, ...a) => st(sql).run(...a),
    /** Выполнить несколько действий как одно целое (всё или ничего). */
    tx(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const r = fn();
        db.exec('COMMIT');
        return r;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    close: () => db.close(),
  };
}
