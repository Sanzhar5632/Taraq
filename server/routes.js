import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { daySlots } from './slots.js';
import {
  HttpError, bad, nowLocal, isValidDate, isValidTime, toMin, fromMin, addDays, daysBetween, isPast,
  minutesUntil, normPhone, str, reqStr, optPhone, safeUrl, toInt, hashPassword, checkPassword, newToken, weekdayOf,
} from './util.js';
import { verifyGoogleToken, isGoogleClientId } from './google.js';

export function registerRoutes(r, { db, uploadsDir, googleVerify = verifyGoogleToken }) {
  // ================= Общие помощники =================
  const requireUser = (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'auth_required');
    return ctx.user;
  };
  const requireRole = (ctx, ...roles) => {
    const u = requireUser(ctx);
    if (!roles.includes(u.role)) throw new HttpError(403, 'forbidden');
    return u;
  };
  const requireActive = (u) => {
    if (u.status !== 'active') throw new HttpError(403, 'account_' + u.status);
  };
  const intParam = (v) => {
    const n = toInt(v);
    if (!(n > 0)) throw new HttpError(404, 'not_found');
    return n;
  };

  function createSession(userId) {
    const token = newToken();
    db.run('INSERT INTO sessions(token, user_id) VALUES(?, ?)', token, userId);
    return token;
  }

  function meOf(u) {
    const master = u.role === 'master' ? db.one('SELECT id FROM masters WHERE user_id = ?', u.id) : null;
    const salon = u.role === 'salon' ? db.one('SELECT id FROM salons WHERE owner_id = ?', u.id) : null;
    return {
      user: {
        id: u.id, name: u.name, phone: u.phone, role: u.role, status: u.status, reject_reason: u.reject_reason || '',
        must_change_password: !!u.must_change_password,
        ...googleInfo(u.id),
      },
      master_id: master?.id ?? null,
      salon_id: salon?.id ?? null,
    };
  }

  function googleInfo(userId) {
    const x = db.one("SELECT email, google_sub IS NOT NULL AS linked, pass_hash <> '' AS has_password FROM users WHERE id = ?", userId);
    return { google: !!x?.linked, email: x?.linked ? x.email : '', has_password: !!x?.has_password };
  }

  const MASTER_SQL = `
    SELECT m.*, s.name AS salon_name, s.phone AS salon_phone, s.whatsapp AS salon_whatsapp, s.city AS salon_city,
           s.address AS salon_address, s.map_url AS salon_map_url, s.owner_id AS salon_owner_id, s.photo AS salon_photo,
           u.status AS owner_status
    FROM masters m
    LEFT JOIN salons s ON s.id = m.salon_id
    LEFT JOIN users u ON u.id = COALESCE(m.user_id, s.owner_id)`;

  const loadMaster = (id, { withRemoved = false } = {}) =>
    db.one(`${MASTER_SQL} WHERE m.id = ? ${withRemoved ? '' : 'AND m.removed = 0'}`, id);

  /** Итоговые контакты/адрес: если у мастера салона не заполнено — берём данные салона. */
  const eff = (m) => ({
    city: m.city || m.salon_city || '',
    address: m.address || m.salon_address || '',
    map_url: m.map_url || m.salon_map_url || '',
    phone: m.phone || m.salon_phone || '',
    whatsapp: m.whatsapp || m.phone || m.salon_whatsapp || m.salon_phone || '',
  });

  function checklist(m) {
    const e = eff(m);
    return {
      profile: !!(m.name && e.phone && e.city && e.address),
      services: !!db.one('SELECT 1 AS x FROM services WHERE master_id = ?', m.id),
      schedule: !!db.one('SELECT 1 AS x FROM schedule WHERE master_id = ?', m.id),
    };
  }
  /** Виден ли мастер клиентам. */
  function isVisible(m) {
    if (!m || m.removed || !m.active || m.owner_status !== 'active') return false;
    const c = checklist(m);
    return c.profile && c.services && c.schedule;
  }
  /** Может ли пользователь управлять этим мастером. */
  function canManage(u, m) {
    if (!u || !m) return false;
    if (u.role === 'admin') return true;
    if (u.status !== 'active') return false;
    if (u.role === 'master') return m.user_id === u.id;
    if (u.role === 'salon') return m.salon_owner_id === u.id;
    return false;
  }
  const ratingOf = (masterId) => {
    const r = db.one('SELECT ROUND(AVG(rating), 1) AS avg, COUNT(*) AS cnt FROM reviews WHERE master_id = ? AND hidden = 0', masterId);
    return { rating: r.avg ?? null, reviews: r.cnt };
  };
  const servicesOf = (masterId) =>
    db.all('SELECT id, name, price, duration FROM services WHERE master_id = ? ORDER BY sort, id', masterId);
  const scheduleOf = (masterId) =>
    db.all('SELECT weekday, start, end, break_start, break_end, location FROM schedule WHERE master_id = ? ORDER BY weekday', masterId);
  const daysOffOf = (masterId, from) =>
    db.all('SELECT date FROM days_off WHERE master_id = ? AND date >= ? ORDER BY date', masterId, from).map((x) => x.date);

  function nextFree(m, duration, now) {
    for (let i = 0; i < 14; i++) {
      const date = addDays(now.date, i);
      const d = daySlots(db, m.id, date, duration, now);
      const f = d.slots.find((s) => s.free);
      if (f) return { date, time: f.time };
    }
    return null;
  }

  function visibleMasters() {
    return db
      .all(`${MASTER_SQL} WHERE m.removed = 0 AND m.active = 1 AND u.status = 'active' ORDER BY m.id`)
      .filter(isVisible);
  }

  // ---------- Фото ----------
  function savePhoto(dataUrl, oldPath) {
    const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
    if (!m) throw bad('bad_image');
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 2_500_000) throw bad('image_too_big');
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isPng = buf.subarray(0, 4).toString('hex') === '89504e47';
    const isWebp = buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP';
    if (!isJpeg && !isPng && !isWebp) throw bad('bad_image');
    const ext = isJpeg ? 'jpg' : isPng ? 'png' : 'webp';
    const name = crypto.randomBytes(12).toString('hex') + '.' + ext;
    fs.writeFileSync(path.join(uploadsDir, name), buf);
    deleteUpload(oldPath);
    return '/uploads/' + name;
  }

  function deleteUpload(p) {
    if (p && p.startsWith('/uploads/')) fs.rm(path.join(uploadsDir, path.basename(p)), { force: true }, () => {});
  }
  const galleryOf = (masterId) =>
    db.all('SELECT id, path AS url FROM master_photos WHERE master_id = ? ORDER BY id', masterId);

  /** Временный пароль из 8 цифр: его легко продиктовать или отправить в WhatsApp. */
  const tempPassword = () => String(crypto.randomInt(10_000_000, 100_000_000));

  // ---------- Защита от подбора пароля ----------
  const failures = new Map();
  const WINDOW = 15 * 60 * 1000;
  function checkRate(key, max = 10) {
    const f = failures.get(key);
    if (f && Date.now() - f.first < WINDOW && f.count >= max) throw new HttpError(429, 'too_many_attempts');
  }
  function addFailure(key) {
    // Чтобы память не росла: изредка выбрасываем старые записи.
    if (failures.size > 5000) for (const [k, v] of failures) if (Date.now() - v.first >= WINDOW) failures.delete(k);
    const f = failures.get(key);
    if (!f || Date.now() - f.first >= WINDOW) failures.set(key, { first: Date.now(), count: 1 });
    else f.count++;
  }

  // ================= Время, первая настройка, вход =================
  r.get('/api/time', () => nowLocal());
  // Для проверки «сайт жив» (хостинг и мониторинг).
  r.get('/api/health', () => ({ ok: true, time: nowLocal() }));

  // Куда писать, если забыл пароль: WhatsApp суперадмина.
  // Адрес приложения для ссылок «Поделиться» и QR-кодов (интернет-адрес или адрес в Wi-Fi сети).
  r.get('/api/app-url', () => ({ url: inviteUrl(), public: !!config.publicUrl }));

  r.get('/api/support', () => {
    const a = db.one("SELECT phone FROM users WHERE role = 'admin' ORDER BY id LIMIT 1");
    return { whatsapp: a?.phone || '' };
  });

  r.get('/api/setup', () => ({ needed: !db.one("SELECT 1 AS x FROM users WHERE role = 'admin'") }));

  r.post('/api/setup', (ctx) => {
    const b = ctx.body;
    const name = reqStr(b.name, 'name_required', 80);
    const phone = normPhone(b.phone);
    if (!phone) throw bad('bad_phone');
    const password = String(b.password ?? '');
    if (password.length < 6) throw bad('short_password');
    return db.tx(() => {
      if (db.one("SELECT 1 AS x FROM users WHERE role = 'admin'")) throw new HttpError(403, 'setup_done');
      if (db.one('SELECT 1 AS x FROM users WHERE phone = ?', phone)) throw new HttpError(409, 'phone_taken');
      const id = Number(db.run("INSERT INTO users(phone, pass_hash, role, name) VALUES(?, ?, 'admin', ?)", phone, hashPassword(password), name).lastInsertRowid);
      const u = db.one('SELECT * FROM users WHERE id = ?', id);
      return { token: createSession(id), me: meOf(u) };
    });
  });

  r.post('/api/register', (ctx) => {
    // Не больше 20 регистраций за 15 минут с одного адреса (защита от ботов в интернете).
    const rkey = 'reg|' + (ctx.ip || '');
    checkRate(rkey, 20);
    addFailure(rkey);
    const b = ctx.body;
    const role = b.role;
    if (!['client', 'master', 'salon'].includes(role)) throw bad('bad_role');
    const name = reqStr(b.name, 'name_required', 80);
    const phone = normPhone(b.phone);
    if (!phone) throw bad('bad_phone');
    const password = String(b.password ?? '');
    if (password.length < 6) throw bad('short_password');
    return createAccount({ role, name, phone, passHash: hashPassword(password) });
  });

  /** Новый аккаунт: клиент сразу активен, мастер и салон ждут проверки суперадмином. */
  function createAccount({ role, name, phone, passHash, googleSub = null, email = '' }) {
    return db.tx(() => {
      if (db.one('SELECT 1 AS x FROM users WHERE phone = ?', phone)) {
        throw new HttpError(409, googleSub ? 'phone_taken_google' : 'phone_taken');
      }
      if (googleSub && db.one('SELECT 1 AS x FROM users WHERE google_sub = ?', googleSub)) throw new HttpError(409, 'google_taken');
      const status = role === 'client' ? 'active' : 'pending';
      const id = Number(
        db.run(
          'INSERT INTO users(phone, pass_hash, role, name, status, google_sub, email) VALUES(?, ?, ?, ?, ?, ?, ?)',
          phone, passHash, role, name, status, googleSub, email,
        ).lastInsertRowid,
      );
      if (role === 'master') db.run('INSERT INTO masters(user_id, name, phone, whatsapp) VALUES(?, ?, ?, ?)', id, name, phone, phone);
      if (role === 'salon') db.run('INSERT INTO salons(owner_id, name, phone, whatsapp) VALUES(?, ?, ?, ?)', id, name, phone, phone);
      const u = db.one('SELECT * FROM users WHERE id = ?', id);
      return { token: createSession(id), me: meOf(u) };
    });
  }

  // ================= Вход через Google =================
  const googleClientId = () =>
    db.one("SELECT value FROM settings WHERE key = 'google_client_id'")?.value || process.env.GOOGLE_CLIENT_ID || '';
  async function googleUser(credential) {
    const clientId = googleClientId();
    if (!clientId) throw new HttpError(400, 'google_off');
    return googleVerify(String(credential || ''), clientId);
  }
  // Новый человек вошёл через Google: даём «талон» на 20 минут, чтобы дописать телефон.
  const tickets = new Map();
  const TICKET_TTL = 20 * 60 * 1000;

  r.get('/api/auth/config', () => ({ google_client_id: googleClientId() }));

  r.post('/api/auth/google', async (ctx) => {
    const g = await googleUser(ctx.body.credential);
    const u = db.one('SELECT * FROM users WHERE google_sub = ?', g.sub);
    if (u) return { token: createSession(u.id), me: meOf(u) };
    const now = Date.now();
    for (const [k, v] of tickets) if (v.exp < now) tickets.delete(k);
    const ticket = newToken();
    tickets.set(ticket, { ...g, exp: now + TICKET_TTL });
    return { need_signup: true, ticket, name: g.name, email: g.email };
  });

  r.post('/api/auth/google/register', (ctx) => {
    const b = ctx.body;
    const g = tickets.get(String(b.ticket || ''));
    if (!g || g.exp < Date.now()) throw new HttpError(400, 'google_ticket_expired');
    const role = b.role;
    if (!['client', 'master', 'salon'].includes(role)) throw bad('bad_role');
    const name = reqStr(b.name, 'name_required', 80);
    const phone = normPhone(b.phone);
    if (!phone) throw bad('bad_phone');
    // Пароля нет: человек входит через Google (пароль можно добавить потом в «Профиле»).
    const res = createAccount({ role, name, phone, passHash: '', googleSub: g.sub, email: g.email });
    tickets.delete(String(b.ticket));
    return res;
  });

  // Привязать Google к уже существующему аккаунту (в «Профиле»).
  r.post('/api/me/google', async (ctx) => {
    const u = requireUser(ctx);
    const g = await googleUser(ctx.body.credential);
    const other = db.one('SELECT id FROM users WHERE google_sub = ?', g.sub);
    if (other && other.id !== u.id) throw new HttpError(409, 'google_taken');
    db.run('UPDATE users SET google_sub = ?, email = ? WHERE id = ?', g.sub, g.email, u.id);
    return meOf(u);
  });

  r.delete('/api/me/google', (ctx) => {
    const u = requireUser(ctx);
    // Без пароля и без Google человек не сможет войти.
    if (!googleInfo(u.id).has_password) throw bad('set_password_first');
    db.run("UPDATE users SET google_sub = NULL, email = '' WHERE id = ?", u.id);
    return meOf(u);
  });

  const getSetting = (key) => db.one('SELECT value FROM settings WHERE key = ?', key)?.value ?? '';
  const setSetting = (key, value) =>
    db.run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
  /** Объявление на главной (пустая строка — не показывать). */
  const announcement = () => (getSetting('announce_on') === '1' ? getSetting('announce_text') : '');
  const adminSettings = () => ({
    google_client_id: googleClientId(),
    announce_text: getSetting('announce_text'),
    announce_on: getSetting('announce_on') === '1',
  });

  r.get('/api/admin/settings', (ctx) => {
    requireRole(ctx, 'admin');
    return adminSettings();
  });

  // Меняются только переданные настройки: форма Google и форма объявления сохраняются отдельно.
  r.put('/api/admin/settings', (ctx) => {
    requireRole(ctx, 'admin');
    const b = ctx.body;
    if ('google_client_id' in b) {
      const id = str(b.google_client_id, 200).trim();
      if (id && !isGoogleClientId(id)) throw bad('bad_google_client_id');
      setSetting('google_client_id', id);
    }
    if ('announce_text' in b || 'announce_on' in b) {
      const text = String(b.announce_text ?? getSetting('announce_text')).trim().slice(0, 300);
      const on = 'announce_on' in b ? !!b.announce_on : getSetting('announce_on') === '1';
      if (on && !text) throw bad('announce_empty');
      db.tx(() => {
        setSetting('announce_text', text);
        setSetting('announce_on', on ? '1' : '0');
      });
    }
    return adminSettings();
  });

  r.post('/api/login', (ctx) => {
    const phone = normPhone(ctx.body.phone);
    const key = (ctx.ip || '') + '|' + (phone || '');
    checkRate(key);
    const u = phone ? db.one('SELECT * FROM users WHERE phone = ?', phone) : null;
    // Пробелы по краям часто попадают при вставке из буфера обмена — прощаем их.
    const pw = String(ctx.body.password ?? '');
    const ok = u && u.pass_hash !== '' && (checkPassword(pw, u.pass_hash) || (pw.trim() !== pw && checkPassword(pw.trim(), u.pass_hash)));
    if (!ok) {
      addFailure(key);
      throw new HttpError(401, 'bad_credentials');
    }
    failures.delete(key);
    return { token: createSession(u.id), me: meOf(u) };
  });

  r.post('/api/logout', (ctx) => {
    if (ctx.token) db.run('DELETE FROM sessions WHERE token = ?', ctx.token);
    return { ok: true };
  });

  r.get('/api/me', (ctx) => meOf(requireUser(ctx)));

  r.post('/api/me/name', (ctx) => {
    const u = requireUser(ctx);
    const name = reqStr(ctx.body.name, 'name_required', 80);
    db.run('UPDATE users SET name = ? WHERE id = ?', name, u.id);
    return meOf({ ...u, name });
  });

  r.post('/api/me/password', (ctx) => {
    const u = requireUser(ctx);
    const full = db.one('SELECT pass_hash, must_change_password FROM users WHERE id = ?', u.id);
    // После сброса админом человек вошёл по временному паролю — старый пароль не спрашиваем.
    // Аккаунт через Google без пароля — старого пароля тоже нет.
    const needOld = !full.must_change_password && full.pass_hash !== '';
    if (needOld && !checkPassword(String(ctx.body.old ?? ''), full.pass_hash)) throw bad('wrong_password');
    const pw = String(ctx.body.new ?? '');
    if (pw.length < 6) throw bad('short_password');
    if (full.must_change_password && checkPassword(pw, full.pass_hash)) throw bad('same_password');
    db.run('UPDATE users SET pass_hash = ?, must_change_password = 0 WHERE id = ?', hashPassword(pw), u.id);
    db.run('DELETE FROM sessions WHERE user_id = ? AND token <> ?', u.id, ctx.token);
    return { ok: true };
  });

  r.post('/api/me/reapply', (ctx) => {
    const u = requireRole(ctx, 'master', 'salon');
    if (u.status !== 'rejected') throw bad('cannot_reapply');
    db.run("UPDATE users SET status = 'pending', reject_reason = NULL WHERE id = ?", u.id);
    return meOf({ ...u, status: 'pending', reject_reason: null });
  });

  // ================= Для клиентов: поиск мастеров =================
  r.get('/api/cities', () => {
    const set = new Set();
    for (const m of visibleMasters()) {
      const c = eff(m).city;
      if (c) set.add(c);
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'ru'));
  });

  /** Короткие данные мастера для карточек в списке и на главной. */
  function publicCard(m, services, now) {
    const e = eff(m);
    const minDur = Math.min(...services.map((s) => s.duration));
    return {
      id: m.id,
      name: m.name,
      photo: m.photo,
      salon_name: m.salon_name || '',
      city: e.city,
      address: e.address,
      gender: m.gender,
      min_price: Math.min(...services.map((s) => s.price)),
      services: services.map((s) => s.name).slice(0, 4),
      ...ratingOf(m.id),
      featured: !!m.featured,
      next_free: nextFree(m, minDur, now),
    };
  }

  // Главная: лучшие мастера, кто свободен сегодня, свежие фото работ.
  r.get('/api/home', () => {
    const now = nowLocal();
    const all = visibleMasters().map((m) => publicCard(m, servicesOf(m.id), now));
    const score = (x) => (x.reviews ? x.rating * 10 + Math.min(x.reviews, 50) / 10 : 0);
    const top = [...all].sort((a, b) => b.featured - a.featured || score(b) - score(a) || a.id - b.id).slice(0, 8);
    const freeToday = all
      .filter((x) => x.next_free?.date === now.date)
      .sort((a, b) => a.next_free.time.localeCompare(b.next_free.time))
      .slice(0, 8);
    const byId = new Map(all.map((x) => [x.id, x]));
    const works = all.length
      ? db.all(
          `SELECT p.id, p.path AS url, p.master_id FROM master_photos p
           WHERE p.master_id IN (${all.map(() => '?').join(',')}) ORDER BY p.id DESC LIMIT 60`,
          ...all.map((x) => x.id),
        )
      : [];
    // Не больше двух фото от одного мастера, чтобы лента была разнообразной.
    const perMaster = new Map();
    const feed = [];
    for (const w of works) {
      const n = perMaster.get(w.master_id) || 0;
      if (n >= 2) continue;
      perMaster.set(w.master_id, n + 1);
      feed.push({ url: w.url, master_id: w.master_id, master_name: byId.get(w.master_id).name });
      if (feed.length >= 9) break;
    }
    return {
      today: now.date,
      announcement: announcement(),
      top,
      free_today: freeToday,
      works: feed,
      counts: { masters: all.length, cities: new Set(all.map((x) => x.city).filter(Boolean)).size },
    };
  });

  // ---------- Избранные мастера ----------
  const favIds = (userId) =>
    db.all('SELECT master_id FROM favorites WHERE user_id = ? ORDER BY created_at DESC, rowid DESC', userId).map((r) => r.master_id);
  const addFav = (userId, masterId) => {
    if (db.one('SELECT 1 AS x FROM masters WHERE id = ? AND removed = 0', masterId)) {
      db.run('INSERT OR IGNORE INTO favorites(user_id, master_id) VALUES(?, ?)', userId, masterId);
    }
  };
  r.get('/api/favorites', (ctx) => ({ ids: favIds(requireUser(ctx).id) }));
  r.post('/api/favorites/:id', (ctx) => {
    const u = requireUser(ctx);
    const mid = intParam(ctx.params.id);
    if (ctx.body.on === false) db.run('DELETE FROM favorites WHERE user_id = ? AND master_id = ?', u.id, mid);
    else addFav(u.id, mid);
    return { ids: favIds(u.id) };
  });
  // После входа: перенести избранное, отмеченное до входа на этом телефоне.
  r.post('/api/favorites-merge', (ctx) => {
    const u = requireUser(ctx);
    const list = Array.isArray(ctx.body.ids) ? ctx.body.ids.slice(0, 100) : [];
    db.tx(() => {
      for (const id of list) if (toInt(id) > 0) addFav(u.id, toInt(id));
    });
    return { ids: favIds(u.id) };
  });

  r.get('/api/masters', (ctx) => {
    const q = str(ctx.query.q, 100).toLowerCase();
    const city = str(ctx.query.city, 100).toLowerCase();
    const gender = ctx.query.gender;
    // ids=1,2,3 — только эти мастера (для «Избранного»).
    const ids = ctx.query.ids != null
      ? new Set(String(ctx.query.ids).split(',').map(toInt).filter((n) => n > 0).slice(0, 200))
      : null;
    // salon=<id> — мастера одного салона (ссылка/QR-код салона).
    const salonId = ctx.query.salon != null ? toInt(ctx.query.salon) : null;
    // today=1 — только те, у кого ещё есть свободное время сегодня.
    const todayOnly = ctx.query.today === '1';
    const salonRow = salonId ? db.one("SELECT s.* FROM salons s JOIN users u ON u.id = s.owner_id WHERE s.id = ? AND u.status = 'active'", salonId) : null;
    const now = nowLocal();
    const out = [];
    for (const m of visibleMasters()) {
      if (salonId && m.salon_id !== salonId) continue;
      const e = eff(m);
      const services = servicesOf(m.id);
      if (city && e.city.toLowerCase() !== city) continue;
      if ((gender === 'men' || gender === 'women') && m.gender !== 'all' && m.gender !== gender) continue;
      if (q) {
        const hay = [m.name, m.salon_name, e.city, e.address, m.description, ...services.map((s) => s.name)].join(' ').toLowerCase();
        if (!hay.includes(q)) continue;
      }
      if (ids && !ids.has(m.id)) continue;
      const card = publicCard(m, services, now);
      if (todayOnly && card.next_free?.date !== now.date) continue;
      out.push(card);
    }
    const key = (x) => (x.next_free ? x.next_free.date + ' ' + x.next_free.time : '9999');
    out.sort((a, b) => b.featured - a.featured || key(a).localeCompare(key(b)) || (b.rating ?? 0) - (a.rating ?? 0));
    // Салоны, у которых ещё нет видимых мастеров: показываем с адресом и телефоном, запись — по звонку.
    const withMasters = new Set(visibleMasters().map((m) => m.salon_id).filter(Boolean));
    const salons = ids || todayOnly
      ? []
      : db
          .all(
            `SELECT s.* FROM salons s JOIN users u ON u.id = s.owner_id
             WHERE u.status = 'active' AND s.name <> '' AND s.phone <> '' AND s.city <> '' AND s.address <> '' ORDER BY s.id`,
          )
          .filter((s) => !withMasters.has(s.id))
          .filter((s) => !salonId || s.id === salonId)
          .filter((s) => !city || s.city.toLowerCase() === city)
          .filter((s) => !q || [s.name, s.city, s.address, s.description].join(' ').toLowerCase().includes(q))
          .map((s) => ({
            id: s.id, name: s.name, photo: s.photo, city: s.city, address: s.address, map_url: s.map_url,
            phone: s.phone, whatsapp: s.whatsapp || s.phone, description: s.description,
          }));
    return {
      today: now.date,
      masters: out,
      salons,
      salon: salonRow ? { id: salonRow.id, name: salonRow.name, city: salonRow.city, address: salonRow.address } : null,
    };
  });

  r.get('/api/masters/:id', (ctx) => {
    const m = loadMaster(intParam(ctx.params.id));
    const visible = isVisible(m);
    if (!m || (!visible && !canManage(ctx.user, m))) throw new HttpError(404, 'master_not_found');
    const e = eff(m);
    const now = nowLocal();
    const reviews = db
      .all(
        `SELECT r.rating, r.text, r.created_at, u.name AS client_name FROM reviews r
         LEFT JOIN users u ON u.id = r.client_id WHERE r.master_id = ? AND r.hidden = 0 ORDER BY r.id DESC LIMIT 50`,
        m.id,
      )
      .map((x) => ({ ...x, client_name: String(x.client_name || '').split(' ')[0] }));
    return {
      today: now.date,
      booking_days: config.bookingDaysAhead,
      master: {
        id: m.id, name: m.name, photo: m.photo, description: m.description, gender: m.gender,
        salon_name: m.salon_name || '', city: e.city, address: e.address, map_url: e.map_url, visible,
      },
      gallery: galleryOf(m.id),
      services: servicesOf(m.id),
      schedule: scheduleOf(m.id),
      days_off: daysOffOf(m.id, now.date),
      ...ratingOf(m.id), // rating, reviews (количество)
      review_list: reviews,
      // Клиент, который несколько раз не пришёл: предупреждение, а после лимита — запись только по звонку.
      ...(ctx.user?.role === 'client' ? noShowInfo(ctx.user, m) : {}),
    };
  });

  r.get('/api/masters/:id/slots', (ctx) => {
    const m = loadMaster(intParam(ctx.params.id));
    if (!m || (!isVisible(m) && !canManage(ctx.user, m))) throw new HttpError(404, 'master_not_found');
    const date = ctx.query.date;
    if (!isValidDate(date)) throw bad('bad_date');
    // move=<id записи> — клиент переносит свою запись: длительность как у записи, её собственное время не считается занятым.
    let duration;
    let exclude = null;
    if (ctx.query.move != null) {
      const b = movableBooking(ctx, intParam(ctx.query.move));
      if (b.master_id !== m.id) throw new HttpError(404, 'not_found');
      duration = b.duration;
      exclude = b.id;
    } else {
      // service=5 или services=5,7 (несколько услуг подряд)
      const raw = ctx.query.services != null ? String(ctx.query.services).split(',') : [ctx.query.service];
      duration = pickServices(m, raw).duration;
    }
    const now = nowLocal();
    const diff = daysBetween(now.date, date);
    if (diff < 0 || diff > config.bookingDaysAhead) return { working: false, slots: [], out_of_range: true };
    const d = daySlots(db, m.id, date, duration, now, exclude);
    return { ...d, location: d.location || eff(m).address };
  });

  // ---------- Перенос записи клиентом ----------
  const MAX_MOVES = 2;
  const isDayOff = (masterId, date) => !!db.one('SELECT 1 AS x FROM days_off WHERE master_id = ? AND date = ?', masterId, date);
  /** Можно ли клиенту перенести запись (без ошибки — для кнопки в «Моих записях»). */
  function moveProblem(b, now, masterVisible) {
    if (b.status !== 'active' || b.paid_amount != null) return 'cannot_move';
    if (minutesUntil(b.date, b.start, now) <= config.cancelMinBefore) return 'too_late_to_move';
    if ((b.move_count || 0) >= MAX_MOVES && !isDayOff(b.master_id, b.date)) return 'move_limit';
    if (!masterVisible) return 'master_unavailable';
    return null;
  }
  /** Запись клиента, которую можно перенести, иначе понятная ошибка. */
  function movableBooking(ctx, id) {
    const u = requireRole(ctx, 'client');
    requireActive(u);
    const b = db.one('SELECT * FROM bookings WHERE id = ?', id);
    if (!b || b.client_id !== u.id) throw new HttpError(404, 'not_found');
    const problem = moveProblem(b, nowLocal(), isVisible(loadMaster(b.master_id)));
    if (problem) throw bad(problem, { max: MAX_MOVES });
    return b;
  }

  r.post('/api/bookings/:id/move', (ctx) => {
    const { date, time } = ctx.body;
    if (!isValidDate(date) || !isValidTime(time)) throw bad('bad_date');
    db.tx(() => {
      const b = movableBooking(ctx, intParam(ctx.params.id));
      if (b.date === date && b.start === time) throw bad('same_time');
      const now = nowLocal();
      const diff = daysBetween(now.date, date);
      if (diff < 0 || diff > config.bookingDaysAhead) throw bad('bad_date');
      const m = loadMaster(b.master_id);
      const d = daySlots(db, m.id, date, b.duration, now, b.id);
      const slot = d.slots.find((s) => s.time === time);
      if (!slot || !slot.free) throw new HttpError(409, 'slot_taken');
      // Перенос из-за выходного мастера не считается в лимит переносов.
      const count = isDayOff(b.master_id, b.date) ? 0 : 1;
      db.run(
        `UPDATE bookings SET date = ?, start = ?, end = ?, location = ?, reminded_at = NULL,
           moved_from = ?, moved_at = datetime('now'), move_count = move_count + ? WHERE id = ?`,
        date, time, fromMin(toMin(time) + b.duration), d.location || eff(m).address, b.date + ' ' + b.start, count, b.id,
      );
      db.run('DELETE FROM waitlist WHERE client_id = ? AND master_id = ? AND date = ?', b.client_id, b.master_id, date);
    });
    const id = intParam(ctx.params.id);
    return { booking: clientView(db.one(`${CLIENT_BOOKING_SQL} WHERE b.id = ?`, id), nowLocal()) };
  });

  // ================= Записи (бронирование) =================
  /** Одна или несколько услуг мастера (до 6) → одна запись: время и цена складываются. */
  function pickServices(m, rawIds) {
    const ids = [...new Set((Array.isArray(rawIds) ? rawIds : [rawIds]).map(toInt).filter(Boolean))].slice(0, 6);
    const list = ids.map((id) => db.one('SELECT * FROM services WHERE id = ? AND master_id = ?', id, m.id)).filter(Boolean);
    if (!list.length || list.length !== ids.length) throw bad('service_required');
    return list.length === 1 ? list[0] : {
      id: list[0].id,
      name: list.map((s) => s.name).join(' + ').slice(0, 200),
      price: list.reduce((a, s) => a + s.price, 0),
      duration: list.reduce((a, s) => a + s.duration, 0),
    };
  }

  function createBooking(m, svc, date, time, extra) {
    if (!isValidDate(date) || !isValidTime(time)) throw bad('bad_date');
    return db.tx(() => {
      const now = nowLocal();
      const diff = daysBetween(now.date, date);
      if (diff < 0 || diff > config.bookingDaysAhead) throw bad('bad_date');
      if (extra.client_id) {
        const cnt = db.one(
          "SELECT COUNT(*) AS c FROM bookings WHERE client_id = ? AND status = 'active' AND (date > ? OR (date = ? AND end > ?))",
          extra.client_id, now.date, now.date, fromMin(now.minutes),
        ).c;
        if (cnt >= config.maxActiveBookings) throw bad('too_many_bookings', { max: config.maxActiveBookings });
      }
      const d = daySlots(db, m.id, date, svc.duration, now);
      const slot = d.slots.find((s) => s.time === time);
      if (!slot || !slot.free) throw new HttpError(409, 'slot_taken');
      const end = fromMin(toMin(time) + svc.duration);
      const id = Number(
        db.run(
          `INSERT INTO bookings(master_id, client_id, guest_name, guest_phone, service_id, service_name, price, duration, date, start, end, location, note)
           VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          m.id, extra.client_id ?? null, extra.guest_name ?? '', extra.guest_phone ?? '', svc.id, svc.name, svc.price, svc.duration,
          date, time, end, d.location || eff(m).address, extra.note ?? '',
        ).lastInsertRowid,
      );
      return id;
    });
  }

  const CLIENT_BOOKING_SQL = `
    SELECT b.*, m.name AS master_name, m.photo AS master_photo, m.phone AS m_phone, m.whatsapp AS m_whatsapp,
           s.name AS salon_name, s.phone AS s_phone, s.whatsapp AS s_whatsapp,
           rv.rating AS review_rating, rv.text AS review_text,
           EXISTS(SELECT 1 FROM days_off dof WHERE dof.master_id = b.master_id AND dof.date = b.date) AS master_off
    FROM bookings b
    JOIN masters m ON m.id = b.master_id
    LEFT JOIN salons s ON s.id = m.salon_id
    LEFT JOIN reviews rv ON rv.booking_id = b.id`;

  const masterVisible = (id) => isVisible(loadMaster(id));

  /** visOf — проверка «мастер виден» (для списка передаётся с запоминанием в пределах одного запроса). */
  function clientView(b, now, visOf = masterVisible) {
    const ended = isPast(b.date, b.end, now);
    return {
      id: b.id, master_id: b.master_id, service_id: b.service_id ?? null, master_name: b.master_name, master_photo: b.master_photo, salon_name: b.salon_name || '',
      phone: b.m_phone || b.s_phone || '',
      whatsapp: b.m_whatsapp || b.m_phone || b.s_whatsapp || b.s_phone || '',
      service_name: b.service_name, price: b.price, date: b.date, start: b.start, end: b.end, location: b.location, note: b.note,
      status: b.status === 'active' && ended ? 'done' : b.status,
      cancelled_by: b.cancelled_by, cancel_reason: b.cancel_reason || '',
      can_cancel: b.status === 'active' && minutesUntil(b.date, b.start, now) > config.cancelMinBefore,
      can_move: b.status === 'active' && !ended && !moveProblem(b, now, visOf(b.master_id)),
      moves_left: Math.max(0, MAX_MOVES - (b.move_count || 0)),
      // Мастер поставил выходной (отпуск) на день записи — клиента просим перенести.
      master_off: b.status === 'active' && !ended && !!b.master_off,
      moved_from: b.moved_from || '',
      can_review: !b.review_rating && (b.status === 'active' || b.status === 'done') && ended,
      review: b.review_rating ? { rating: b.review_rating, text: b.review_text } : null,
    };
  }

  r.post('/api/bookings', (ctx) => {
    const u = requireRole(ctx, 'client');
    requireActive(u);
    const b = ctx.body;
    const m = loadMaster(toInt(b.masterId));
    if (!isVisible(m)) throw new HttpError(404, 'master_not_found');
    const svc = pickServices(m, Array.isArray(b.serviceIds) ? b.serviceIds : [b.serviceId]);
    checkNoShows(u, m);
    const id = createBooking(m, svc, b.date, b.time, { client_id: u.id, note: str(b.note, 300) });
    db.run('DELETE FROM waitlist WHERE client_id = ? AND master_id = ? AND date = ?', u.id, m.id, b.date);
    return { booking: clientView(db.one(`${CLIENT_BOOKING_SQL} WHERE b.id = ?`, id), nowLocal()) };
  });

  // ---------- Лист ожидания ----------
  const MAX_WAITS = 5;
  /** Первое свободное время в этот день (или null). */
  const firstFree = (masterId, date, duration, now) => daySlots(db, masterId, date, duration, now).slots.find((s) => s.free)?.time ?? null;

  r.post('/api/waitlist', (ctx) => {
    const u = requireRole(ctx, 'client');
    requireActive(u);
    const m = loadMaster(toInt(ctx.body.masterId));
    if (!isVisible(m)) throw new HttpError(404, 'master_not_found');
    const date = ctx.body.date;
    const now = nowLocal();
    if (!isValidDate(date)) throw bad('bad_date');
    const diff = daysBetween(now.date, date);
    if (diff < 0 || diff > config.bookingDaysAhead) throw bad('bad_date');
    checkNoShows(u, m);
    const svc = pickServices(m, ctx.body.serviceIds);
    const ids = (Array.isArray(ctx.body.serviceIds) ? ctx.body.serviceIds : [ctx.body.serviceIds]).map(toInt).filter(Boolean);
    const has = db.one('SELECT id FROM waitlist WHERE client_id = ? AND master_id = ? AND date = ?', u.id, m.id, date);
    if (!has) {
      const cnt = db.one('SELECT COUNT(*) AS c FROM waitlist WHERE client_id = ? AND date >= ?', u.id, now.date).c;
      if (cnt >= MAX_WAITS) throw bad('too_many_waits', { max: MAX_WAITS });
    }
    db.run(
      `INSERT INTO waitlist(client_id, master_id, date, service_ids, duration) VALUES(?, ?, ?, ?, ?)
       ON CONFLICT(client_id, master_id, date) DO UPDATE SET service_ids = excluded.service_ids, duration = excluded.duration`,
      u.id, m.id, date, [...new Set(ids)].join(','), svc.duration,
    );
    return { ok: true };
  });

  r.delete('/api/waitlist/:id', (ctx) => {
    const u = requireRole(ctx, 'client');
    db.run('DELETE FROM waitlist WHERE id = ? AND client_id = ?', intParam(ctx.params.id), u.id);
    return { ok: true };
  });

  /** Мои ожидания: free_time — время, которое уже освободилось (можно записаться). */
  r.get('/api/my/waitlist', (ctx) => {
    const u = requireRole(ctx, 'client');
    const now = nowLocal();
    db.run('DELETE FROM waitlist WHERE client_id = ? AND date < ?', u.id, now.date);
    const rows = db.all(
      `SELECT w.*, m.name AS master_name FROM waitlist w JOIN masters m ON m.id = w.master_id
       WHERE w.client_id = ? ORDER BY w.date, w.id`, u.id,
    );
    return {
      items: rows.map((w) => {
        const m = loadMaster(w.master_id);
        return {
          id: w.id, master_id: w.master_id, master_name: w.master_name, date: w.date, service_ids: w.service_ids,
          free_time: m && isVisible(m) ? firstFree(w.master_id, w.date, w.duration, now) : null,
        };
      }),
    };
  });

  r.get('/api/my/bookings', (ctx) => {
    const u = requireRole(ctx, 'client');
    const now = nowLocal();
    const rows = db.all(`${CLIENT_BOOKING_SQL} WHERE b.client_id = ? ORDER BY b.date DESC, b.start DESC LIMIT 200`, u.id);
    const seen = new Map();
    const visOf = (id) => (seen.has(id) ? seen.get(id) : (seen.set(id, masterVisible(id)), seen.get(id)));
    return { today: now.date, bookings: rows.map((b) => clientView(b, now, visOf)) };
  });

  r.post('/api/bookings/:id/cancel', (ctx) => {
    const u = requireUser(ctx);
    const b = db.one('SELECT * FROM bookings WHERE id = ?', intParam(ctx.params.id));
    if (!b) throw new HttpError(404, 'not_found');
    const now = nowLocal();
    let by;
    if (u.role === 'client') {
      if (b.client_id !== u.id) throw new HttpError(404, 'not_found');
      if (b.status !== 'active' || b.paid_amount != null) throw bad('cannot_cancel');
      if (minutesUntil(b.date, b.start, now) <= config.cancelMinBefore) throw bad('too_late_to_cancel');
      by = 'client';
    } else {
      const m = loadMaster(b.master_id, { withRemoved: true });
      if (!canManage(u, m)) throw new HttpError(403, 'forbidden');
      if (b.paid_amount != null) throw bad('is_paid');
      if (b.status !== 'active') throw bad('cannot_cancel');
      by = u.role === 'admin' ? 'admin' : 'master';
    }
    db.run(
      "UPDATE bookings SET status = 'cancelled', cancelled_by = ?, cancel_reason = ?, cancelled_at = datetime('now') WHERE id = ?",
      by, str(ctx.body.reason, 300), b.id,
    );
    return { ok: true };
  });

  r.post('/api/bookings/:id/status', (ctx) => {
    const u = requireUser(ctx);
    const b = db.one('SELECT * FROM bookings WHERE id = ?', intParam(ctx.params.id));
    if (!b) throw new HttpError(404, 'not_found');
    const m = loadMaster(b.master_id, { withRemoved: true });
    if (!canManage(u, m)) throw new HttpError(403, 'forbidden');
    const status = ctx.body.status;
    if (!['done', 'no_show'].includes(status)) throw bad('bad_status');
    if (b.status === 'cancelled') throw bad('cannot_change');
    if (status === 'no_show' && b.paid_amount != null) throw bad('is_paid');
    if (!isPast(b.date, b.start)) throw bad('not_started_yet');
    db.run('UPDATE bookings SET status = ? WHERE id = ?', status, b.id);
    return { ok: true };
  });

  r.post('/api/bookings/:id/review', (ctx) => {
    const u = requireRole(ctx, 'client');
    requireActive(u);
    const b = db.one('SELECT * FROM bookings WHERE id = ?', intParam(ctx.params.id));
    if (!b || b.client_id !== u.id) throw new HttpError(404, 'not_found');
    if (b.status === 'cancelled' || b.status === 'no_show') throw bad('cannot_review');
    if (!isPast(b.date, b.end)) throw bad('cannot_review_yet');
    const rating = toInt(ctx.body.rating);
    if (!(rating >= 1 && rating <= 5)) throw bad('bad_rating');
    db.tx(() => {
      if (db.one('SELECT 1 AS x FROM reviews WHERE booking_id = ?', b.id)) throw bad('already_reviewed');
      db.run('INSERT INTO reviews(booking_id, master_id, client_id, rating, text) VALUES(?, ?, ?, ?, ?)', b.id, b.master_id, u.id, rating, str(ctx.body.text, 1000));
      if (b.status === 'active') db.run("UPDATE bookings SET status = 'done' WHERE id = ?", b.id);
    });
    return { ok: true };
  });

  // ================= Кабинет мастера / салона =================
  const requireProvider = (ctx) => {
    const u = requireRole(ctx, 'master', 'salon');
    requireActive(u);
    return u;
  };
  const salonOf = (u) => db.one('SELECT * FROM salons WHERE owner_id = ?', u.id);
  const salonComplete = (s) => !!(s.name && s.phone && s.city && s.address);
  const masterSummary = (m) => ({
    id: m.id, name: m.name, photo: m.photo, active: !!m.active, visible: isVisible(m), checklist: checklist(m),
  });

  /** Владелец салона: сам салон, или админ, который открыл кабинет салона (?salon=<id>). */
  function salonOwner(ctx) {
    const me = requireUser(ctx);
    if (me.role === 'admin' && ctx.query.salon != null) {
      const target = db.one("SELECT * FROM users WHERE id = ? AND role = 'salon'", toInt(ctx.query.salon));
      if (!target) throw new HttpError(404, 'not_found');
      return target;
    }
    const u = requireProvider(ctx);
    if (u.role !== 'salon') throw new HttpError(403, 'forbidden');
    return u;
  }

  r.get('/api/panel', (ctx) => {
    if (ctx.user?.role === 'admin' && ctx.query.salon != null) {
      const u = salonOwner(ctx);
      const s = salonOf(u);
      const masters = db.all('SELECT id FROM masters WHERE salon_id = ? AND removed = 0 ORDER BY id', s.id).map((x) => masterSummary(loadMaster(x.id)));
      return { status: 'active', kind: 'salon', salon: s, masters, salon_complete: salonComplete(s), owner_status: u.status, by_admin: true };
    }
    const u = requireRole(ctx, 'master', 'salon');
    if (u.status !== 'active') return { status: u.status, reject_reason: u.reject_reason || '' };
    if (u.role === 'master') {
      const m = loadMaster(db.one('SELECT id FROM masters WHERE user_id = ?', u.id).id);
      return { status: 'active', kind: 'master', master: masterSummary(m) };
    }
    const s = salonOf(u);
    const masters = db.all('SELECT id FROM masters WHERE salon_id = ? AND removed = 0 ORDER BY id', s.id).map((x) => masterSummary(loadMaster(x.id)));
    return {
      status: 'active', kind: 'salon', salon: s, masters,
      salon_complete: salonComplete(s),
    };
  });

  r.put('/api/panel/salon', (ctx) => {
    const u = salonOwner(ctx);
    const b = ctx.body;
    const v = {
      name: reqStr(b.name, 'name_required', 80),
      phone: optPhone(b.phone),
      whatsapp: optPhone(b.whatsapp, 'bad_whatsapp'),
      city: str(b.city, 60),
      address: str(b.address, 200),
      map_url: safeUrl(b.map_url),
      description: str(b.description, 1000),
    };
    db.run(
      'UPDATE salons SET name = ?, phone = ?, whatsapp = ?, city = ?, address = ?, map_url = ?, description = ? WHERE owner_id = ?',
      v.name, v.phone, v.whatsapp, v.city, v.address, v.map_url, v.description, u.id,
    );
    return salonOf(u);
  });

  r.post('/api/panel/salon/photo', (ctx) => {
    const u = salonOwner(ctx);
    const s = salonOf(u);
    const photo = savePhoto(ctx.body.dataUrl, s.photo);
    db.run('UPDATE salons SET photo = ? WHERE id = ?', photo, s.id);
    return { photo };
  });

  r.post('/api/panel/masters', (ctx) => {
    const u = salonOwner(ctx);
    const s = salonOf(u);
    const name = reqStr(ctx.body.name, 'name_required', 80);
    const id = Number(db.run('INSERT INTO masters(salon_id, name) VALUES(?, ?)', s.id, name).lastInsertRowid);
    return { id };
  });

  r.post('/api/panel/masters/:id/remove', (ctx) => {
    const u = salonOwner(ctx);
    const m = loadMaster(intParam(ctx.params.id));
    if (!m || m.salon_owner_id !== u.id) throw new HttpError(404, 'master_not_found');
    const now = nowLocal();
    const future = db.one(
      "SELECT COUNT(*) AS c FROM bookings WHERE master_id = ? AND status = 'active' AND (date > ? OR (date = ? AND end > ?))",
      m.id, now.date, now.date, fromMin(now.minutes),
    ).c;
    if (future > 0) throw bad('has_future_bookings', { count: future });
    db.run('UPDATE masters SET removed = 1 WHERE id = ?', m.id);
    return { ok: true };
  });

  // ---------- Управление конкретным мастером (сам мастер, его салон или админ) ----------
  function manageable(ctx) {
    const u = requireUser(ctx);
    if (u.role === 'client') throw new HttpError(403, 'forbidden');
    if (u.role !== 'admin') requireActive(u);
    const m = loadMaster(intParam(ctx.params.id));
    if (!m || !canManage(u, m)) throw new HttpError(404, 'master_not_found');
    return { u, m };
  }

  function manageView(m) {
    const now = nowLocal();
    return {
      today: now.date,
      now: fromMin(now.minutes),
      master: {
        id: m.id, name: m.name, phone: m.phone, whatsapp: m.whatsapp, city: m.city, address: m.address, map_url: m.map_url,
        description: m.description, gender: m.gender, photo: m.photo, active: !!m.active, salon_id: m.salon_id, salon_name: m.salon_name || '',
        owner_status: m.owner_status,
      },
      salon_defaults: m.salon_id
        ? { phone: m.salon_phone, whatsapp: m.salon_whatsapp, city: m.salon_city, address: m.salon_address, map_url: m.salon_map_url }
        : null,
      services: servicesOf(m.id),
      schedule: scheduleOf(m.id),
      days_off: daysOffOf(m.id, now.date),
      gallery: galleryOf(m.id),
      gallery_max: config.galleryMax,
      checklist: checklist(m),
      visible: isVisible(m),
    };
  }

  r.get('/api/manage/masters/:id', (ctx) => manageView(manageable(ctx).m));

  r.put('/api/manage/masters/:id', (ctx) => {
    const { m } = manageable(ctx);
    const b = ctx.body;
    const gender = ['men', 'women', 'all'].includes(b.gender) ? b.gender : 'all';
    const v = {
      name: reqStr(b.name, 'name_required', 80),
      phone: optPhone(b.phone),
      whatsapp: optPhone(b.whatsapp, 'bad_whatsapp'),
      city: str(b.city, 60),
      address: str(b.address, 200),
      map_url: safeUrl(b.map_url),
      description: str(b.description, 1000),
    };
    db.run(
      'UPDATE masters SET name = ?, phone = ?, whatsapp = ?, city = ?, address = ?, map_url = ?, description = ?, gender = ? WHERE id = ?',
      v.name, v.phone, v.whatsapp, v.city, v.address, v.map_url, v.description, gender, m.id,
    );
    return manageView(loadMaster(m.id));
  });

  r.post('/api/manage/masters/:id/active', (ctx) => {
    const { m } = manageable(ctx);
    db.run('UPDATE masters SET active = ? WHERE id = ?', ctx.body.active ? 1 : 0, m.id);
    return { ok: true };
  });

  r.post('/api/manage/masters/:id/photo', (ctx) => {
    const { m } = manageable(ctx);
    const photo = savePhoto(ctx.body.dataUrl, m.photo);
    db.run('UPDATE masters SET photo = ? WHERE id = ?', photo, m.id);
    return { photo };
  });

  // ---------- Фото работ ----------
  r.post('/api/manage/masters/:id/gallery', (ctx) => {
    const { m } = manageable(ctx);
    const count = () => db.one('SELECT COUNT(*) AS c FROM master_photos WHERE master_id = ?', m.id).c;
    if (count() >= config.galleryMax) throw bad('gallery_full', { max: config.galleryMax });
    const p = savePhoto(ctx.body.dataUrl);
    try {
      db.tx(() => {
        if (count() >= config.galleryMax) throw bad('gallery_full', { max: config.galleryMax });
        db.run('INSERT INTO master_photos(master_id, path) VALUES(?, ?)', m.id, p);
      });
    } catch (e) {
      deleteUpload(p);
      throw e;
    }
    return { gallery: galleryOf(m.id) };
  });

  r.delete('/api/manage/masters/:id/gallery/:photoId', (ctx) => {
    const { m } = manageable(ctx);
    const ph = db.one('SELECT * FROM master_photos WHERE id = ? AND master_id = ?', intParam(ctx.params.photoId), m.id);
    if (!ph) throw new HttpError(404, 'not_found');
    db.run('DELETE FROM master_photos WHERE id = ?', ph.id);
    deleteUpload(ph.path);
    return { gallery: galleryOf(m.id) };
  });

  r.put('/api/manage/masters/:id/services', (ctx) => {
    const { m } = manageable(ctx);
    const list = ctx.body.services;
    if (!Array.isArray(list) || list.length > 50) throw bad('bad_services');
    const clean = list.map((s) => {
      const name = reqStr(s?.name, 'service_name_required', 80);
      const price = toInt(s.price);
      const duration = toInt(s.duration);
      if (!(price >= 0 && price <= 10_000_000)) throw bad('bad_price', { service: name });
      if (!(duration >= 5 && duration <= 600)) throw bad('bad_duration', { service: name });
      return { id: toInt(s.id), name, price, duration };
    });
    db.tx(() => {
      const existing = new Set(servicesOf(m.id).map((s) => s.id));
      const keep = new Set(clean.filter((s) => existing.has(s.id)).map((s) => s.id));
      for (const id of existing) if (!keep.has(id)) db.run('DELETE FROM services WHERE id = ?', id);
      clean.forEach((s, i) => {
        if (keep.has(s.id)) db.run('UPDATE services SET name = ?, price = ?, duration = ?, sort = ? WHERE id = ?', s.name, s.price, s.duration, i, s.id);
        else db.run('INSERT INTO services(master_id, name, price, duration, sort) VALUES(?, ?, ?, ?, ?)', m.id, s.name, s.price, s.duration, i);
      });
    });
    return manageView(loadMaster(m.id));
  });

  const DAY_MIN = 24 * 60;
  r.put('/api/manage/masters/:id/schedule', (ctx) => {
    const { m } = manageable(ctx);
    const days = ctx.body.days;
    if (!Array.isArray(days) || days.length > 7) throw bad('bad_schedule');
    const seen = new Set();
    const clean = days.map((d) => {
      const wd = toInt(d?.weekday);
      if (!d || typeof d !== 'object') throw bad('bad_schedule');
      if (!(wd >= 0 && wd <= 6) || seen.has(wd)) throw bad('bad_schedule');
      seen.add(wd);
      // Конец не позже начала = работаю после полуночи: 00:00 → 24:00, 02:00 → 26:00 (до 08:00 утра).
      if (!isValidTime(d.start)) throw bad('bad_hours', { weekday: wd });
      const sMin = toMin(d.start);
      const night = (x) => {
        if (x === '24:00') return DAY_MIN;
        if (!isValidTime(x)) return null;
        const v = toMin(x);
        return v > sMin ? v : v <= 8 * 60 ? v + DAY_MIN : null;
      };
      const eMin = night(d.end);
      if (eMin == null) throw bad('bad_hours', { weekday: wd });
      d = { ...d, end: fromMin(eMin) };
      let bs = null;
      let be = null;
      if (d.break_start || d.break_end) {
        // перерыв может быть и ночью: 23:30–00:30
        const bsMin = d.break_start === d.start ? sMin : night(d.break_start);
        const beMin = night(d.break_end);
        if (bsMin == null || beMin == null || bsMin >= beMin || beMin > eMin) throw bad('bad_break', { weekday: wd });
        bs = fromMin(bsMin);
        be = fromMin(beMin);
      }
      return { wd, start: d.start, end: d.end, bs, be, location: str(d.location, 200) };
    });
    db.tx(() => {
      db.run('DELETE FROM schedule WHERE master_id = ?', m.id);
      for (const d of clean) {
        db.run(
          'INSERT INTO schedule(master_id, weekday, start, end, break_start, break_end, location) VALUES(?, ?, ?, ?, ?, ?, ?)',
          m.id, d.wd, d.start, d.end, d.bs, d.be, d.location,
        );
      }
    });
    return manageView(loadMaster(m.id));
  });

  // Выходной: один день {date} или отпуск {from, to} (до 60 дней). Отвечает, сколько записей клиентов попало на эти дни.
  r.post('/api/manage/masters/:id/daysoff', (ctx) => {
    const { m } = manageable(ctx);
    const today = nowLocal().date;
    const from = ctx.body.from ?? ctx.body.date;
    const to = ctx.body.to ?? from;
    if (!isValidDate(from) || !isValidDate(to) || from < today || to < from) throw bad('bad_date');
    const n = daysBetween(from, to);
    if (n > 60) throw bad('too_long_off', { max: 60 });
    db.tx(() => {
      for (let i = 0; i <= n; i++) db.run('INSERT OR IGNORE INTO days_off(master_id, date) VALUES(?, ?)', m.id, addDays(from, i));
    });
    const affected = db.one(
      "SELECT COUNT(*) AS c FROM bookings WHERE master_id = ? AND status = 'active' AND date BETWEEN ? AND ?", m.id, from, to,
    ).c;
    return { days_off: daysOffOf(m.id, today), affected };
  });

  // Убрать выходной: один день или сразу весь отпуск (?to=YYYY-MM-DD).
  r.delete('/api/manage/masters/:id/daysoff/:date', (ctx) => {
    const { m } = manageable(ctx);
    const from = ctx.params.date;
    const to = isValidDate(ctx.query.to) && ctx.query.to >= from ? ctx.query.to : from;
    db.run('DELETE FROM days_off WHERE master_id = ? AND date BETWEEN ? AND ?', m.id, from, to);
    return { days_off: daysOffOf(m.id, nowLocal().date) };
  });

  // Запись клиента вручную (например, клиент позвонил мастеру по телефону).
  // Касса: можно несколько услуг сразу и любое время (даже вне графика), но только если оно ни с кем не пересекается.
  r.post('/api/manage/masters/:id/bookings', (ctx) => {
    const { m } = manageable(ctx);
    const b = ctx.body;
    const svc = pickServices(m, Array.isArray(b.serviceIds) ? b.serviceIds : [b.serviceId]);
    const guest_name = reqStr(b.clientName, 'client_name_required', 80);
    const guest_phone = optPhone(b.clientPhone);
    const extra = { guest_name, guest_phone, note: str(b.note, 300) };
    const id = b.anyTime ? createFreeTimeBooking(m, svc, b.date, b.time, extra) : createBooking(m, svc, b.date, b.time, extra);
    return { id };
  });

  /** Запись в любое время (касса): вне графика можно, а поверх другого клиента — нельзя. Сегодня можно и задним числом. */
  function createFreeTimeBooking(m, svc, date, time, extra) {
    if (!isValidDate(date) || !isValidTime(time)) throw bad('bad_date');
    return db.tx(() => {
      const now = nowLocal();
      const diff = daysBetween(now.date, date);
      if (diff < 0 || diff > config.bookingDaysAhead) throw bad('bad_date');
      const startMin = toMin(time);
      const endMin = startMin + svc.duration;
      if (endMin > 24 * 60) throw bad('past_midnight');
      const start = time;
      const end = fromMin(endMin);
      const clash = db.one(
        `SELECT start, end FROM bookings WHERE master_id = ? AND date = ? AND status <> 'cancelled' AND start < ? AND end > ?
         ORDER BY start LIMIT 1`,
        m.id, date, end, start,
      );
      if (clash) throw new HttpError(409, 'busy_at', { from: clash.start, to: clash.end });
      const sch = db.one('SELECT location FROM schedule WHERE master_id = ? AND weekday = ?', m.id, weekdayOf(date));
      return Number(
        db.run(
          `INSERT INTO bookings(master_id, client_id, guest_name, guest_phone, service_id, service_name, price, duration, date, start, end, location, note)
           VALUES(?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          m.id, extra.guest_name, extra.guest_phone, svc.id, svc.name, svc.price, svc.duration,
          date, start, end, sch?.location || eff(m).address, extra.note,
        ).lastInsertRowid,
      );
    });
  }

  // Свободное время для кассы: длительность = сумма выбранных услуг. Работает и пока мастер скрыт от клиентов.
  r.get('/api/manage/masters/:id/slots', (ctx) => {
    const { m } = manageable(ctx);
    const date = ctx.query.date;
    if (!isValidDate(date)) throw bad('bad_date');
    const duration = toInt(ctx.query.duration);
    if (!(duration >= 5 && duration <= 12 * 60)) throw bad('service_required');
    return daySlots(db, m.id, date, duration, nowLocal());
  });

  // ---------- Касса: оплата ----------
  const PAY_METHODS = ['cash', 'card', 'kaspi'];
  function managedBooking(ctx) {
    const u = requireUser(ctx);
    if (u.role === 'client') throw new HttpError(403, 'forbidden');
    if (u.role !== 'admin') requireActive(u);
    const b = db.one('SELECT * FROM bookings WHERE id = ?', intParam(ctx.params.id));
    if (!b) throw new HttpError(404, 'not_found');
    if (!canManage(u, loadMaster(b.master_id, { withRemoved: true }))) throw new HttpError(403, 'forbidden');
    return b;
  }

  r.post('/api/bookings/:id/pay', (ctx) => {
    const b = managedBooking(ctx);
    if (b.status === 'cancelled') throw bad('cannot_pay_cancelled');
    if (b.date > nowLocal().date) throw bad('cannot_pay_future');
    const amount = toInt(ctx.body.amount);
    if (!(amount >= 0 && amount <= 10_000_000)) throw bad('bad_amount');
    const method = ctx.body.method;
    if (!PAY_METHODS.includes(method)) throw bad('bad_pay_method');
    // Оплатил — значит пришёл: «не пришёл» и прошедшая активная запись становятся «пришёл».
    const status = b.status === 'no_show' || (b.status === 'active' && isPast(b.date, b.start)) ? 'done' : b.status;
    db.run("UPDATE bookings SET paid_amount = ?, pay_method = ?, paid_at = datetime('now'), status = ? WHERE id = ?", amount, method, status, b.id);
    return { ok: true };
  });

  r.delete('/api/bookings/:id/pay', (ctx) => {
    const b = managedBooking(ctx);
    db.run('UPDATE bookings SET paid_amount = NULL, pay_method = NULL, paid_at = NULL WHERE id = ?', b.id);
    return { ok: true };
  });

  // ---------- Касса: отчёт по деньгам за период ----------
  r.get('/api/manage/cash', (ctx) => {
    const ids = managedIds(ctx);
    const now = nowLocal();
    const { from, to } = cashPeriod(ctx.query.period, now);
    const inList = ids.map(() => '?').join(',') || 'NULL';
    const rows = db.raw
      .prepare(
        `SELECT b.master_id, m.name AS master_name, b.price, b.paid_amount, b.pay_method, b.date, b.start, b.end, b.status
         FROM bookings b JOIN masters m ON m.id = b.master_id
         WHERE b.master_id IN (${inList}) AND b.date >= ? AND b.date <= ? AND b.status <> 'cancelled'`,
      )
      .all(...ids, from, to);
    const out = { from, to, total: 0, paid_count: 0, methods: { cash: 0, card: 0, kaspi: 0 }, unpaid_count: 0, unpaid_sum: 0, expected: 0, masters: [] };
    const mst = new Map();
    for (const b of rows) {
      if (b.paid_amount != null) {
        out.total += b.paid_amount;
        out.paid_count++;
        if (b.pay_method in out.methods) out.methods[b.pay_method] += b.paid_amount;
        const x = mst.get(b.master_id) || { name: b.master_name, total: 0, count: 0 };
        x.total += b.paid_amount;
        x.count++;
        mst.set(b.master_id, x);
      } else if (b.status === 'no_show') {
        continue;
      } else if (b.status === 'done' || isPast(b.date, b.end, now)) {
        out.unpaid_count++;
        out.unpaid_sum += b.price;
      } else {
        out.expected += b.price;
      }
    }
    if (ids.length > 1) out.masters = [...mst.values()].sort((a, b) => b.total - a.total);
    const exp = expensesOf(ctx, from, to);
    out.expenses_total = exp.reduce((a, e) => a + e.amount, 0);
    out.expenses = {};
    for (const e of exp) out.expenses[e.category] = (out.expenses[e.category] || 0) + e.amount;
    out.profit = out.total - out.expenses_total;
    return { today: now.date, ...out };
  });

  function cashPeriod(period, now) {
    if (period === 'week') {
      const s = addDays(now.date, -weekdayOf(now.date));
      return { from: s, to: addDays(s, 6) };
    }
    if (period === 'month' || period === 'prev_month') {
      let s = now.date.slice(0, 8) + '01';
      if (period === 'prev_month') s = addDays(s, -1).slice(0, 8) + '01';
      return { from: s, to: addDays(addDays(s, 32).slice(0, 8) + '01', -1) };
    }
    const d = isValidDate(period) ? period : now.date;
    return { from: d, to: d };
  }

  // ---------- Касса: свои клиенты (все, кто записывался — онлайн или через кассу) ----------
  r.get('/api/manage/clients', (ctx) => {
    const ids = managedIds(ctx);
    if (!ids.length) return { clients: [] };
    const now = nowLocal();
    const inList = ids.map(() => '?').join(',');
    const rows = db.raw
      .prepare(
        `SELECT b.id, b.date, b.start, b.end, b.status, b.price, b.paid_amount, b.service_name, b.master_id, m.salon_id,
                COALESCE(cu.name, b.guest_name) AS name, COALESCE(cu.phone, b.guest_phone) AS phone
         FROM bookings b JOIN masters m ON m.id = b.master_id LEFT JOIN users cu ON cu.id = b.client_id
         WHERE b.master_id IN (${inList}) ORDER BY b.date DESC, b.start DESC`,
      )
      .all(...ids);
    const map = new Map();
    for (const b of rows) {
      const name = String(b.name || '').trim();
      const phone = String(b.phone || '');
      if (!name && !phone) continue;
      const key = phone ? 'p' + phone : 'n' + name.toLowerCase();
      let c = map.get(key);
      if (!c) {
        // Первая (самая свежая) запись даёт актуальное имя.
        c = { key, owner: ownerOf({ id: b.master_id, salon_id: b.salon_id }), name, phone, visits: 0, no_show: 0, spent: 0, last: null, next: null, history: [], note: '' };
        map.set(key, c);
      }
      const visited = b.status === 'done' || (b.status === 'active' && isPast(b.date, b.end, now));
      if (visited) {
        c.visits++;
        c.spent += b.paid_amount ?? b.price;
        if (!c.last) c.last = b.date;
      } else if (b.status === 'no_show') c.no_show++;
      else if (b.status === 'active') c.next = { date: b.date, start: b.start };
      if (c.history.length < 20) {
        c.history.push({ id: b.id, date: b.date, start: b.start, service_name: b.service_name, price: b.price, paid_amount: b.paid_amount, status: b.status === 'active' && isPast(b.date, b.end, now) ? 'done' : b.status });
      }
    }
    let clients = [...map.values()];
    const notes = notesFor(clients.map((c) => c.owner));
    for (const c of clients) {
      c.note = notes.get(c.owner + '|' + c.key) || '';
      delete c.owner;
    }
    const q = String(ctx.query.q || '').trim().toLowerCase();
    if (q) {
      const digits = q.replace(/\D/g, '');
      clients = clients.filter((c) => c.name.toLowerCase().includes(q) || c.note.toLowerCase().includes(q) || (digits.length >= 3 && c.phone.includes(digits)));
    }
    clients.sort((a, b) => (b.last || b.next?.date || '').localeCompare(a.last || a.next?.date || '') || b.visits - a.visits);
    return { today: now.date, total: clients.length, clients: clients.slice(0, 500) };
  });

  function managerView(b, now, notes = null) {
    const ended = isPast(b.date, b.end, now);
    const started = isPast(b.date, b.start, now);
    return {
      id: b.id, master_id: b.master_id, master_name: b.master_name,
      client_name: b.client_user_name || b.guest_name || '', client_phone: b.client_user_phone || b.guest_phone || '',
      manual: !b.client_id,
      client_id: b.client_id || null,
      service_name: b.service_name, price: b.price, date: b.date, start: b.start, end: b.end, location: b.location, note: b.note,
      status: b.status === 'active' && ended ? 'done' : b.status,
      raw_status: b.status,
      cancelled_by: b.cancelled_by, cancel_reason: b.cancel_reason || '',
      can_cancel: b.status === 'active' && !ended && b.paid_amount == null,
      paid_amount: b.paid_amount ?? null, pay_method: b.pay_method || null,
      client_key: clientKeyOf(b.client_user_name || b.guest_name, b.client_user_phone || b.guest_phone),
      client_note: notes?.get(ownerOf({ id: b.master_id, salon_id: b.master_salon_id }) + '|' + clientKeyOf(b.client_user_name || b.guest_name, b.client_user_phone || b.guest_phone)) || '',
      can_pay: b.status !== 'cancelled' && b.date <= now.date,
      can_remind: b.status === 'active' && !started && !!(b.client_user_phone || b.guest_phone),
      reminded: !!b.reminded_at,
      moved_from: b.moved_from || '',
      can_mark: b.status !== 'cancelled' && started,
      master_off: b.status === 'active' && !ended && !!b.master_off,
      review: b.review_rating ? { rating: b.review_rating, text: b.review_text } : null,
    };
  }
  const MANAGER_BOOKING_SQL = `
    SELECT b.*, m.name AS master_name, m.salon_id AS master_salon_id, cu.name AS client_user_name, cu.phone AS client_user_phone,
           rv.rating AS review_rating, rv.text AS review_text,
           EXISTS(SELECT 1 FROM days_off dof WHERE dof.master_id = b.master_id AND dof.date = b.date) AS master_off
    FROM bookings b
    JOIN masters m ON m.id = b.master_id
    LEFT JOIN users cu ON cu.id = b.client_id
    LEFT JOIN reviews rv ON rv.booking_id = b.id`;

  /** Чьи заметки и расходы: 's<id>' — салон (общие для всех его мастеров), 'm<id>' — частный мастер. */
  const ownerOf = (m) => (m.salon_id ? 's' + m.salon_id : 'm' + m.id);
  /** Ключ клиента: по телефону, а если его нет — по имени (как в списке клиентов кассы). */
  const clientKeyOf = (name, phone) => (phone ? 'p' + phone : 'n' + String(name || '').trim().toLowerCase());
  /** Заметки нескольких владельцев: Map('owner|key' → текст). */
  function notesFor(owners) {
    const list = [...new Set(owners)];
    if (!list.length) return new Map();
    const rows = db.raw
      .prepare(`SELECT owner, client_key, note FROM client_notes WHERE owner IN (${list.map(() => '?').join(',')})`)
      .all(...list);
    return new Map(rows.map((x) => [x.owner + '|' + x.client_key, x.note]));
  }

  // ---------- «Не пришёл» ----------
  /** После стольких неявок подряд онлайн-запись к этому мастеру (салону) закрыта — только по звонку. */
  const NO_SHOW_LIMIT = 3;
  /** Все мастера владельца ('s5' — салон, 'm3' — частный мастер). */
  const ownerMasterIds = (owner) =>
    owner[0] === 's'
      ? db.all('SELECT id FROM masters WHERE salon_id = ?', Number(owner.slice(1))).map((x) => x.id)
      : [Number(owner.slice(1))];
  /**
   * Сколько раз клиент не пришёл после своего последнего визита: Map('owner|key' → число).
   * Пришёл хоть раз (или мастер исправил отметку на «Пришёл») — счёт начинается заново.
   */
  function noShowsFor(owners, now) {
    const list = [...new Set(owners)];
    const ids = [...new Set(list.flatMap(ownerMasterIds))];
    const map = new Map();
    if (!ids.length) return map;
    const rows = db.raw
      .prepare(
        `SELECT b.status, b.date, b.end, b.master_id, m.salon_id,
                COALESCE(cu.name, b.guest_name) AS name, COALESCE(NULLIF(cu.phone, ''), b.guest_phone) AS phone
         FROM bookings b JOIN masters m ON m.id = b.master_id LEFT JOIN users cu ON cu.id = b.client_id
         WHERE b.master_id IN (${ids.map(() => '?').join(',')}) AND b.status IN ('done', 'no_show', 'active')
         ORDER BY b.date DESC, b.start DESC`,
      )
      .all(...ids);
    const settled = new Set();
    for (const b of rows) {
      if (!String(b.name || '').trim() && !b.phone) continue;
      const k = ownerOf({ id: b.master_id, salon_id: b.salon_id }) + '|' + clientKeyOf(b.name, b.phone);
      if (settled.has(k)) continue;
      if (b.status === 'no_show') map.set(k, (map.get(k) || 0) + 1);
      else if (b.status === 'done' || isPast(b.date, b.end, now)) settled.add(k);
    }
    return map;
  }
  /** Неявки клиента-пользователя у этого мастера (его салона). */
  const noShowsOfClient = (u, m) => {
    const owner = ownerOf(m);
    return noShowsFor([owner], nowLocal()).get(owner + '|' + clientKeyOf(u.name, u.phone)) || 0;
  };
  /** Для страницы мастера: сколько неявок и (если запись закрыта) как позвонить. */
  const noShowInfo = (u, m) => {
    const n = noShowsOfClient(u, m);
    if (!n) return {};
    const e = eff(m);
    return {
      no_shows: n,
      no_show_limit: NO_SHOW_LIMIT,
      ...(n >= NO_SHOW_LIMIT ? { call: { phone: e.phone, whatsapp: e.whatsapp } } : {}),
    };
  };
  /** Клиент слишком часто не приходил — записаться онлайн нельзя, только позвонить. */
  const checkNoShows = (u, m) => {
    if (noShowsOfClient(u, m) >= NO_SHOW_LIMIT) throw bad('no_show_blocked');
  };
  /**
   * Касса: ?master=<id> — один мастер, ?master=all — все свои.
   * Возвращает { owner, masterId }. write=true — нужен один владелец (у админа «все» не подходит).
   */
  function kassaScope(ctx, write) {
    const u = requireUser(ctx);
    if (u.role === 'client') throw new HttpError(403, 'forbidden');
    if (u.role !== 'admin') requireActive(u);
    if (ctx.query.master === 'all') {
      if (u.role === 'salon') return { owner: 's' + salonOf(u).id, masterId: null };
      if (u.role === 'master') {
        const id = db.one('SELECT id FROM masters WHERE user_id = ?', u.id).id;
        return { owner: 'm' + id, masterId: id };
      }
      if (write) throw bad('pick_master');
      return { owner: null, masterId: null };
    }
    const m = loadMaster(toInt(ctx.query.master), { withRemoved: true });
    if (!m || !canManage(u, m)) throw new HttpError(404, 'master_not_found');
    return { owner: ownerOf(m), masterId: m.id };
  }

  /** Какие мастера доступны: ?master=<id> или ?master=all (все свои). */
  function managedIds(ctx) {
    const u = requireUser(ctx);
    if (u.role === 'client') throw new HttpError(403, 'forbidden');
    if (u.role !== 'admin') requireActive(u);
    if (ctx.query.master === 'all') {
      if (u.role === 'salon') return db.all('SELECT id FROM masters WHERE salon_id = ?', salonOf(u).id).map((x) => x.id);
      if (u.role === 'master') return [db.one('SELECT id FROM masters WHERE user_id = ?', u.id).id];
      return db.all('SELECT id FROM masters').map((x) => x.id);
    }
    const m = loadMaster(toInt(ctx.query.master), { withRemoved: true });
    if (!m || !canManage(u, m)) throw new HttpError(404, 'master_not_found');
    return [m.id];
  }

  // Мастер отправил клиенту напоминание в WhatsApp — отмечаем, чтобы не напомнить дважды.
  r.post('/api/bookings/:id/reminded', (ctx) => {
    const u = requireUser(ctx);
    const b = db.one('SELECT * FROM bookings WHERE id = ?', intParam(ctx.params.id));
    if (!b) throw new HttpError(404, 'not_found');
    if (!canManage(u, loadMaster(b.master_id, { withRemoved: true }))) throw new HttpError(403, 'forbidden');
    db.run("UPDATE bookings SET reminded_at = datetime('now') WHERE id = ?", b.id);
    return { ok: true };
  });

  // Статистика: неделя, месяц, прошлый месяц.
  r.get('/api/manage/stats', (ctx) => {
    const ids = managedIds(ctx);
    const now = nowLocal();
    const monthStart = now.date.slice(0, 8) + '01';
    const monthEnd = addDays(addDays(monthStart, 32).slice(0, 8) + '01', -1);
    const prevStart = addDays(monthStart, -1).slice(0, 8) + '01';
    const weekStart = addDays(now.date, -weekdayOf(now.date));
    const periods = {
      week: [weekStart, addDays(weekStart, 6)],
      month: [monthStart, monthEnd],
      prev_month: [prevStart, addDays(monthStart, -1)],
    };
    const inList = ids.map(() => '?').join(',') || 'NULL';
    const rows = db.raw
      .prepare(
        `SELECT b.master_id, m.name AS master_name, b.service_name, b.price, b.paid_amount, b.date, b.start, b.end, b.status
         FROM bookings b JOIN masters m ON m.id = b.master_id
         WHERE b.master_id IN (${inList}) AND b.date >= ? AND b.date <= ?`,
      )
      .all(...ids, prevStart, monthEnd > periods.week[1] ? monthEnd : periods.week[1]);

    const out = {};
    for (const [key, [from, to]] of Object.entries(periods)) {
      const s = { from, to, visits: 0, revenue: 0, upcoming: 0, upcoming_revenue: 0, no_show: 0, cancelled: 0, services: [], masters: [] };
      const svc = new Map();
      const mst = new Map();
      for (const b of rows) {
        if (b.date < from || b.date > to) continue;
        if (b.status === 'cancelled') s.cancelled++;
        else if (b.status === 'no_show') s.no_show++;
        else if (b.status === 'done' || isPast(b.date, b.end, now)) {
          s.visits++;
          s.revenue += b.paid_amount ?? b.price;
          svc.set(b.service_name, (svc.get(b.service_name) || 0) + 1);
          const x = mst.get(b.master_id) || { name: b.master_name, visits: 0, revenue: 0 };
          x.visits++;
          x.revenue += b.paid_amount ?? b.price;
          mst.set(b.master_id, x);
        } else {
          s.upcoming++;
          s.upcoming_revenue += b.price;
        }
      }
      s.services = [...svc].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, 5);
      if (ids.length > 1) s.masters = [...mst.values()].sort((a, b) => b.revenue - a.revenue);
      out[key] = s;
    }
    return { today: now.date, ...out };
  });

  r.get('/api/manage/bookings', (ctx) => {
    const ids = managedIds(ctx);
    if (!ids.length) return { today: nowLocal().date, bookings: [] };
    const now = nowLocal();
    const inList = ids.map(() => '?').join(',');
    let where;
    let order = 'b.date, b.start';
    const args = [...ids];
    const scope = ctx.query.scope || 'upcoming';
    if (scope === 'today') {
      where = 'b.date = ?';
      args.push(now.date);
    } else if (scope === 'day') {
      where = 'b.date = ?';
      args.push(isValidDate(ctx.query.date) ? ctx.query.date : now.date);
      order = 'b.start';
    } else if (scope === 'past') {
      where = 'b.date < ?';
      args.push(now.date);
      order = 'b.date DESC, b.start DESC';
    } else {
      where = 'b.date >= ?';
      args.push(now.date);
    }
    const rows = db.raw
      .prepare(`${MANAGER_BOOKING_SQL} WHERE b.master_id IN (${inList}) AND ${where} ORDER BY ${order} LIMIT 300`)
      .all(...args);
    const owners = rows.map((b) => ownerOf({ id: b.master_id, salon_id: b.master_salon_id }));
    const notes = notesFor(owners);
    const ns = noShowsFor(owners, now);
    return {
      today: now.date,
      no_show_limit: NO_SHOW_LIMIT,
      bookings: rows.map((b, i) => {
        const v = managerView(b, now, notes);
        v.no_shows = ns.get(owners[i] + '|' + v.client_key) || 0;
        v.no_show_blocked = v.no_shows >= NO_SHOW_LIMIT;
        return v;
      }),
    };
  });

  // Кто из клиентов ждёт свободного времени (мастер может позвонить, когда время освободится).
  r.get('/api/manage/waitlist', (ctx) => {
    const ids = managedIds({ ...ctx, query: { ...ctx.query, master: ctx.query.master || 'all' } });
    if (!ids.length) return { items: [] };
    const now = nowLocal();
    const rows = db.raw
      .prepare(
        `SELECT w.id, w.master_id, w.date, w.duration, m.name AS master_name, u.name AS client_name, u.phone AS client_phone
         FROM waitlist w JOIN masters m ON m.id = w.master_id JOIN users u ON u.id = w.client_id
         WHERE w.master_id IN (${ids.map(() => '?').join(',')}) AND w.date >= ? ORDER BY w.date, w.id LIMIT 100`,
      )
      .all(...ids, now.date);
    return {
      items: rows.map((w) => ({ ...w, free_time: firstFree(w.master_id, w.date, w.duration, now) })),
    };
  });

  // ---------- Сигнал о новых записях: что изменилось с прошлой проверки ----------
  // Новая запись от клиента, отмена клиентом, перенос клиентом. since — время сервера из прошлого ответа.
  r.get('/api/manage/pulse', (ctx) => {
    const ids = managedIds({ ...ctx, query: { ...ctx.query, master: ctx.query.master || 'all' } });
    const now = db.one("SELECT datetime('now') AS t").t;
    const since = String(ctx.query.since || '');
    if (!ids.length || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(since)) return { now, events: [] };
    const inList = ids.map(() => '?').join(',');
    const rows = db.raw
      .prepare(
        `SELECT b.id, b.date, b.start, b.service_name, b.client_id, b.created_at, b.cancelled_at, b.cancelled_by, b.moved_at, b.moved_from,
                m.name AS master_name, COALESCE(cu.name, b.guest_name) AS client_name
         FROM bookings b JOIN masters m ON m.id = b.master_id LEFT JOIN users cu ON cu.id = b.client_id
         WHERE b.master_id IN (${inList})
           AND ((b.client_id IS NOT NULL AND b.created_at > ?) OR (b.cancelled_by = 'client' AND b.cancelled_at > ?) OR b.moved_at > ?)
         LIMIT 200`,
      )
      .all(...ids, since, since, since);
    const events = [];
    for (const b of rows) {
      const base = { booking_id: b.id, date: b.date, start: b.start, service_name: b.service_name, master_name: b.master_name, client_name: b.client_name || '' };
      if (b.client_id && b.created_at > since) events.push({ type: 'new', at: b.created_at, ...base });
      if (b.moved_at && b.moved_at > since) events.push({ type: 'moved', at: b.moved_at, moved_from: b.moved_from || '', ...base });
      if (b.cancelled_by === 'client' && b.cancelled_at > since) events.push({ type: 'cancelled', at: b.cancelled_at, ...base });
    }
    events.sort((a, b) => b.at.localeCompare(a.at));
    return { now, events: events.slice(0, 50) };
  });

  // ---------- Заметка о клиенте (видит только мастер / салон) ----------
  r.put('/api/manage/client-note', (ctx) => {
    const { owner } = kassaScope({ ...ctx, query: { master: ctx.body.master } }, true);
    const key = String(ctx.body.key || '');
    if (!/^[pn].{1,100}$/s.test(key)) throw bad('bad_client');
    const note = str(ctx.body.note, 500);
    if (note) {
      db.run(
        `INSERT INTO client_notes(owner, client_key, note, updated_at) VALUES(?, ?, ?, datetime('now'))
         ON CONFLICT(owner, client_key) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at`,
        owner, key, note,
      );
    } else db.run('DELETE FROM client_notes WHERE owner = ? AND client_key = ?', owner, key);
    return { ok: true, note };
  });

  // ---------- Расходы в кассе ----------
  const EXPENSE_CATS = ['rent', 'materials', 'salary', 'utilities', 'other'];
  function expensesOf(ctx, from, to) {
    const sc = kassaScope(ctx, false);
    const where = sc.masterId ? 'e.master_id = ?' : sc.owner ? 'e.owner = ?' : '1 = 1';
    const args = sc.masterId ? [sc.masterId] : sc.owner ? [sc.owner] : [];
    return db.raw
      .prepare(
        `SELECT e.id, e.date, e.amount, e.category, e.note, e.master_id, m.name AS master_name
         FROM expenses e LEFT JOIN masters m ON m.id = e.master_id
         WHERE ${where} AND e.date >= ? AND e.date <= ? ORDER BY e.date DESC, e.id DESC`,
      )
      .all(...args, from, to);
  }

  r.get('/api/manage/expenses', (ctx) => {
    const now = nowLocal();
    const { from, to } = cashPeriod(ctx.query.period, now);
    const items = expensesOf(ctx, from, to);
    return { today: now.date, from, to, total: items.reduce((a, e) => a + e.amount, 0), items };
  });

  r.post('/api/manage/expenses', (ctx) => {
    const sc = kassaScope({ ...ctx, query: { master: ctx.body.master } }, true);
    const b = ctx.body;
    const date = isValidDate(b.date) ? b.date : nowLocal().date;
    if (daysBetween(nowLocal().date, date) > 31) throw bad('bad_date');
    const amount = toInt(b.amount);
    if (!(amount >= 1 && amount <= 10_000_000)) throw bad('bad_amount');
    if (!EXPENSE_CATS.includes(b.category)) throw bad('bad_category');
    const id = Number(
      db.run(
        'INSERT INTO expenses(owner, master_id, date, amount, category, note) VALUES(?, ?, ?, ?, ?, ?)',
        sc.owner, sc.masterId, date, amount, b.category, str(b.note, 200),
      ).lastInsertRowid,
    );
    return { id };
  });

  r.delete('/api/manage/expenses/:id', (ctx) => {
    const u = requireUser(ctx);
    if (u.role === 'client') throw new HttpError(403, 'forbidden');
    if (u.role !== 'admin') requireActive(u);
    const e = db.one('SELECT * FROM expenses WHERE id = ?', intParam(ctx.params.id));
    if (!e) throw new HttpError(404, 'not_found');
    let ok = u.role === 'admin';
    if (!ok && e.owner.startsWith('m')) ok = canManage(u, loadMaster(Number(e.owner.slice(1)), { withRemoved: true }));
    if (!ok && e.owner.startsWith('s')) ok = u.role === 'salon' && salonOf(u)?.id === Number(e.owner.slice(1));
    if (!ok) throw new HttpError(404, 'not_found');
    db.run('DELETE FROM expenses WHERE id = ?', e.id);
    return { ok: true };
  });

  // ================= Суперадмин =================
  const requireAdmin = (ctx) => requireRole(ctx, 'admin');

  r.get('/api/admin/stats', (ctx) => {
    requireAdmin(ctx);
    const now = nowLocal();
    const c = (sql, ...a) => db.one(sql, ...a).c;
    return {
      pending: c("SELECT COUNT(*) AS c FROM users WHERE role IN ('master','salon') AND status = 'pending'"),
      visible_masters: visibleMasters().length,
      salons: c("SELECT COUNT(*) AS c FROM users WHERE role = 'salon' AND status = 'active'"),
      clients: c("SELECT COUNT(*) AS c FROM users WHERE role = 'client'"),
      bookings_today: c("SELECT COUNT(*) AS c FROM bookings WHERE date = ? AND status <> 'cancelled'", now.date),
      bookings_upcoming: c("SELECT COUNT(*) AS c FROM bookings WHERE date >= ? AND status = 'active'", now.date),
      bookings_total: c('SELECT COUNT(*) AS c FROM bookings'),
    };
  });

  r.get('/api/admin/providers', (ctx) => {
    requireAdmin(ctx);
    const status = ctx.query.status;
    const q = str(ctx.query.q, 100).toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    const rows = ['pending', 'active', 'rejected', 'blocked'].includes(status)
      ? db.all("SELECT * FROM users WHERE role IN ('master','salon') AND status = ? ORDER BY id DESC", status)
      : db.all("SELECT * FROM users WHERE role IN ('master','salon') ORDER BY id DESC");
    const out = rows.map((u) => {
      const base = { id: u.id, name: u.name, phone: u.phone, role: u.role, status: u.status, reject_reason: u.reject_reason || '', created_at: u.created_at, admin_note: u.admin_note || '' };
      if (u.role === 'master') {
        const m = loadMaster(db.one('SELECT id FROM masters WHERE user_id = ?', u.id).id);
        const c = checklist(m);
        const missing = [!c.profile && 'profile', !c.services && 'services', !c.schedule && 'schedule', !m.active && 'hidden'].filter(Boolean);
        return { ...base, master: { ...masterSummary(m), featured: !!m.featured, city: m.city, address: m.address }, missing, _hay: [m.city, m.address] };
      }
      const s = salonOf(u);
      const masters = db.all('SELECT id FROM masters WHERE salon_id = ? AND removed = 0', s.id).map((x) => {
        const m = loadMaster(x.id);
        return { ...masterSummary(m), featured: !!m.featured };
      });
      const missing = [
        !salonComplete(s) && 'salon_profile',
        !masters.length && 'no_masters',
        masters.length > 0 && !masters.some((m) => m.visible) && 'masters_incomplete',
      ].filter(Boolean);
      return { ...base, salon: { id: s.id, name: s.name, city: s.city, address: s.address, phone: s.phone }, masters, missing, _hay: [s.name, s.city, s.address, ...masters.map((m) => m.name)] };
    });
    // Поиск: имя, телефон, название салона, город, адрес, имена мастеров салона, заметка админа.
    const found = q
      ? out.filter((x) => {
          const hay = [x.name, x.phone, x.admin_note, ...x._hay].join(' ').toLowerCase();
          return hay.includes(q) || (qDigits.length >= 3 && x.phone.includes(qDigits));
        })
      : out;
    return found.map(({ _hay, ...x }) => x);
  });

  // «Рекомендуем»: мастер с золотой меткой показывается первым на главной и в списке.
  r.post('/api/admin/masters/:id/featured', (ctx) => {
    requireAdmin(ctx);
    const m = db.one('SELECT id FROM masters WHERE id = ? AND removed = 0', intParam(ctx.params.id));
    if (!m) throw new HttpError(404, 'master_not_found');
    db.run('UPDATE masters SET featured = ? WHERE id = ?', ctx.body.on === false ? 0 : 1, m.id);
    return { ok: true, featured: ctx.body.on !== false };
  });

  /** Дата регистрации/отзыва по местному времени (в базе время хранится по UTC). */
  const LOCAL_DATE = (col) => `date(${col}, '${config.tzOffsetMin >= 0 ? '+' : ''}${config.tzOffsetMin} minutes')`;

  /** Период для графика: from..to (не больше 366 дней). По умолчанию — последние 30 дней. */
  function periodOf(ctx) {
    const today = nowLocal().date;
    let to = isValidDate(ctx.query.to) ? ctx.query.to : today;
    let from = isValidDate(ctx.query.from) ? ctx.query.from : addDays(to, -29);
    if (from > to) [from, to] = [to, from];
    if (from < addDays(to, -365)) from = addDays(to, -365);
    return { from, to, today };
  }

  // График активности: что происходило по дням за выбранный период.
  r.get('/api/admin/activity', (ctx) => {
    requireAdmin(ctx);
    const { from, to, today } = periodOf(ctx);
    const days = new Map();
    for (let d = from; d <= to; d = addDays(d, 1)) {
      days.set(d, { date: d, bookings: 0, revenue: 0, cancelled: 0, no_show: 0, new_clients: 0, new_providers: 0, reviews: 0 });
    }
    for (const b of db.all('SELECT date, status, price FROM bookings WHERE date BETWEEN ? AND ?', from, to)) {
      const d = days.get(b.date);
      if (b.status === 'cancelled') d.cancelled++;
      else if (b.status === 'no_show') d.no_show++;
      else {
        d.bookings++;
        d.revenue += b.price;
      }
    }
    const reg = db.all(
      `SELECT ${LOCAL_DATE('created_at')} AS d, role FROM users
       WHERE role <> 'admin' AND ${LOCAL_DATE('created_at')} BETWEEN ? AND ?`, from, to);
    for (const u of reg) {
      const d = days.get(u.d);
      if (!d) continue;
      if (u.role === 'client') d.new_clients++;
      else d.new_providers++;
    }
    for (const x of db.all(`SELECT ${LOCAL_DATE('created_at')} AS d FROM reviews WHERE ${LOCAL_DATE('created_at')} BETWEEN ? AND ?`, from, to)) {
      const d = days.get(x.d);
      if (d) d.reviews++;
    }
    const list = [...days.values()];
    const totals = list.reduce((t, d) => {
      for (const k of Object.keys(t)) t[k] += d[k];
      return t;
    }, { bookings: 0, revenue: 0, cancelled: 0, no_show: 0, new_clients: 0, new_providers: 0, reviews: 0 });
    const top_masters = db.all(
      `SELECT m.id, m.name, COUNT(*) AS count, SUM(b.price) AS revenue FROM bookings b JOIN masters m ON m.id = b.master_id
       WHERE b.date BETWEEN ? AND ? AND b.status NOT IN ('cancelled','no_show')
       GROUP BY m.id ORDER BY count DESC, revenue DESC LIMIT 5`, from, to);
    return { from, to, today, days: list, totals, top_masters };
  });

  // Что произошло в конкретный день: записи, новые клиенты и мастера, отзывы.
  r.get('/api/admin/day', (ctx) => {
    requireAdmin(ctx);
    const date = ctx.query.date;
    if (!isValidDate(date)) throw bad('bad_date');
    const now = nowLocal();
    return {
      date,
      bookings: db.all(`${MANAGER_BOOKING_SQL} WHERE b.date = ? ORDER BY b.start, b.id`, date).map((b) => managerView(b, now)),
      new_users: db.all(
        `SELECT id, name, phone, role, status FROM users WHERE role <> 'admin' AND ${LOCAL_DATE('created_at')} = ? ORDER BY id`, date),
      reviews: db.all(
        `SELECT r.id, r.rating, r.text, r.hidden, r.master_id, m.name AS master_name, u.name AS client_name
         FROM reviews r JOIN masters m ON m.id = r.master_id LEFT JOIN users u ON u.id = r.client_id
         WHERE ${LOCAL_DATE('r.created_at')} = ? ORDER BY r.id`, date),
    };
  });

  // Карточка человека: данные, заметка админа, вся история записей и отзывов.
  r.get('/api/admin/user/:id', (ctx) => {
    requireAdmin(ctx);
    const u = db.one('SELECT * FROM users WHERE id = ?', intParam(ctx.params.id));
    if (!u || u.role === 'admin') throw new HttpError(404, 'not_found');
    const now = nowLocal();
    let masterIds = [];
    if (u.role === 'master') masterIds = db.all('SELECT id FROM masters WHERE user_id = ?', u.id).map((x) => x.id);
    if (u.role === 'salon') masterIds = db.all('SELECT id FROM masters WHERE salon_id = ? AND removed = 0', salonOf(u).id).map((x) => x.id);
    const marks = (ids) => ids.map(() => '?').join(',');
    const bookings = u.role === 'client'
      ? db.all(`${MANAGER_BOOKING_SQL} WHERE b.client_id = ? ORDER BY b.date DESC, b.start DESC LIMIT 200`, u.id)
      : masterIds.length
        ? db.all(`${MANAGER_BOOKING_SQL} WHERE b.master_id IN (${marks(masterIds)}) ORDER BY b.date DESC, b.start DESC LIMIT 200`, ...masterIds)
        : [];
    const list = bookings.map((b) => managerView(b, now));
    const count = (st) => list.filter((b) => b.status === st).length;
    const reviews = u.role === 'client'
      ? db.all(`SELECT r.rating, r.text, r.created_at, m.name AS master_name FROM reviews r JOIN masters m ON m.id = r.master_id
                WHERE r.client_id = ? ORDER BY r.id DESC LIMIT 50`, u.id)
      : masterIds.length
        ? db.all(`SELECT r.rating, r.text, r.created_at, m.name AS master_name, cu.name AS client_name FROM reviews r
                  JOIN masters m ON m.id = r.master_id LEFT JOIN users cu ON cu.id = r.client_id
                  WHERE r.master_id IN (${marks(masterIds)}) ORDER BY r.id DESC LIMIT 50`, ...masterIds)
        : [];
    const salon = u.role === 'salon' ? salonOf(u) : null;
    return {
      user: {
        id: u.id, name: salon?.name || u.name, owner_name: u.name, phone: u.phone, role: u.role, status: u.status,
        created_at: u.created_at, admin_note: u.admin_note || '', email: u.email || '', google: !!u.google_sub,
      },
      masters: masterIds.map((id) => {
        const m = loadMaster(id, { withRemoved: true });
        return { id: m.id, name: m.name, featured: !!m.featured, visible: isVisible(m) };
      }),
      summary: {
        total: list.length,
        upcoming: list.filter((b) => b.raw_status === 'active' && b.status === 'active').length,
        done: count('done'),
        no_show: count('no_show'),
        cancelled: count('cancelled'),
        revenue: list.filter((b) => b.status === 'done').reduce((s, b) => s + b.price, 0),
        rating: reviews.length ? Math.round((reviews.reduce((s, r) => s + r.rating, 0) / reviews.length) * 10) / 10 : null,
      },
      bookings: list,
      reviews,
    };
  });

  r.post('/api/admin/user/:id/note', (ctx) => {
    requireAdmin(ctx);
    const u = db.one('SELECT id, role FROM users WHERE id = ?', intParam(ctx.params.id));
    if (!u || u.role === 'admin') throw new HttpError(404, 'not_found');
    const note = String(ctx.body.note ?? '').trim().slice(0, 1000);
    db.run('UPDATE users SET admin_note = ? WHERE id = ?', note, u.id);
    return { admin_note: note };
  });

  r.post('/api/admin/users/:id/:action', (ctx) => {
    requireAdmin(ctx);
    const target = db.one('SELECT * FROM users WHERE id = ?', intParam(ctx.params.id));
    if (!target || target.role === 'admin') throw new HttpError(404, 'not_found');
    const action = ctx.params.action;
    if (action === 'approve' || action === 'unblock') {
      db.run("UPDATE users SET status = 'active', reject_reason = NULL WHERE id = ?", target.id);
    } else if (action === 'reject') {
      if (target.role === 'client') throw bad('bad_action');
      db.run("UPDATE users SET status = 'rejected', reject_reason = ? WHERE id = ?", str(ctx.body.reason, 300), target.id);
    } else if (action === 'block') {
      db.run("UPDATE users SET status = 'blocked' WHERE id = ?", target.id);
    } else if (action === 'reset_password') {
      // Временный пароль показывается админу один раз; все старые входы пользователя закрываются.
      const password = tempPassword();
      db.tx(() => {
        db.run('UPDATE users SET pass_hash = ?, must_change_password = 1 WHERE id = ?', hashPassword(password), target.id);
        db.run('DELETE FROM sessions WHERE user_id = ?', target.id);
      });
      return { password, phone: target.phone, name: target.name };
    } else {
      throw bad('bad_action');
    }
    return { ok: true };
  });

  /** Адрес приложения для приглашений: интернет-адрес из настроек или адрес в Wi-Fi сети. */
  function inviteUrl() {
    if (config.publicUrl) return config.publicUrl.replace(/\/+$/, '');
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list || []) {
        if (a.family === 'IPv4' && !a.internal) return `http://${a.address}:${config.port}`;
      }
    }
    return '';
  }

  // Админ сам добавляет мастера или салон и отправляет приглашение с временным паролем.
  r.post('/api/admin/invite', (ctx) => {
    requireAdmin(ctx);
    const b = ctx.body;
    const role = b.role;
    if (!['master', 'salon'].includes(role)) throw bad('bad_role');
    const name = reqStr(b.name, 'name_required', 80);
    const phone = normPhone(b.phone);
    if (!phone) throw bad('bad_phone');
    const password = tempPassword();
    db.tx(() => {
      if (db.one('SELECT 1 AS x FROM users WHERE phone = ?', phone)) throw new HttpError(409, 'phone_taken');
      const id = Number(
        db.run(
          "INSERT INTO users(phone, pass_hash, role, name, status, must_change_password) VALUES(?, ?, ?, ?, 'active', 1)",
          phone, hashPassword(password), role, name,
        ).lastInsertRowid,
      );
      if (role === 'master') db.run('INSERT INTO masters(user_id, name, phone, whatsapp) VALUES(?, ?, ?, ?)', id, name, phone, phone);
      else db.run('INSERT INTO salons(owner_id, name, phone, whatsapp) VALUES(?, ?, ?, ?)', id, name, phone, phone);
    });
    return { password, phone, name, role, url: inviteUrl() };
  });

  r.get('/api/admin/clients', (ctx) => {
    requireAdmin(ctx);
    const q = str(ctx.query.q, 100).toLowerCase();
    const rows = db.all(
      `SELECT u.id, u.name, u.phone, u.status, u.created_at, u.admin_note, u.email,
              (SELECT COUNT(*) FROM bookings b WHERE b.client_id = u.id) AS bookings,
              (SELECT COUNT(*) FROM bookings b WHERE b.client_id = u.id AND b.status = 'cancelled' AND b.cancelled_by = 'client') AS cancelled
       FROM users u WHERE u.role = 'client' ORDER BY u.id DESC LIMIT 1000`,
    );
    const qDigits = q.replace(/\D/g, '');
    return q
      ? rows.filter((x) => (x.name + ' ' + x.phone + ' ' + x.admin_note + ' ' + x.email).toLowerCase().includes(q) || (qDigits.length >= 3 && x.phone.includes(qDigits)))
      : rows;
  });

  // Записи: поиск (мастер, клиент, телефон, услуга), период и статус. full=1 — все (для выгрузки в Excel).
  r.get('/api/admin/bookings', (ctx) => {
    requireAdmin(ctx);
    const now = nowLocal();
    const where = [];
    const args = [];
    if (isValidDate(ctx.query.from)) { where.push('b.date >= ?'); args.push(ctx.query.from); }
    if (isValidDate(ctx.query.to)) { where.push('b.date <= ?'); args.push(ctx.query.to); }
    const ranged = where.length > 0;
    const limit = ctx.query.full === '1' ? 20000 : q0(ctx) ? 2000 : 200;
    let list = db
      .all(`${MANAGER_BOOKING_SQL} ${ranged ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${ranged ? 'b.date DESC, b.start DESC' : 'b.id DESC'} LIMIT ${limit}`, ...args)
      .map((b) => managerView(b, now));
    const q = q0(ctx);
    if (q) {
      const qDigits = q.replace(/\D/g, '');
      list = list.filter((b) =>
        [b.master_name, b.client_name, b.client_phone, b.service_name, b.note].join(' ').toLowerCase().includes(q) ||
        (qDigits.length >= 3 && String(b.client_phone).includes(qDigits)));
    }
    const status = ctx.query.status;
    if (['active', 'done', 'cancelled', 'no_show'].includes(status)) list = list.filter((b) => b.status === status);
    return ctx.query.full === '1' ? list : list.slice(0, 200);
  });
  function q0(ctx) {
    return str(ctx.query.q, 100).toLowerCase();
  }

  r.get('/api/admin/reviews', (ctx) => {
    requireAdmin(ctx);
    return db.all(
      `SELECT r.id, r.rating, r.text, r.hidden, r.created_at, r.master_id, m.name AS master_name, u.name AS client_name, u.phone AS client_phone
       FROM reviews r JOIN masters m ON m.id = r.master_id LEFT JOIN users u ON u.id = r.client_id
       ORDER BY r.id DESC LIMIT 300`,
    );
  });

  r.post('/api/admin/reviews/:id/hidden', (ctx) => {
    requireAdmin(ctx);
    db.run('UPDATE reviews SET hidden = ? WHERE id = ?', ctx.body.hidden ? 1 : 0, intParam(ctx.params.id));
    return { ok: true };
  });
}
