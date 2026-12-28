"""Общие помощники для обработчиков API: кто вошёл, мастер, видимость, фото, неявки."""
import os
import secrets
import socket
import threading
import time
from functools import cmp_to_key
from pathlib import Path

from django.conf import settings

from .. import conf, db
from ..slots import day_slots
from ..util import HttpError, add_days, bad, is_past, new_token, pos_int

# ================= Кто вошёл =================


def require_user(ctx):
    if not ctx.user:
        raise HttpError(401, 'auth_required')
    return ctx.user


def require_role(ctx, *roles):
    u = require_user(ctx)
    if u['role'] not in roles:
        raise HttpError(403, 'forbidden')
    return u


def require_active(u):
    if u['status'] != 'active':
        raise HttpError(403, 'account_' + u['status'])


def int_param(v):
    n = pos_int(v)
    if n is None:
        raise HttpError(404, 'not_found')
    return n


def create_session(user_id):
    token = new_token()
    db.run('INSERT INTO sessions(token, user_id) VALUES(?, ?)', token, user_id)
    return token


def google_info(user_id):
    x = db.one("SELECT email, google_sub IS NOT NULL AS linked, pass_hash <> '' AS has_password FROM users WHERE id = ?", user_id)
    return {
        'google': bool(x and x['linked']),
        'email': x['email'] if x and x['linked'] else '',
        'has_password': bool(x and x['has_password']),
    }


def me_of(u):
    master = db.one('SELECT id FROM masters WHERE user_id = ?', u['id']) if u['role'] == 'master' else None
    salon = db.one('SELECT id FROM salons WHERE owner_id = ?', u['id']) if u['role'] == 'salon' else None
    return {
        'user': {
            'id': u['id'], 'name': u['name'], 'phone': u['phone'], 'role': u['role'], 'status': u['status'],
            'reject_reason': u.get('reject_reason') or '',
            'must_change_password': bool(u.get('must_change_password')),
            **google_info(u['id']),
        },
        'master_id': master['id'] if master else None,
        'salon_id': salon['id'] if salon else None,
    }


# ================= Мастер =================
MASTER_SQL = """
    SELECT m.*, s.name AS salon_name, s.phone AS salon_phone, s.whatsapp AS salon_whatsapp, s.city AS salon_city,
           s.address AS salon_address, s.map_url AS salon_map_url, s.owner_id AS salon_owner_id, s.photo AS salon_photo,
           u.status AS owner_status
    FROM masters m
    LEFT JOIN salons s ON s.id = m.salon_id
    LEFT JOIN users u ON u.id = COALESCE(m.user_id, s.owner_id)"""


def load_master(master_id, with_removed=False):
    return db.one(f"{MASTER_SQL} WHERE m.id = ? {'' if with_removed else 'AND m.removed = 0'}", master_id)


def eff(m):
    """Итоговые контакты/адрес: если у мастера салона не заполнено — берём данные салона."""
    return {
        'city': m['city'] or m['salon_city'] or '',
        'address': m['address'] or m['salon_address'] or '',
        'map_url': m['map_url'] or m['salon_map_url'] or '',
        'phone': m['phone'] or m['salon_phone'] or '',
        'whatsapp': m['whatsapp'] or m['phone'] or m['salon_whatsapp'] or m['salon_phone'] or '',
    }


def checklist(m):
    e = eff(m)
    return {
        'profile': bool(m['name'] and e['phone'] and e['city'] and e['address']),
        'services': db.one('SELECT 1 AS x FROM services WHERE master_id = ?', m['id']) is not None,
        'schedule': db.one('SELECT 1 AS x FROM schedule WHERE master_id = ?', m['id']) is not None,
    }


def is_visible(m):
    """Виден ли мастер клиентам."""
    if not m or m['removed'] or not m['active'] or m['owner_status'] != 'active':
        return False
    c = checklist(m)
    return c['profile'] and c['services'] and c['schedule']


def can_manage(u, m):
    """Может ли пользователь управлять этим мастером."""
    if not u or not m:
        return False
    if u['role'] == 'admin':
        return True
    if u['status'] != 'active':
        return False
    if u['role'] == 'master':
        return m['user_id'] == u['id']
    if u['role'] == 'salon':
        return m['salon_owner_id'] == u['id']
    return False


def rating_of(master_id):
    r = db.one('SELECT ROUND(AVG(rating), 1) AS avg, COUNT(*) AS cnt FROM reviews WHERE master_id = ? AND hidden = 0', master_id)
    return {'rating': r['avg'], 'reviews': r['cnt']}


def services_of(master_id):
    return db.all('SELECT id, name, price, duration FROM services WHERE master_id = ? ORDER BY sort, id', master_id)


def schedule_of(master_id):
    return db.all('SELECT weekday, start, end, break_start, break_end, location FROM schedule WHERE master_id = ? ORDER BY weekday', master_id)


def days_off_of(master_id, frm):
    return [x['date'] for x in db.all('SELECT date FROM days_off WHERE master_id = ? AND date >= ? ORDER BY date', master_id, frm)]


def gallery_of(master_id):
    return db.all('SELECT id, path AS url FROM master_photos WHERE master_id = ? ORDER BY id', master_id)


def next_free(m, duration, now):
    for i in range(14):
        d = add_days(now['date'], i)
        for s in day_slots(m['id'], d, duration, now)['slots']:
            if s['free']:
                return {'date': d, 'time': s['time']}
    return None


def first_free(master_id, date, duration, now):
    """Первое свободное время в этот день (или None)."""
    for s in day_slots(master_id, date, duration, now)['slots']:
        if s['free']:
            return s['time']
    return None


def visible_masters():
    rows = db.all(f"{MASTER_SQL} WHERE m.removed = 0 AND m.active = 1 AND u.status = 'active' ORDER BY m.id")
    return [m for m in rows if is_visible(m)]


def master_visible(master_id):
    return is_visible(load_master(master_id))


def salon_of(u):
    return db.one('SELECT * FROM salons WHERE owner_id = ?', u['id'])


def salon_complete(s):
    return bool(s['name'] and s['phone'] and s['city'] and s['address'])


def master_summary(m):
    return {'id': m['id'], 'name': m['name'], 'photo': m['photo'], 'active': bool(m['active']), 'visible': is_visible(m), 'checklist': checklist(m)}


# ================= Фото =================
def save_photo(data_url, old_path=None):
    import base64
    import re

    m = re.fullmatch(r'data:image/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)', str(data_url or '') if isinstance(data_url, str) else '')
    if not m:
        raise bad('bad_image')
    try:
        raw = m.group(2).rstrip('=')
        buf = base64.b64decode(raw + '=' * (-len(raw) % 4))
    except ValueError:
        raise bad('bad_image')
    if len(buf) > 2_500_000:
        raise bad('image_too_big')
    is_jpeg = buf[:3] == b'\xff\xd8\xff'
    is_png = buf[:4] == b'\x89PNG'
    is_webp = buf[:4] == b'RIFF' and buf[8:12] == b'WEBP'
    if not (is_jpeg or is_png or is_webp):
        raise bad('bad_image')
    ext = 'jpg' if is_jpeg else 'png' if is_png else 'webp'
    name = secrets.token_hex(12) + '.' + ext
    settings.UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    (settings.UPLOADS_DIR / name).write_bytes(buf)
    delete_upload(old_path)
    return '/uploads/' + name


def delete_upload(p):
    if p and p.startswith('/uploads/'):
        try:
            (settings.UPLOADS_DIR / Path(p).name).unlink(missing_ok=True)
        except OSError:
            pass


# ================= Защита от подбора пароля =================
_failures = {}
_fail_lock = threading.Lock()
WINDOW = 15 * 60


def check_rate(key, max_count=10):
    with _fail_lock:
        f = _failures.get(key)
        if f and time.time() - f[0] < WINDOW and f[1] >= max_count:
            raise HttpError(429, 'too_many_attempts')


def add_failure(key):
    with _fail_lock:
        # Чтобы память не росла: изредка выбрасываем старые записи.
        if len(_failures) > 5000:
            for k in [k for k, v in _failures.items() if time.time() - v[0] >= WINDOW]:
                del _failures[k]
        f = _failures.get(key)
        if not f or time.time() - f[0] >= WINDOW:
            _failures[key] = [time.time(), 1]
        else:
            f[1] += 1


def clear_failures(key):
    with _fail_lock:
        _failures.pop(key, None)


# ================= Настройки =================
def get_setting(key):
    x = db.one('SELECT value FROM settings WHERE key = ?', key)
    return x['value'] if x else ''


def set_setting(key, value):
    db.run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value)


def google_client_id():
    return get_setting('google_client_id') or os.environ.get('GOOGLE_CLIENT_ID', '')


def invite_url():
    """Адрес приложения для приглашений: интернет-адрес из настроек или адрес в Wi-Fi сети."""
    if conf.public_url():
        return conf.public_url().rstrip('/')
    ip = lan_ips()
    return f'http://{ip[0]}:{conf.PORT}' if ip else ''


def lan_ips():
    """Адреса этого компьютера в локальной сети (Wi-Fi или кабель)."""
    found = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(('10.255.255.255', 1))  # ничего не отправляется — только выбор сети
            found.append(s.getsockname()[0])
        finally:
            s.close()
    except OSError:
        pass
    try:
        for ip in socket.gethostbyname_ex(socket.gethostname())[2]:
            if ip not in found:
                found.append(ip)
    except OSError:
        pass
    return [ip for ip in found if not ip.startswith('127.') and not ip.startswith('169.254.') and ip != '0.0.0.0']


# ================= Касса: владелец и клиенты =================
def owner_of(m):
    """Чьи заметки и расходы: 's<id>' — салон (общие для всех его мастеров), 'm<id>' — частный мастер."""
    return 's' + str(m['salon_id']) if m.get('salon_id') else 'm' + str(m['id'])


def client_key_of(name, phone):
    """Ключ клиента: по телефону, а если его нет — по имени (как в списке клиентов кассы)."""
    return 'p' + phone if phone else 'n' + str(name or '').strip().lower()


def notes_for(owners):
    """Заметки нескольких владельцев: {'owner|key': текст}."""
    lst = list(dict.fromkeys(owners))
    if not lst:
        return {}
    rows = db.all(f'SELECT owner, client_key, note FROM client_notes WHERE owner IN ({db.marks(lst)})', *lst)
    return {x['owner'] + '|' + x['client_key']: x['note'] for x in rows}


# ---------- «Не пришёл» ----------
# После стольких неявок подряд онлайн-запись к этому мастеру (салону) закрыта — только по звонку.
NO_SHOW_LIMIT = 3


def owner_master_ids(owner):
    """Все мастера владельца ('s5' — салон, 'm3' — частный мастер)."""
    if owner[0] == 's':
        return [x['id'] for x in db.all('SELECT id FROM masters WHERE salon_id = ?', int(owner[1:]))]
    return [int(owner[1:])]


def no_shows_for(owners, now):
    """Сколько раз клиент не пришёл после своего последнего визита: {'owner|key': число}.
    Пришёл хоть раз (или мастер исправил отметку на «Пришёл») — счёт начинается заново."""
    lst = list(dict.fromkeys(owners))
    ids = list(dict.fromkeys(i for o in lst for i in owner_master_ids(o)))
    out = {}
    if not ids:
        return out
    rows = db.all(
        f"""SELECT b.status, b.date, b.end, b.master_id, m.salon_id,
                   COALESCE(cu.name, b.guest_name) AS name, COALESCE(NULLIF(cu.phone, ''), b.guest_phone) AS phone
            FROM bookings b JOIN masters m ON m.id = b.master_id LEFT JOIN users cu ON cu.id = b.client_id
            WHERE b.master_id IN ({db.marks(ids)}) AND b.status IN ('done', 'no_show', 'active')
            ORDER BY b.date DESC, b.start DESC""",
        *ids,
    )
    settled = set()
    for b in rows:
        if not str(b['name'] or '').strip() and not b['phone']:
            continue
        k = owner_of({'id': b['master_id'], 'salon_id': b['salon_id']}) + '|' + client_key_of(b['name'], b['phone'])
        if k in settled:
            continue
        if b['status'] == 'no_show':
            out[k] = out.get(k, 0) + 1
        elif b['status'] == 'done' or is_past(b['date'], b['end'], now):
            settled.add(k)
    return out


def no_shows_of_client(u, m):
    """Неявки клиента-пользователя у этого мастера (его салона)."""
    from ..util import now_local

    owner = owner_of(m)
    return no_shows_for([owner], now_local()).get(owner + '|' + client_key_of(u['name'], u['phone']), 0)


def no_show_info(u, m):
    """Для страницы мастера: сколько неявок и (если запись закрыта) как позвонить."""
    n = no_shows_of_client(u, m)
    if not n:
        return {}
    e = eff(m)
    out = {'no_shows': n, 'no_show_limit': NO_SHOW_LIMIT}
    if n >= NO_SHOW_LIMIT:
        out['call'] = {'phone': e['phone'], 'whatsapp': e['whatsapp']}
    return out


def check_no_shows(u, m):
    """Клиент слишком часто не приходил — записаться онлайн нельзя, только позвонить."""
    if no_shows_of_client(u, m) >= NO_SHOW_LIMIT:
        raise bad('no_show_blocked')


# ================= Мелочи =================
def sort_cmp(items, cmp):
    """Сортировка с функцией сравнения (как в браузере): устойчивая."""
    return sorted(items, key=cmp_to_key(cmp))


def cmp_str(a, b):
    return (a > b) - (a < b)


_RU = 'аәбвгғдеёжзийкқлмнңоөпрстуұүфхһцчшщъыіьэюя'


def ru_key(s):
    """Порядок по алфавиту (русский и казахский): для списка городов."""
    return [(_RU.index(ch) if ch in _RU else 1000 + ord(ch)) for ch in s.lower()]
