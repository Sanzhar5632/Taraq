"""Суперадмин: заявки мастеров и салонов, клиенты, записи, отзывы, графики, приглашения."""
import math
import re

from .. import conf, db
from ..util import (
    HttpError, add_days, bad, clean_str, hash_password, is_valid_date, js_string, norm_phone, now_local, req_str,
    temp_password,
)
from .common import (
    checklist, int_param, invite_url, is_visible, load_master, master_summary, require_role, salon_complete, salon_of,
    visible_masters,
)
from .provider import MANAGER_BOOKING_SQL, manager_view


def require_admin(ctx):
    return require_role(ctx, 'admin')


def stats(ctx):
    require_admin(ctx)
    now = now_local()

    def c(sql, *a):
        return db.one(sql, *a)['c']

    return {
        'pending': c("SELECT COUNT(*) AS c FROM users WHERE role IN ('master','salon') AND status = 'pending'"),
        'visible_masters': len(visible_masters()),
        'salons': c("SELECT COUNT(*) AS c FROM users WHERE role = 'salon' AND status = 'active'"),
        'clients': c("SELECT COUNT(*) AS c FROM users WHERE role = 'client'"),
        'bookings_today': c("SELECT COUNT(*) AS c FROM bookings WHERE date = ? AND status <> 'cancelled'", now['date']),
        'bookings_upcoming': c("SELECT COUNT(*) AS c FROM bookings WHERE date >= ? AND status = 'active'", now['date']),
        'bookings_total': c('SELECT COUNT(*) AS c FROM bookings'),
    }


def providers(ctx):
    require_admin(ctx)
    status = ctx.query.get('status')
    q = clean_str(ctx.query.get('q'), 100).lower()
    q_digits = re.sub(r'[^0-9]', '', q)
    if status in ('pending', 'active', 'rejected', 'blocked'):
        rows = db.all("SELECT * FROM users WHERE role IN ('master','salon') AND status = ? ORDER BY id DESC", status)
    else:
        rows = db.all("SELECT * FROM users WHERE role IN ('master','salon') ORDER BY id DESC")
    out = []
    for u in rows:
        base = {'id': u['id'], 'name': u['name'], 'phone': u['phone'], 'role': u['role'], 'status': u['status'],
                'reject_reason': u['reject_reason'] or '', 'created_at': u['created_at'], 'admin_note': u['admin_note'] or ''}
        if u['role'] == 'master':
            m = load_master(db.one('SELECT id FROM masters WHERE user_id = ?', u['id'])['id'])
            c = checklist(m)
            missing = [x for x, bad_ in (('profile', not c['profile']), ('services', not c['services']),
                                        ('schedule', not c['schedule']), ('hidden', not m['active'])) if bad_]
            out.append(({**base, 'master': {**master_summary(m), 'featured': bool(m['featured']), 'city': m['city'], 'address': m['address']},
                         'missing': missing}, [m['city'], m['address']]))
            continue
        s = salon_of(u)
        masters = []
        for x in db.all('SELECT id FROM masters WHERE salon_id = ? AND removed = 0', s['id']):
            m = load_master(x['id'])
            masters.append({**master_summary(m), 'featured': bool(m['featured'])})
        missing = []
        if not salon_complete(s):
            missing.append('salon_profile')
        if not masters:
            missing.append('no_masters')
        if masters and not any(m['visible'] for m in masters):
            missing.append('masters_incomplete')
        out.append(({**base, 'salon': {'id': s['id'], 'name': s['name'], 'city': s['city'], 'address': s['address'], 'phone': s['phone']},
                     'masters': masters, 'missing': missing}, [s['name'], s['city'], s['address']] + [m['name'] for m in masters]))
    # Поиск: имя, телефон, название салона, город, адрес, имена мастеров салона, заметка админа.
    if q:
        out = [(x, hay) for x, hay in out
               if q in ' '.join([x['name'], x['phone'], x['admin_note']] + [h or '' for h in hay]).lower()
               or (len(q_digits) >= 3 and q_digits in x['phone'])]
    return [x for x, _ in out]


def featured(ctx):
    """«Рекомендуем»: мастер с золотой меткой показывается первым на главной и в списке."""
    require_admin(ctx)
    m = db.one('SELECT id FROM masters WHERE id = ? AND removed = 0', int_param(ctx.params['id']))
    if not m:
        raise HttpError(404, 'master_not_found')
    on = ctx.body.get('on') is not False
    db.run('UPDATE masters SET featured = ? WHERE id = ?', 1 if on else 0, m['id'])
    return {'ok': True, 'featured': on}


def _local_date(col):
    """Дата регистрации/отзыва по местному времени (в базе время хранится по UTC)."""
    sign = '+' if conf.TZ_OFFSET_MIN >= 0 else ''
    return f"date({col}, '{sign}{conf.TZ_OFFSET_MIN} minutes')"


def _period(ctx):
    """Период для графика: from..to (не больше 366 дней). По умолчанию — последние 30 дней."""
    today = now_local()['date']
    to = ctx.query.get('to') if is_valid_date(ctx.query.get('to')) else today
    frm = ctx.query.get('from') if is_valid_date(ctx.query.get('from')) else add_days(to, -29)
    if frm > to:
        frm, to = to, frm
    if frm < add_days(to, -365):
        frm = add_days(to, -365)
    return frm, to, today


def activity(ctx):
    """График активности: что происходило по дням за выбранный период."""
    require_admin(ctx)
    frm, to, today = _period(ctx)
    days = {}
    d = frm
    while d <= to:
        days[d] = {'date': d, 'bookings': 0, 'revenue': 0, 'cancelled': 0, 'no_show': 0, 'new_clients': 0, 'new_providers': 0, 'reviews': 0}
        d = add_days(d, 1)
    for b in db.all('SELECT date, status, price FROM bookings WHERE date BETWEEN ? AND ?', frm, to):
        x = days.get(b['date'])
        if not x:
            continue
        if b['status'] == 'cancelled':
            x['cancelled'] += 1
        elif b['status'] == 'no_show':
            x['no_show'] += 1
        else:
            x['bookings'] += 1
            x['revenue'] += b['price']
    ld = _local_date('created_at')
    for u in db.all(f"SELECT {ld} AS d, role FROM users WHERE role <> 'admin' AND {ld} BETWEEN ? AND ?", frm, to):
        x = days.get(u['d'])
        if not x:
            continue
        if u['role'] == 'client':
            x['new_clients'] += 1
        else:
            x['new_providers'] += 1
    for r in db.all(f'SELECT {ld} AS d FROM reviews WHERE {ld} BETWEEN ? AND ?', frm, to):
        x = days.get(r['d'])
        if x:
            x['reviews'] += 1
    lst = list(days.values())
    totals = {k: 0 for k in ('bookings', 'revenue', 'cancelled', 'no_show', 'new_clients', 'new_providers', 'reviews')}
    for x in lst:
        for k in totals:
            totals[k] += x[k]
    top_masters = db.all(
        """SELECT m.id, m.name, COUNT(*) AS count, SUM(b.price) AS revenue FROM bookings b JOIN masters m ON m.id = b.master_id
           WHERE b.date BETWEEN ? AND ? AND b.status NOT IN ('cancelled','no_show')
           GROUP BY m.id ORDER BY count DESC, revenue DESC LIMIT 5""",
        frm, to,
    )
    return {'from': frm, 'to': to, 'today': today, 'days': lst, 'totals': totals, 'top_masters': top_masters}


def day(ctx):
    """Что произошло в конкретный день: записи, новые клиенты и мастера, отзывы."""
    require_admin(ctx)
    date = ctx.query.get('date')
    if not is_valid_date(date):
        raise bad('bad_date')
    now = now_local()
    return {
        'date': date,
        'bookings': [manager_view(b, now) for b in db.all(f'{MANAGER_BOOKING_SQL} WHERE b.date = ? ORDER BY b.start, b.id', date)],
        'new_users': db.all(
            f"SELECT id, name, phone, role, status FROM users WHERE role <> 'admin' AND {_local_date('created_at')} = ? ORDER BY id", date),
        'reviews': db.all(
            f"""SELECT r.id, r.rating, r.text, r.hidden, r.master_id, m.name AS master_name, u.name AS client_name
                FROM reviews r JOIN masters m ON m.id = r.master_id LEFT JOIN users u ON u.id = r.client_id
                WHERE {_local_date('r.created_at')} = ? ORDER BY r.id""", date),
    }


def user_card(ctx):
    """Карточка человека: данные, заметка админа, вся история записей и отзывов."""
    require_admin(ctx)
    u = db.one('SELECT * FROM users WHERE id = ?', int_param(ctx.params['id']))
    if not u or u['role'] == 'admin':
        raise HttpError(404, 'not_found')
    now = now_local()
    master_ids = []
    if u['role'] == 'master':
        master_ids = [x['id'] for x in db.all('SELECT id FROM masters WHERE user_id = ?', u['id'])]
    if u['role'] == 'salon':
        master_ids = [x['id'] for x in db.all('SELECT id FROM masters WHERE salon_id = ? AND removed = 0', salon_of(u)['id'])]
    if u['role'] == 'client':
        rows = db.all(f'{MANAGER_BOOKING_SQL} WHERE b.client_id = ? ORDER BY b.date DESC, b.start DESC LIMIT 200', u['id'])
    elif master_ids:
        rows = db.all(f'{MANAGER_BOOKING_SQL} WHERE b.master_id IN ({db.marks(master_ids)}) ORDER BY b.date DESC, b.start DESC LIMIT 200', *master_ids)
    else:
        rows = []
    lst = [manager_view(b, now) for b in rows]

    def count(st):
        return len([b for b in lst if b['status'] == st])

    if u['role'] == 'client':
        reviews = db.all(
            """SELECT r.rating, r.text, r.created_at, m.name AS master_name FROM reviews r JOIN masters m ON m.id = r.master_id
               WHERE r.client_id = ? ORDER BY r.id DESC LIMIT 50""", u['id'])
    elif master_ids:
        reviews = db.all(
            f"""SELECT r.rating, r.text, r.created_at, m.name AS master_name, cu.name AS client_name FROM reviews r
                JOIN masters m ON m.id = r.master_id LEFT JOIN users cu ON cu.id = r.client_id
                WHERE r.master_id IN ({db.marks(master_ids)}) ORDER BY r.id DESC LIMIT 50""", *master_ids)
    else:
        reviews = []
    salon = salon_of(u) if u['role'] == 'salon' else None
    masters = []
    for mid in master_ids:
        m = load_master(mid, with_removed=True)
        masters.append({'id': m['id'], 'name': m['name'], 'featured': bool(m['featured']), 'visible': is_visible(m)})
    rating = None
    if reviews:
        # Округление до десятых, как в браузере (0,05 → вверх).
        rating = math.floor(sum(r['rating'] for r in reviews) / len(reviews) * 10 + 0.5) / 10
    return {
        'user': {
            'id': u['id'], 'name': (salon and salon['name']) or u['name'], 'owner_name': u['name'], 'phone': u['phone'], 'role': u['role'],
            'status': u['status'], 'created_at': u['created_at'], 'admin_note': u['admin_note'] or '', 'email': u['email'] or '',
            'google': bool(u['google_sub']),
        },
        'masters': masters,
        'summary': {
            'total': len(lst),
            'upcoming': len([b for b in lst if b['raw_status'] == 'active' and b['status'] == 'active']),
            'done': count('done'),
            'no_show': count('no_show'),
            'cancelled': count('cancelled'),
            'revenue': sum(b['price'] for b in lst if b['status'] == 'done'),
            'rating': rating,
        },
        'bookings': lst,
        'reviews': reviews,
    }


def user_note(ctx):
    require_admin(ctx)
    u = db.one('SELECT id, role FROM users WHERE id = ?', int_param(ctx.params['id']))
    if not u or u['role'] == 'admin':
        raise HttpError(404, 'not_found')
    raw = ctx.body.get('note')
    note = ('' if raw is None else js_string(raw)).strip()[:1000]
    db.run('UPDATE users SET admin_note = ? WHERE id = ?', note, u['id'])
    return {'admin_note': note}


def user_action(ctx):
    require_admin(ctx)
    target = db.one('SELECT * FROM users WHERE id = ?', int_param(ctx.params['id']))
    if not target or target['role'] == 'admin':
        raise HttpError(404, 'not_found')
    action = ctx.params['action']
    if action in ('approve', 'unblock'):
        db.run("UPDATE users SET status = 'active', reject_reason = NULL WHERE id = ?", target['id'])
    elif action == 'reject':
        if target['role'] == 'client':
            raise bad('bad_action')
        db.run("UPDATE users SET status = 'rejected', reject_reason = ? WHERE id = ?", clean_str(ctx.body.get('reason'), 300), target['id'])
    elif action == 'block':
        db.run("UPDATE users SET status = 'blocked' WHERE id = ?", target['id'])
    elif action == 'reset_password':
        # Временный пароль показывается админу один раз; все старые входы пользователя закрываются.
        password = temp_password()
        with db.tx():
            db.run('UPDATE users SET pass_hash = ?, must_change_password = 1 WHERE id = ?', hash_password(password), target['id'])
            db.run('DELETE FROM sessions WHERE user_id = ?', target['id'])
        return {'password': password, 'phone': target['phone'], 'name': target['name']}
    else:
        raise bad('bad_action')
    return {'ok': True}


def invite(ctx):
    """Админ сам добавляет мастера или салон и отправляет приглашение с временным паролем."""
    require_admin(ctx)
    b = ctx.body
    role = b.get('role')
    if role not in ('master', 'salon'):
        raise bad('bad_role')
    name = req_str(b.get('name'), 'name_required', 80)
    phone = norm_phone(b.get('phone'))
    if not phone:
        raise bad('bad_phone')
    password = temp_password()
    with db.tx():
        if db.one('SELECT 1 AS x FROM users WHERE phone = ?', phone):
            raise HttpError(409, 'phone_taken')
        uid = db.run(
            "INSERT INTO users(phone, pass_hash, role, name, status, must_change_password) VALUES(?, ?, ?, ?, 'active', 1)",
            phone, hash_password(password), role, name,
        ).lastrowid
        if role == 'master':
            db.run('INSERT INTO masters(user_id, name, phone, whatsapp) VALUES(?, ?, ?, ?)', uid, name, phone, phone)
        else:
            db.run('INSERT INTO salons(owner_id, name, phone, whatsapp) VALUES(?, ?, ?, ?)', uid, name, phone, phone)
    return {'password': password, 'phone': phone, 'name': name, 'role': role, 'url': invite_url()}


def clients(ctx):
    require_admin(ctx)
    q = clean_str(ctx.query.get('q'), 100).lower()
    rows = db.all(
        """SELECT u.id, u.name, u.phone, u.status, u.created_at, u.admin_note, u.email,
                  (SELECT COUNT(*) FROM bookings b WHERE b.client_id = u.id) AS bookings,
                  (SELECT COUNT(*) FROM bookings b WHERE b.client_id = u.id AND b.status = 'cancelled' AND b.cancelled_by = 'client') AS cancelled
           FROM users u WHERE u.role = 'client' ORDER BY u.id DESC LIMIT 1000"""
    )
    q_digits = re.sub(r'[^0-9]', '', q)
    if not q:
        return rows
    return [x for x in rows
            if q in (f"{x['name']} {x['phone']} {x['admin_note']} {x['email']}").lower() or (len(q_digits) >= 3 and q_digits in x['phone'])]


def bookings(ctx):
    """Записи: поиск (мастер, клиент, телефон, услуга), период и статус. full=1 — все (для выгрузки в Excel)."""
    require_admin(ctx)
    now = now_local()
    where, args = [], []
    if is_valid_date(ctx.query.get('from')):
        where.append('b.date >= ?')
        args.append(ctx.query['from'])
    if is_valid_date(ctx.query.get('to')):
        where.append('b.date <= ?')
        args.append(ctx.query['to'])
    ranged = bool(where)
    q = clean_str(ctx.query.get('q'), 100).lower()
    full = ctx.query.get('full') == '1'
    limit = 20000 if full else 2000 if q else 200
    sql = (f"{MANAGER_BOOKING_SQL} {'WHERE ' + ' AND '.join(where) if ranged else ''} "
           f"ORDER BY {'b.date DESC, b.start DESC' if ranged else 'b.id DESC'} LIMIT {limit}")
    lst = [manager_view(b, now) for b in db.all(sql, *args)]
    if q:
        q_digits = re.sub(r'[^0-9]', '', q)
        lst = [b for b in lst
               if q in ' '.join(x or '' for x in [b['master_name'], b['client_name'], b['client_phone'], b['service_name'], b['note']]).lower()
               or (len(q_digits) >= 3 and q_digits in str(b['client_phone']))]
    status = ctx.query.get('status')
    if status in ('active', 'done', 'cancelled', 'no_show'):
        lst = [b for b in lst if b['status'] == status]
    return lst if full else lst[:200]


def reviews(ctx):
    require_admin(ctx)
    return db.all(
        """SELECT r.id, r.rating, r.text, r.hidden, r.created_at, r.master_id, m.name AS master_name, u.name AS client_name, u.phone AS client_phone
           FROM reviews r JOIN masters m ON m.id = r.master_id LEFT JOIN users u ON u.id = r.client_id
           ORDER BY r.id DESC LIMIT 300"""
    )


def review_hidden(ctx):
    require_admin(ctx)
    db.run('UPDATE reviews SET hidden = ? WHERE id = ?', 1 if ctx.body.get('hidden') else 0, int_param(ctx.params['id']))
    return {'ok': True}
