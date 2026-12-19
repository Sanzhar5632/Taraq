// Заполняет ДЕМО-базу примерами (мастера, салон, клиенты, записи, отзывы).
// Работает только с пустой базой. Настоящая база (data/app.db) не трогается — см. demo.bat.
import { config } from './config.js';
import { openDb } from './db.js';
import { hashPassword, nowLocal, addDays, weekdayOf } from './util.js';

const db = openDb(config.dbFile);
if (db.one('SELECT COUNT(*) AS c FROM users').c > 0) {
  console.log('  Демо-база уже заполнена — пропускаю.');
  db.close();
  process.exit(0);
}

const PASS = hashPassword('123456');
const now = nowLocal();
const today = now.date;

const user = (role, name, phone, status = 'active') =>
  Number(db.run('INSERT INTO users(phone, pass_hash, role, name, status) VALUES(?, ?, ?, ?, ?)', phone, role === 'admin' ? hashPassword('admin123') : PASS, role, name, status).lastInsertRowid);

function master(fields) {
  const f = { user_id: null, salon_id: null, phone: '', whatsapp: '', city: '', address: '', map_url: '', description: '', gender: 'all', ...fields };
  return Number(
    db.run(
      'INSERT INTO masters(user_id, salon_id, name, phone, whatsapp, city, address, map_url, description, gender) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      f.user_id, f.salon_id, f.name, f.phone, f.whatsapp, f.city, f.address, f.map_url, f.description, f.gender,
    ).lastInsertRowid,
  );
}
function services(mid, list) {
  const ids = [];
  list.forEach(([name, price, duration], i) => {
    ids.push(Number(db.run('INSERT INTO services(master_id, name, price, duration, sort) VALUES(?, ?, ?, ?, ?)', mid, name, price, duration, i).lastInsertRowid));
  });
  return ids;
}
function schedule(mid, days) {
  for (const [wd, start, end, bs, be, loc] of days) {
    db.run('INSERT INTO schedule(master_id, weekday, start, end, break_start, break_end, location) VALUES(?, ?, ?, ?, ?, ?, ?)', mid, wd, start, end, bs ?? null, be ?? null, loc ?? '');
  }
}
const addMin = (t, m) => {
  const x = Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) + m;
  return String(Math.floor(x / 60)).padStart(2, '0') + ':' + String(x % 60).padStart(2, '0');
};
function booking(mid, clientId, svcId, date, start, extra = {}) {
  const s = db.one('SELECT * FROM services WHERE id = ?', svcId);
  const sch = db.one('SELECT location FROM schedule WHERE master_id = ? AND weekday = ?', mid, weekdayOf(date));
  const m = db.one('SELECT m.address, s.address AS salon_address FROM masters m LEFT JOIN salons s ON s.id = m.salon_id WHERE m.id = ?', mid);
  extra.location ??= sch?.location || m.address || m.salon_address || '';
  return Number(
    db.run(
      `INSERT INTO bookings(master_id, client_id, guest_name, guest_phone, service_id, service_name, price, duration, date, start, end, location, note, status)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      mid, clientId, extra.guest_name ?? '', extra.guest_phone ?? '', svcId, s.name, s.price, s.duration, date, start, addMin(start, s.duration),
      extra.location ?? '', extra.note ?? '', extra.status ?? 'active',
    ).lastInsertRowid,
  );
}
/** Ближайший день (от сегодня, включая), у которого нужный день недели. */
function nextWeekday(wd, from = today) {
  for (let i = 0; i < 7; i++) {
    const d = addDays(from, i);
    if (weekdayOf(d) === wd) return d;
  }
}

db.tx(() => {
  user('admin', 'Администратор', '77000000000');

  // ---- Частный мастер (мужской), работает в Шымкенте, по вт и чт — в Сайраме ----
  const uTimur = user('master', 'Тимур', '77051234567');
  const timur = master({
    user_id: uTimur, name: 'Тимур', phone: '77051234567', whatsapp: '77051234567', city: 'Шымкент',
    address: 'ул. Тауке хана 45, ТЦ «Мега», 2 этаж', gender: 'men',
    description: 'Мужские и детские стрижки, оформление бороды. Опыт 7 лет.',
  });
  const [tCut, tBeard, tKid, tCombo] = services(timur, [
    ['Мужская стрижка', 3000, 45], ['Стрижка бороды', 1500, 30], ['Детская стрижка', 2000, 30], ['Стрижка + борода', 4000, 60],
  ]);
  schedule(timur, [
    [0, '10:00', '20:00', '14:00', '15:00'],
    [1, '09:00', '18:00', null, null, 'Сайрам, ул. Юлдашева 7 (рядом с мечетью)'],
    [2, '10:00', '20:00', '14:00', '15:00'],
    [3, '09:00', '18:00', null, null, 'Сайрам, ул. Юлдашева 7 (рядом с мечетью)'],
    [4, '10:00', '20:00', '14:00', '15:00'],
    [5, '10:00', '17:00'],
  ]);

  // ---- Частный мастер (женский) в Сайраме ----
  const uAziza = user('master', 'Азиза', '77079876543');
  const aziza = master({
    user_id: uAziza, name: 'Азиза', phone: '77079876543', whatsapp: '77079876543', city: 'Сайрам',
    address: 'ул. Амира Темура 18', gender: 'women',
    description: 'Женские стрижки, укладки на той, окрашивание.',
  });
  const [aCut, aStyle, aColor] = services(aziza, [['Женская стрижка', 4000, 60], ['Укладка', 5000, 60], ['Окрашивание', 12000, 150]]);
  schedule(aziza, [[1, '10:00', '19:00'], [2, '10:00', '19:00'], [3, '10:00', '19:00'], [4, '10:00', '19:00'], [5, '09:00', '20:00'], [6, '09:00', '15:00']]);

  // ---- Салон с двумя мастерами ----
  const uSalon = user('salon', 'Салон «Нур»', '77021112233');
  const salonId = Number(
    db.run(
      'INSERT INTO salons(owner_id, name, phone, whatsapp, city, address, description) VALUES(?, ?, ?, ?, ?, ?, ?)',
      uSalon, 'Салон «Нур»', '77021112233', '77021112233', 'Шымкент', 'мкр. Нурсат, 112', 'Семейный салон: мужской и женский зал.',
    ).lastInsertRowid,
  );
  const nurlan = master({ salon_id: salonId, name: 'Нурлан', gender: 'men', description: 'Классические и модные мужские стрижки.' });
  const [nCut, nShave] = services(nurlan, [['Мужская стрижка', 2500, 30], ['Бритьё', 2000, 30]]);
  schedule(nurlan, [0, 1, 2, 3, 4, 5].map((wd) => [wd, '09:00', '19:00', '13:00', '14:00']));
  const dilnoza = master({ salon_id: salonId, name: 'Дильноза', gender: 'women' });
  const [dCut] = services(dilnoza, [['Женская стрижка', 3500, 60], ['Укладка', 4000, 45]]);
  schedule(dilnoza, [1, 2, 3, 4, 5, 6].map((wd) => [wd, '10:00', '19:00']));

  // ---- Новая заявка (ждёт одобрения админа) ----
  const uErbol = user('master', 'Ербол', '77753334455', 'pending');
  master({ user_id: uErbol, name: 'Ербол', phone: '77753334455', whatsapp: '77753334455' });

  // ---- Клиенты ----
  const c1 = user('client', 'Айгерим', '77011111111');
  const c2 = user('client', 'Бекзат', '77012222222');
  const c3 = user('client', 'Сардор', '77013333333');

  // ---- Записи: занятые места у Тимура на ближайший рабочий день в Шымкенте ----
  const tDay = nextWeekday(0, addDays(today, 1)) < nextWeekday(2, addDays(today, 1)) ? nextWeekday(0, addDays(today, 1)) : nextWeekday(2, addDays(today, 1));
  booking(timur, c2, tCut, tDay, '10:00');
  booking(timur, c3, tCombo, tDay, '11:00', { note: 'Хочу коротко по бокам' });
  booking(timur, null, tKid, tDay, '16:00', { guest_name: 'Ерлан (по телефону)', guest_phone: '77015556677' });

  // ---- Прошедшие записи с отзывами ----
  const past1 = booking(timur, c1, tKid, addDays(today, -5), '12:00', { status: 'done' });
  const past2 = booking(timur, c2, tCut, addDays(today, -9), '15:00', { status: 'done' });
  const past3 = booking(aziza, c1, aStyle, addDays(today, -3), '10:00', { status: 'done' });
  const past4 = booking(nurlan, c3, nCut, addDays(today, -2), '09:00', { status: 'done' });
  const review = (bid, mid, cid, rating, text) => db.run('INSERT INTO reviews(booking_id, master_id, client_id, rating, text) VALUES(?, ?, ?, ?, ?)', bid, mid, cid, rating, text);
  review(past1, timur, c1, 5, 'Сына подстригли быстро и аккуратно, ребёнок доволен!');
  review(past2, timur, c2, 5, 'Лучший мастер в районе. Всегда вовремя.');
  review(past3, aziza, c1, 5, 'Укладка продержалась весь той, спасибо!');
  review(past4, nurlan, c3, 4, 'Хорошо, но пришлось немного подождать.');

  // Предстоящая запись Айгерим — чтобы в «Мои записи» было что посмотреть
  const aDay = nextWeekday(5, addDays(today, 1));
  booking(aziza, c1, aCut, aDay, '12:00', { note: 'Подровнять кончики' });
});

console.log('  Демо-данные добавлены.');
db.close();
