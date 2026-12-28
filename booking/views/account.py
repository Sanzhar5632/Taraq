"""Время, первая настройка, регистрация, вход (по паролю и через Google), профиль."""
import threading
import time

from .. import conf, db
from .. import google as google_mod
from ..util import (
    HttpError, bad, check_password, clean_str, hash_password, js_string, new_token, norm_phone, now_local, req_str,
)
from .common import (
    add_failure, check_rate, clear_failures, create_session, get_setting, google_client_id, google_info, invite_url,
    me_of, require_role, require_user, set_setting,
)


def time_now(ctx):
    return now_local()


def health(ctx):
    """Для проверки «сайт жив» (хостинг и мониторинг)."""
    return {'ok': True, 'time': now_local()}


def app_url(ctx):
    """Адрес приложения для ссылок «Поделиться» и QR-кодов (интернет-адрес или адрес в Wi-Fi сети)."""
    return {'url': invite_url(), 'public': bool(conf.public_url())}


def support(ctx):
    """Куда писать, если забыл пароль: WhatsApp суперадмина."""
    a = db.one("SELECT phone FROM users WHERE role = 'admin' ORDER BY id LIMIT 1")
    return {'whatsapp': a['phone'] if a else ''}


def setup_get(ctx):
    return {'needed': db.one("SELECT 1 AS x FROM users WHERE role = 'admin'") is None}


def _password(v):
    return '' if v is None else js_string(v)


def setup_post(ctx):
    b = ctx.body
    name = req_str(b.get('name'), 'name_required', 80)
    phone = norm_phone(b.get('phone'))
    if not phone:
        raise bad('bad_phone')
    password = _password(b.get('password'))
    if len(password) < 6:
        raise bad('short_password')
    with db.tx():
        if db.one("SELECT 1 AS x FROM users WHERE role = 'admin'"):
            raise HttpError(403, 'setup_done')
        if db.one('SELECT 1 AS x FROM users WHERE phone = ?', phone):
            raise HttpError(409, 'phone_taken')
        uid = db.run("INSERT INTO users(phone, pass_hash, role, name) VALUES(?, ?, 'admin', ?)", phone, hash_password(password), name).lastrowid
        u = db.one('SELECT * FROM users WHERE id = ?', uid)
        return {'token': create_session(uid), 'me': me_of(u)}


def register(ctx):
    # Не больше 20 регистраций за 15 минут с одного адреса (защита от ботов в интернете).
    rkey = 'reg|' + (ctx.ip or '')
    check_rate(rkey, 20)
    add_failure(rkey)
    b = ctx.body
    role = b.get('role')
    if role not in ('client', 'master', 'salon'):
        raise bad('bad_role')
    name = req_str(b.get('name'), 'name_required', 80)
    phone = norm_phone(b.get('phone'))
    if not phone:
        raise bad('bad_phone')
    password = _password(b.get('password'))
    if len(password) < 6:
        raise bad('short_password')
    return create_account(role, name, phone, hash_password(password))


def create_account(role, name, phone, pass_hash, google_sub=None, email=''):
    """Новый аккаунт: клиент сразу активен, мастер и салон ждут проверки суперадмином."""
    with db.tx():
        if db.one('SELECT 1 AS x FROM users WHERE phone = ?', phone):
            raise HttpError(409, 'phone_taken_google' if google_sub else 'phone_taken')
        if google_sub and db.one('SELECT 1 AS x FROM users WHERE google_sub = ?', google_sub):
            raise HttpError(409, 'google_taken')
        status = 'active' if role == 'client' else 'pending'
        uid = db.run(
            'INSERT INTO users(phone, pass_hash, role, name, status, google_sub, email) VALUES(?, ?, ?, ?, ?, ?, ?)',
            phone, pass_hash, role, name, status, google_sub, email,
        ).lastrowid
        if role == 'master':
            db.run('INSERT INTO masters(user_id, name, phone, whatsapp) VALUES(?, ?, ?, ?)', uid, name, phone, phone)
        if role == 'salon':
            db.run('INSERT INTO salons(owner_id, name, phone, whatsapp) VALUES(?, ?, ?, ?)', uid, name, phone, phone)
        u = db.one('SELECT * FROM users WHERE id = ?', uid)
        return {'token': create_session(uid), 'me': me_of(u)}


# ================= Вход через Google =================
def _google_user(credential):
    client_id = google_client_id()
    if not client_id:
        raise HttpError(400, 'google_off')
    return google_mod.verify_google_token('' if credential is None else js_string(credential), client_id)


# Новый человек вошёл через Google: даём «талон» на 20 минут, чтобы дописать телефон.
_tickets = {}
_tickets_lock = threading.Lock()
TICKET_TTL = 20 * 60


def auth_config(ctx):
    return {'google_client_id': google_client_id()}


def auth_google(ctx):
    g = _google_user(ctx.body.get('credential'))
    u = db.one('SELECT * FROM users WHERE google_sub = ?', g['sub'])
    if u:
        return {'token': create_session(u['id']), 'me': me_of(u)}
    now = time.time()
    ticket = new_token()
    with _tickets_lock:
        for k in [k for k, v in _tickets.items() if v['exp'] < now]:
            del _tickets[k]
        _tickets[ticket] = {**g, 'exp': now + TICKET_TTL}
    return {'need_signup': True, 'ticket': ticket, 'name': g['name'], 'email': g['email']}


def auth_google_register(ctx):
    b = ctx.body
    key = js_string(b.get('ticket') or '')
    with _tickets_lock:
        g = _tickets.get(key)
    if not g or g['exp'] < time.time():
        raise HttpError(400, 'google_ticket_expired')
    role = b.get('role')
    if role not in ('client', 'master', 'salon'):
        raise bad('bad_role')
    name = req_str(b.get('name'), 'name_required', 80)
    phone = norm_phone(b.get('phone'))
    if not phone:
        raise bad('bad_phone')
    # Пароля нет: человек входит через Google (пароль можно добавить потом в «Профиле»).
    res = create_account(role, name, phone, '', g['sub'], g['email'])
    with _tickets_lock:
        _tickets.pop(key, None)
    return res


def me_google_link(ctx):
    """Привязать Google к уже существующему аккаунту (в «Профиле»)."""
    u = require_user(ctx)
    g = _google_user(ctx.body.get('credential'))
    other = db.one('SELECT id FROM users WHERE google_sub = ?', g['sub'])
    if other and other['id'] != u['id']:
        raise HttpError(409, 'google_taken')
    db.run('UPDATE users SET google_sub = ?, email = ? WHERE id = ?', g['sub'], g['email'], u['id'])
    return me_of(u)


def me_google_unlink(ctx):
    u = require_user(ctx)
    # Без пароля и без Google человек не сможет войти.
    if not google_info(u['id'])['has_password']:
        raise bad('set_password_first')
    db.run("UPDATE users SET google_sub = NULL, email = '' WHERE id = ?", u['id'])
    return me_of(u)


# ================= Настройки суперадмина =================
def _announcement():
    """Объявление на главной (пустая строка — не показывать)."""
    return get_setting('announce_text') if get_setting('announce_on') == '1' else ''


def _admin_settings():
    return {
        'google_client_id': google_client_id(),
        'announce_text': get_setting('announce_text'),
        'announce_on': get_setting('announce_on') == '1',
    }


def admin_settings_get(ctx):
    require_role(ctx, 'admin')
    return _admin_settings()


def admin_settings_put(ctx):
    """Меняются только переданные настройки: форма Google и форма объявления сохраняются отдельно."""
    require_role(ctx, 'admin')
    b = ctx.body
    if 'google_client_id' in b:
        cid = clean_str(b['google_client_id'], 200).strip()
        if cid and not google_mod.is_google_client_id(cid):
            raise bad('bad_google_client_id')
        set_setting('google_client_id', cid)
    if 'announce_text' in b or 'announce_on' in b:
        raw = b.get('announce_text')
        text = (get_setting('announce_text') if raw is None else js_string(raw)).strip()[:300]
        on = bool(b['announce_on']) if 'announce_on' in b else get_setting('announce_on') == '1'
        if on and not text:
            raise bad('announce_empty')
        with db.tx():
            set_setting('announce_text', text)
            set_setting('announce_on', '1' if on else '0')
    return _admin_settings()


# ================= Вход и профиль =================
def login(ctx):
    phone = norm_phone(ctx.body.get('phone'))
    key = (ctx.ip or '') + '|' + (phone or '')
    check_rate(key)
    u = db.one('SELECT * FROM users WHERE phone = ?', phone) if phone else None
    # Пробелы по краям часто попадают при вставке из буфера обмена — прощаем их.
    pw = _password(ctx.body.get('password'))
    ok = bool(u) and u['pass_hash'] != '' and (
        check_password(pw, u['pass_hash']) or (pw.strip() != pw and check_password(pw.strip(), u['pass_hash']))
    )
    if not ok:
        add_failure(key)
        raise HttpError(401, 'bad_credentials')
    clear_failures(key)
    return {'token': create_session(u['id']), 'me': me_of(u)}


def logout(ctx):
    if ctx.token:
        db.run('DELETE FROM sessions WHERE token = ?', ctx.token)
    return {'ok': True}


def me(ctx):
    return me_of(require_user(ctx))


def me_name(ctx):
    u = require_user(ctx)
    name = req_str(ctx.body.get('name'), 'name_required', 80)
    db.run('UPDATE users SET name = ? WHERE id = ?', name, u['id'])
    return me_of({**u, 'name': name})


def me_password(ctx):
    u = require_user(ctx)
    full = db.one('SELECT pass_hash, must_change_password FROM users WHERE id = ?', u['id'])
    # После сброса админом человек вошёл по временному паролю — старый пароль не спрашиваем.
    # Аккаунт через Google без пароля — старого пароля тоже нет.
    need_old = not full['must_change_password'] and full['pass_hash'] != ''
    if need_old and not check_password(_password(ctx.body.get('old')), full['pass_hash']):
        raise bad('wrong_password')
    pw = _password(ctx.body.get('new'))
    if len(pw) < 6:
        raise bad('short_password')
    if full['must_change_password'] and check_password(pw, full['pass_hash']):
        raise bad('same_password')
    db.run('UPDATE users SET pass_hash = ?, must_change_password = 0 WHERE id = ?', hash_password(pw), u['id'])
    db.run('DELETE FROM sessions WHERE user_id = ? AND token <> ?', u['id'], ctx.token)
    return {'ok': True}


def me_reapply(ctx):
    u = require_role(ctx, 'master', 'salon')
    if u['status'] != 'rejected':
        raise bad('cannot_reapply')
    db.run("UPDATE users SET status = 'pending', reject_reason = NULL WHERE id = ?", u['id'])
    return me_of({**u, 'status': 'pending', 'reject_reason': None})


announcement = _announcement
