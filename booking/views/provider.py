"""Кабинет мастера и салона: профиль, услуги, график, выходные, записи, касса, клиенты, расходы, статистика."""
import re

from .. import conf, db
from ..slots import day_slots
from ..util import (
    HttpError, add_days, bad, clean_str, days_between, from_min, is_past, is_valid_date, is_valid_time, js_string,
    now_local, opt_phone, req_str, safe_url, to_int, to_min, weekday_of,
)
from .client import create_booking, pick_services
from .common import (
    NO_SHOW_LIMIT, can_manage, checklist, client_key_of, cmp_str, days_off_of, delete_upload, eff, first_free,
    gallery_of, int_param, is_visible, load_master, master_summary, no_shows_for, notes_for, owner_of, require_active,
    require_role, require_user, salon_complete, salon_of, save_photo, schedule_of, services_of, sort_cmp,
)


def require_provider(ctx):
    u = require_role(ctx, 'master', 'salon')
    require_active(u)
    return u


def salon_owner(ctx):
    """Владелец салона: сам салон, или админ, который открыл кабинет салона (?salon=<id>)."""
    me = require_user(ctx)
    if me['role'] == 'admin' and ctx.query.get('salon') is not None:
        target = db.one("SELECT * FROM users WHERE id = ? AND role = 'salon'", to_int(ctx.query['salon']))
        if not target:
            raise HttpError(404, 'not_found')
        return target
    u = require_provider(ctx)
    if u['role'] != 'salon':
        raise HttpError(403, 'forbidden')
    return u


def _salon_masters(s):
    return [master_summary(load_master(x['id'])) for x in db.all('SELECT id FROM masters WHERE salon_id = ? AND removed = 0 ORDER BY id', s['id'])]


def panel(ctx):
    if ctx.user and ctx.user['role'] == 'admin' and ctx.query.get('salon') is not None:
        u = salon_owner(ctx)
        s = salon_of(u)
        return {
            'status': 'active', 'kind': 'salon', 'salon': s, 'masters': _salon_masters(s), 'salon_complete': salon_complete(s),
            'owner_status': u['status'], 'by_admin': True,
        }
    u = require_role(ctx, 'master', 'salon')
    if u['status'] != 'active':
        return {'status': u['status'], 'reject_reason': u['reject_reason'] or ''}
    if u['role'] == 'master':
        m = load_master(db.one('SELECT id FROM masters WHERE user_id = ?', u['id'])['id'])
        return {'status': 'active', 'kind': 'master', 'master': master_summary(m)}
    s = salon_of(u)
    return {'status': 'active', 'kind': 'salon', 'salon': s, 'masters': _salon_masters(s), 'salon_complete': salon_complete(s)}


def panel_salon(ctx):
    u = salon_owner(ctx)
    b = ctx.body
    v = {
        'name': req_str(b.get('name'), 'name_required', 80),
        'phone': opt_phone(b.get('phone')),
        'whatsapp': opt_phone(b.get('whatsapp'), 'bad_whatsapp'),
        'city': clean_str(b.get('city'), 60),
        'address': clean_str(b.get('address'), 200),
        'map_url': safe_url(b.get('map_url')),
        'description': clean_str(b.get('description'), 1000),
    }
    db.run(
        'UPDATE salons SET name = ?, phone = ?, whatsapp = ?, city = ?, address = ?, map_url = ?, description = ? WHERE owner_id = ?',
        v['name'], v['phone'], v['whatsapp'], v['city'], v['address'], v['map_url'], v['description'], u['id'],
    )
    return salon_of(u)


def panel_salon_photo(ctx):
    u = salon_owner(ctx)
    s = salon_of(u)
    photo = save_photo(ctx.body.get('dataUrl'), s['photo'])
    db.run('UPDATE salons SET photo = ? WHERE id = ?', photo, s['id'])
    return {'photo': photo}


def panel_master_add(ctx):
    u = salon_owner(ctx)
    s = salon_of(u)
    name = req_str(ctx.body.get('name'), 'name_required', 80)
    return {'id': db.run('INSERT INTO masters(salon_id, name) VALUES(?, ?)', s['id'], name).lastrowid}


def _future_count(master_id, now):
    return db.one(
        "SELECT COUNT(*) AS c FROM bookings WHERE master_id = ? AND status = 'active' AND (date > ? OR (date = ? AND end > ?))",
        master_id, now['date'], now['date'], from_min(now['minutes']),
    )['c']


def panel_master_remove(ctx):
    u = salon_owner(ctx)
    m = load_master(int_param(ctx.params['id']))
    if not m or m['salon_owner_id'] != u['id']:
        raise HttpError(404, 'master_not_found')
    future = _future_count(m['id'], now_local())
    if future > 0:
        raise bad('has_future_bookings', {'count': future})
    db.run('UPDATE masters SET removed = 1 WHERE id = ?', m['id'])
    return {'ok': True}


# ---------- Управление конкретным мастером (сам мастер, его салон или админ) ----------
def manageable(ctx):
    u = require_user(ctx)
    if u['role'] == 'client':
        raise HttpError(403, 'forbidden')
    if u['role'] != 'admin':
        require_active(u)
    m = load_master(int_param(ctx.params['id']))
    if not m or not can_manage(u, m):
        raise HttpError(404, 'master_not_found')
    return u, m


def manage_view(m):
    now = now_local()
    return {
        'today': now['date'],
        'now': from_min(now['minutes']),
        'master': {
            'id': m['id'], 'name': m['name'], 'phone': m['phone'], 'whatsapp': m['whatsapp'], 'city': m['city'], 'address': m['address'],
            'map_url': m['map_url'], 'description': m['description'], 'gender': m['gender'], 'photo': m['photo'], 'active': bool(m['active']),
            'salon_id': m['salon_id'], 'salon_name': m['salon_name'] or '', 'owner_status': m['owner_status'],
        },
        'salon_defaults': {
            'phone': m['salon_phone'], 'whatsapp': m['salon_whatsapp'], 'city': m['salon_city'], 'address': m['salon_address'], 'map_url': m['salon_map_url'],
        } if m['salon_id'] else None,
        'services': services_of(m['id']),
        'schedule': schedule_of(m['id']),
        'days_off': days_off_of(m['id'], now['date']),
        'gallery': gallery_of(m['id']),
        'gallery_max': conf.GALLERY_MAX,
        'checklist': checklist(m),
        'visible': is_visible(m),
    }


def manage_get(ctx):
    return manage_view(manageable(ctx)[1])


def manage_put(ctx):
    _, m = manageable(ctx)
    b = ctx.body
    gender = b.get('gender') if b.get('gender') in ('men', 'women', 'all') else 'all'
    v = {
        'name': req_str(b.get('name'), 'name_required', 80),
        'phone': opt_phone(b.get('phone')),
        'whatsapp': opt_phone(b.get('whatsapp'), 'bad_whatsapp'),
        'city': clean_str(b.get('city'), 60),
        'address': clean_str(b.get('address'), 200),
        'map_url': safe_url(b.get('map_url')),
        'description': clean_str(b.get('description'), 1000),
    }
    db.run(
        'UPDATE masters SET name = ?, phone = ?, whatsapp = ?, city = ?, address = ?, map_url = ?, description = ?, gender = ? WHERE id = ?',
        v['name'], v['phone'], v['whatsapp'], v['city'], v['address'], v['map_url'], v['description'], gender, m['id'],
    )
    return manage_view(load_master(m['id']))


def manage_active(ctx):
    _, m = manageable(ctx)
    db.run('UPDATE masters SET active = ? WHERE id = ?', 1 if ctx.body.get('active') else 0, m['id'])
    return {'ok': True}


def manage_photo(ctx):
    _, m = manageable(ctx)
    photo = save_photo(ctx.body.get('dataUrl'), m['photo'])
    db.run('UPDATE masters SET photo = ? WHERE id = ?', photo, m['id'])
    return {'photo': photo}


# ---------- Фото работ ----------
def gallery_add(ctx):
    _, m = manageable(ctx)

    def count():
        return db.one('SELECT COUNT(*) AS c FROM master_photos WHERE master_id = ?', m['id'])['c']

    if count() >= conf.GALLERY_MAX:
        raise bad('gallery_full', {'max': conf.GALLERY_MAX})
    p = save_photo(ctx.body.get('dataUrl'))
    try:
        with db.tx():
            if count() >= conf.GALLERY_MAX:
                raise bad('gallery_full', {'max': conf.GALLERY_MAX})
            db.run('INSERT INTO master_photos(master_id, path) VALUES(?, ?)', m['id'], p)
    except Exception:
        delete_upload(p)
        raise
    return {'gallery': gallery_of(m['id'])}


def gallery_remove(ctx):
    _, m = manageable(ctx)
    ph = db.one('SELECT * FROM master_photos WHERE id = ? AND master_id = ?', int_param(ctx.params['photo_id']), m['id'])
    if not ph:
        raise HttpError(404, 'not_found')
    db.run('DELETE FROM master_photos WHERE id = ?', ph['id'])
    delete_upload(ph['path'])
    return {'gallery': gallery_of(m['id'])}


def services_put(ctx):
    _, m = manageable(ctx)
    lst = ctx.body.get('services')
    if not isinstance(lst, list) or len(lst) > 50:
        raise bad('bad_services')
    clean = []
    for s in lst:
        name = req_str(s.get('name') if isinstance(s, dict) else None, 'service_name_required', 80)
        price = to_int(s.get('price'))
        duration = to_int(s.get('duration'))
        if not (isinstance(price, int) and 0 <= price <= 10_000_000):
            raise bad('bad_price', {'service': name})
        if not (isinstance(duration, int) and 5 <= duration <= 600):
            raise bad('bad_duration', {'service': name})
        clean.append({'id': to_int(s.get('id')), 'name': name, 'price': price, 'duration': duration})
    with db.tx():
        existing = {s['id'] for s in services_of(m['id'])}
        keep = {s['id'] for s in clean if s['id'] in existing}
        for sid in existing:
            if sid not in keep:
                db.run('DELETE FROM services WHERE id = ?', sid)
        for i, s in enumerate(clean):
            if s['id'] in keep:
                db.run('UPDATE services SET name = ?, price = ?, duration = ?, sort = ? WHERE id = ?', s['name'], s['price'], s['duration'], i, s['id'])
            else:
                db.run('INSERT INTO services(master_id, name, price, duration, sort) VALUES(?, ?, ?, ?, ?)', m['id'], s['name'], s['price'], s['duration'], i)
    return manage_view(load_master(m['id']))


DAY_MIN = 24 * 60


def schedule_put(ctx):
    _, m = manageable(ctx)
    days = ctx.body.get('days')
    if not isinstance(days, list) or len(days) > 7:
        raise bad('bad_schedule')
    seen = set()
    clean = []
    for d in days:
        wd = to_int(d.get('weekday')) if isinstance(d, dict) else to_int(None)
        if not isinstance(d, dict):
            raise bad('bad_schedule')
        if not (isinstance(wd, int) and 0 <= wd <= 6) or wd in seen:
            raise bad('bad_schedule')
        seen.add(wd)
        # Конец не позже начала = работаю после полуночи: 00:00 → 24:00, 02:00 → 26:00 (до 08:00 утра).
        if not is_valid_time(d.get('start')):
            raise bad('bad_hours', {'weekday': wd})
        s_min = to_min(d['start'])

        def night(x):
            if x == '24:00':
                return DAY_MIN
            if not is_valid_time(x):
                return None
            v = to_min(x)
            return v if v > s_min else v + DAY_MIN if v <= 8 * 60 else None

        e_min = night(d.get('end'))
        if e_min is None:
            raise bad('bad_hours', {'weekday': wd})
        bs = be = None
        if d.get('break_start') or d.get('break_end'):
            # перерыв может быть и ночью: 23:30–00:30
            bs_min = s_min if d.get('break_start') == d['start'] else night(d.get('break_start'))
            be_min = night(d.get('break_end'))
            if bs_min is None or be_min is None or bs_min >= be_min or be_min > e_min:
                raise bad('bad_break', {'weekday': wd})
            bs = from_min(bs_min)
            be = from_min(be_min)
        clean.append((wd, d['start'], from_min(e_min), bs, be, clean_str(d.get('location'), 200)))
    with db.tx():
        db.run('DELETE FROM schedule WHERE master_id = ?', m['id'])
        for wd, start, end, bs, be, loc in clean:
            db.run(
                'INSERT INTO schedule(master_id, weekday, start, end, break_start, break_end, location) VALUES(?, ?, ?, ?, ?, ?, ?)',
                m['id'], wd, start, end, bs, be, loc,
            )
    return manage_view(load_master(m['id']))


def days_off_add(ctx):
    """Выходной: один день {date} или отпуск {from, to} (до 60 дней). Отвечает, сколько записей клиентов попало на эти дни."""
    _, m = manageable(ctx)
    today = now_local()['date']
    frm = ctx.body.get('from') if ctx.body.get('from') is not None else ctx.body.get('date')
    to = ctx.body.get('to') if ctx.body.get('to') is not None else frm
    if not is_valid_date(frm) or not is_valid_date(to) or frm < today or to < frm:
        raise bad('bad_date')
    n = days_between(frm, to)
    if n > 60:
        raise bad('too_long_off', {'max': 60})
    with db.tx():
        for i in range(n + 1):
            db.run('INSERT OR IGNORE INTO days_off(master_id, date) VALUES(?, ?)', m['id'], add_days(frm, i))
    affected = db.one(
        "SELECT COUNT(*) AS c FROM bookings WHERE master_id = ? AND status = 'active' AND date BETWEEN ? AND ?", m['id'], frm, to,
    )['c']
    return {'days_off': days_off_of(m['id'], today), 'affected': affected}


def days_off_remove(ctx):
    """Убрать выходной: один день или сразу весь отпуск (?to=YYYY-MM-DD)."""
    _, m = manageable(ctx)
    frm = ctx.params['date']
    q_to = ctx.query.get('to')
    to = q_to if is_valid_date(q_to) and q_to >= frm else frm
    db.run('DELETE FROM days_off WHERE master_id = ? AND date BETWEEN ? AND ?', m['id'], frm, to)
    return {'days_off': days_off_of(m['id'], now_local()['date'])}


def manual_booking(ctx):
    """Запись клиента вручную (например, клиент позвонил мастеру по телефону).
    Касса: можно несколько услуг сразу и любое время (даже вне графика), но только если оно ни с кем не пересекается."""
    _, m = manageable(ctx)
    b = ctx.body
    svc = pick_services(m, b['serviceIds'] if isinstance(b.get('serviceIds'), list) else [b.get('serviceId')])
    extra = {
        'guest_name': req_str(b.get('clientName'), 'client_name_required', 80),
        'guest_phone': opt_phone(b.get('clientPhone')),
        'note': clean_str(b.get('note'), 300),
    }
    if b.get('anyTime'):
        bid = create_free_time_booking(m, svc, b.get('date'), b.get('time'), extra)
    else:
        bid = create_booking(m, svc, b.get('date'), b.get('time'), extra)
    return {'id': bid}


def create_free_time_booking(m, svc, date, t, extra):
    """Запись в любое время (касса): вне графика можно, а поверх другого клиента — нельзя. Сегодня можно и задним числом."""
    if not is_valid_date(date) or not is_valid_time(t):
        raise bad('bad_date')
    with db.tx():
        now = now_local()
        diff = days_between(now['date'], date)
        if diff < 0 or diff > conf.BOOKING_DAYS_AHEAD:
            raise bad('bad_date')
        end_min = to_min(t) + svc['duration']
        if end_min > 24 * 60:
            raise bad('past_midnight')
        end = from_min(end_min)
        clash = db.one(
            """SELECT start, end FROM bookings WHERE master_id = ? AND date = ? AND status <> 'cancelled' AND start < ? AND end > ?
               ORDER BY start LIMIT 1""",
            m['id'], date, end, t,
        )
        if clash:
            raise HttpError(409, 'busy_at', {'from': clash['start'], 'to': clash['end']})
        sch = db.one('SELECT location FROM schedule WHERE master_id = ? AND weekday = ?', m['id'], weekday_of(date))
        return db.run(
            """INSERT INTO bookings(master_id, client_id, guest_name, guest_phone, service_id, service_name, price, duration, date, start, end, location, note)
               VALUES(?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            m['id'], extra['guest_name'], extra['guest_phone'], svc['id'], svc['name'], svc['price'], svc['duration'],
            date, t, end, (sch['location'] if sch else '') or eff(m)['address'], extra['note'],
        ).lastrowid


def manage_slots(ctx):
    """Свободное время для кассы: длительность = сумма выбранных услуг. Работает и пока мастер скрыт от клиентов."""
    _, m = manageable(ctx)
    date = ctx.query.get('date')
    if not is_valid_date(date):
        raise bad('bad_date')
    duration = to_int(ctx.query.get('duration'))
    if not (isinstance(duration, int) and 5 <= duration <= 12 * 60):
        raise bad('service_required')
    return day_slots(m['id'], date, duration, now_local())


# ---------- Касса: оплата ----------
PAY_METHODS = ('cash', 'card', 'kaspi')


def managed_booking(ctx):
    u = require_user(ctx)
    if u['role'] == 'client':
        raise HttpError(403, 'forbidden')
    if u['role'] != 'admin':
        require_active(u)
    b = db.one('SELECT * FROM bookings WHERE id = ?', int_param(ctx.params['id']))
    if not b:
        raise HttpError(404, 'not_found')
    if not can_manage(u, load_master(b['master_id'], with_removed=True)):
        raise HttpError(403, 'forbidden')
    return b


def booking_pay(ctx):
    b = managed_booking(ctx)
    if b['status'] == 'cancelled':
        raise bad('cannot_pay_cancelled')
    if b['date'] > now_local()['date']:
        raise bad('cannot_pay_future')
    amount = to_int(ctx.body.get('amount'))
    if not (isinstance(amount, int) and 0 <= amount <= 10_000_000):
        raise bad('bad_amount')
    method = ctx.body.get('method')
    if method not in PAY_METHODS:
        raise bad('bad_pay_method')
    # Оплатил — значит пришёл: «не пришёл» и прошедшая активная запись становятся «пришёл».
    status = 'done' if b['status'] == 'no_show' or (b['status'] == 'active' and is_past(b['date'], b['start'])) else b['status']
    db.run("UPDATE bookings SET paid_amount = ?, pay_method = ?, paid_at = datetime('now'), status = ? WHERE id = ?", amount, method, status, b['id'])
    return {'ok': True}


def booking_unpay(ctx):
    b = managed_booking(ctx)
    db.run('UPDATE bookings SET paid_amount = NULL, pay_method = NULL, paid_at = NULL WHERE id = ?', b['id'])
    return {'ok': True}


def cash_period(period, now):
    if period == 'week':
        s = add_days(now['date'], -weekday_of(now['date']))
        return s, add_days(s, 6)
    if period in ('month', 'prev_month'):
        s = now['date'][:8] + '01'
        if period == 'prev_month':
            s = add_days(s, -1)[:8] + '01'
        return s, add_days(add_days(s, 32)[:8] + '01', -1)
    d = period if is_valid_date(period) else now['date']
    return d, d


def cash(ctx):
    """Касса: отчёт по деньгам за период."""
    ids = managed_ids(ctx)
    now = now_local()
    frm, to = cash_period(ctx.query.get('period'), now)
    rows = db.all(
        f"""SELECT b.master_id, m.name AS master_name, b.price, b.paid_amount, b.pay_method, b.date, b.start, b.end, b.status
            FROM bookings b JOIN masters m ON m.id = b.master_id
            WHERE b.master_id IN ({db.marks(ids) or 'NULL'}) AND b.date >= ? AND b.date <= ? AND b.status <> 'cancelled'""",
        *ids, frm, to,
    )
    out = {'from': frm, 'to': to, 'total': 0, 'paid_count': 0, 'methods': {'cash': 0, 'card': 0, 'kaspi': 0},
           'unpaid_count': 0, 'unpaid_sum': 0, 'expected': 0, 'masters': []}
    mst = {}
    for b in rows:
        if b['paid_amount'] is not None:
            out['total'] += b['paid_amount']
            out['paid_count'] += 1
            if b['pay_method'] in out['methods']:
                out['methods'][b['pay_method']] += b['paid_amount']
            x = mst.setdefault(b['master_id'], {'name': b['master_name'], 'total': 0, 'count': 0})
            x['total'] += b['paid_amount']
            x['count'] += 1
        elif b['status'] == 'no_show':
            continue
        elif b['status'] == 'done' or is_past(b['date'], b['end'], now):
            out['unpaid_count'] += 1
            out['unpaid_sum'] += b['price']
        else:
            out['expected'] += b['price']
    if len(ids) > 1:
        out['masters'] = sorted(mst.values(), key=lambda x: -x['total'])
    exp = expenses_of(ctx, frm, to)
    out['expenses_total'] = sum(e['amount'] for e in exp)
    out['expenses'] = {}
    for e in exp:
        out['expenses'][e['category']] = out['expenses'].get(e['category'], 0) + e['amount']
    out['profit'] = out['total'] - out['expenses_total']
    return {'today': now['date'], **out}


def clients(ctx):
    """Касса: свои клиенты (все, кто записывался — онлайн или через кассу)."""
    ids = managed_ids(ctx)
    if not ids:
        return {'clients': []}
    now = now_local()
    rows = db.all(
        f"""SELECT b.id, b.date, b.start, b.end, b.status, b.price, b.paid_amount, b.service_name, b.master_id, m.salon_id,
                   COALESCE(cu.name, b.guest_name) AS name, COALESCE(cu.phone, b.guest_phone) AS phone
            FROM bookings b JOIN masters m ON m.id = b.master_id LEFT JOIN users cu ON cu.id = b.client_id
            WHERE b.master_id IN ({db.marks(ids)}) ORDER BY b.date DESC, b.start DESC""",
        *ids,
    )
    found = {}
    for b in rows:
        name = str(b['name'] or '').strip()
        phone = str(b['phone'] or '')
        if not name and not phone:
            continue
        key = 'p' + phone if phone else 'n' + name.lower()
        c = found.get(key)
        if not c:
            # Первая (самая свежая) запись даёт актуальное имя.
            c = {'key': key, 'owner': owner_of({'id': b['master_id'], 'salon_id': b['salon_id']}), 'name': name, 'phone': phone,
                 'visits': 0, 'no_show': 0, 'spent': 0, 'last': None, 'next': None, 'history': [], 'note': ''}
            found[key] = c
        ended = is_past(b['date'], b['end'], now)
        visited = b['status'] == 'done' or (b['status'] == 'active' and ended)
        if visited:
            c['visits'] += 1
            c['spent'] += b['paid_amount'] if b['paid_amount'] is not None else b['price']
            if not c['last']:
                c['last'] = b['date']
        elif b['status'] == 'no_show':
            c['no_show'] += 1
        elif b['status'] == 'active':
            c['next'] = {'date': b['date'], 'start': b['start']}
        if len(c['history']) < 20:
            c['history'].append({
                'id': b['id'], 'date': b['date'], 'start': b['start'], 'service_name': b['service_name'], 'price': b['price'],
                'paid_amount': b['paid_amount'], 'status': 'done' if b['status'] == 'active' and ended else b['status'],
            })
    lst = list(found.values())
    notes = notes_for([c['owner'] for c in lst])
    for c in lst:
        c['note'] = notes.get(c['owner'] + '|' + c['key'], '')
        del c['owner']
    q = js_string(ctx.query.get('q') or '').strip().lower()
    if q:
        digits = re.sub(r'[^0-9]', '', q)
        lst = [c for c in lst if q in c['name'].lower() or q in c['note'].lower() or (len(digits) >= 3 and digits in c['phone'])]

    def when(c):
        return c['last'] or (c['next']['date'] if c['next'] else '') or ''

    lst = sort_cmp(lst, lambda a, b: cmp_str(when(b), when(a)) or (b['visits'] - a['visits']))
    return {'today': now['date'], 'total': len(lst), 'clients': lst[:500]}


MANAGER_BOOKING_SQL = """
    SELECT b.*, m.name AS master_name, m.salon_id AS master_salon_id, cu.name AS client_user_name, cu.phone AS client_user_phone,
           rv.rating AS review_rating, rv.text AS review_text,
           EXISTS(SELECT 1 FROM days_off dof WHERE dof.master_id = b.master_id AND dof.date = b.date) AS master_off
    FROM bookings b
    JOIN masters m ON m.id = b.master_id
    LEFT JOIN users cu ON cu.id = b.client_id
    LEFT JOIN reviews rv ON rv.booking_id = b.id"""


def manager_view(b, now, notes=None):
    ended = is_past(b['date'], b['end'], now)
    started = is_past(b['date'], b['start'], now)
    c_name = b['client_user_name'] or b['guest_name']
    c_phone = b['client_user_phone'] or b['guest_phone']
    key = client_key_of(c_name, c_phone)
    return {
        'id': b['id'], 'master_id': b['master_id'], 'master_name': b['master_name'],
        'client_name': c_name or '', 'client_phone': c_phone or '',
        'manual': not b['client_id'],
        'client_id': b['client_id'] or None,
        'service_name': b['service_name'], 'price': b['price'], 'date': b['date'], 'start': b['start'], 'end': b['end'],
        'location': b['location'], 'note': b['note'],
        'status': 'done' if b['status'] == 'active' and ended else b['status'],
        'raw_status': b['status'],
        'cancelled_by': b['cancelled_by'], 'cancel_reason': b['cancel_reason'] or '',
        'can_cancel': b['status'] == 'active' and not ended and b['paid_amount'] is None,
        'paid_amount': b['paid_amount'], 'pay_method': b['pay_method'] or None,
        'client_key': key,
        'client_note': (notes or {}).get(owner_of({'id': b['master_id'], 'salon_id': b['master_salon_id']}) + '|' + key, ''),
        'can_pay': b['status'] != 'cancelled' and b['date'] <= now['date'],
        'can_remind': b['status'] == 'active' and not started and bool(c_phone),
        'reminded': bool(b['reminded_at']),
        'moved_from': b['moved_from'] or '',
        'can_mark': b['status'] != 'cancelled' and started,
        'master_off': b['status'] == 'active' and not ended and bool(b['master_off']),
        'review': {'rating': b['review_rating'], 'text': b['review_text']} if b['review_rating'] else None,
    }


def kassa_scope(ctx, write):
    """Касса: ?master=<id> — один мастер, ?master=all — все свои.
    Возвращает (owner, master_id). write=True — нужен один владелец (у админа «все» не подходит)."""
    u = require_user(ctx)
    if u['role'] == 'client':
        raise HttpError(403, 'forbidden')
    if u['role'] != 'admin':
        require_active(u)
    if ctx.query.get('master') == 'all':
        if u['role'] == 'salon':
            return 's' + str(salon_of(u)['id']), None
        if u['role'] == 'master':
            mid = db.one('SELECT id FROM masters WHERE user_id = ?', u['id'])['id']
            return 'm' + str(mid), mid
        if write:
            raise bad('pick_master')
        return None, None
    m = load_master(to_int(ctx.query.get('master')), with_removed=True)
    if not m or not can_manage(u, m):
        raise HttpError(404, 'master_not_found')
    return owner_of(m), m['id']


def managed_ids(ctx):
    """Какие мастера доступны: ?master=<id> или ?master=all (все свои)."""
    u = require_user(ctx)
    if u['role'] == 'client':
        raise HttpError(403, 'forbidden')
    if u['role'] != 'admin':
        require_active(u)
    if ctx.query.get('master') == 'all':
        if u['role'] == 'salon':
            return [x['id'] for x in db.all('SELECT id FROM masters WHERE salon_id = ?', salon_of(u)['id'])]
        if u['role'] == 'master':
            return [db.one('SELECT id FROM masters WHERE user_id = ?', u['id'])['id']]
        return [x['id'] for x in db.all('SELECT id FROM masters')]
    m = load_master(to_int(ctx.query.get('master')), with_removed=True)
    if not m or not can_manage(u, m):
        raise HttpError(404, 'master_not_found')
    return [m['id']]


def booking_reminded(ctx):
    """Мастер отправил клиенту напоминание в WhatsApp — отмечаем, чтобы не напомнить дважды."""
    u = require_user(ctx)
    b = db.one('SELECT * FROM bookings WHERE id = ?', int_param(ctx.params['id']))
    if not b:
        raise HttpError(404, 'not_found')
    if not can_manage(u, load_master(b['master_id'], with_removed=True)):
        raise HttpError(403, 'forbidden')
    db.run("UPDATE bookings SET reminded_at = datetime('now') WHERE id = ?", b['id'])
    return {'ok': True}


def stats(ctx):
    """Статистика: неделя, месяц, прошлый месяц."""
    ids = managed_ids(ctx)
    now = now_local()
    month_start = now['date'][:8] + '01'
    month_end = add_days(add_days(month_start, 32)[:8] + '01', -1)
    prev_start = add_days(month_start, -1)[:8] + '01'
    week_start = add_days(now['date'], -weekday_of(now['date']))
    periods = {
        'week': (week_start, add_days(week_start, 6)),
        'month': (month_start, month_end),
        'prev_month': (prev_start, add_days(month_start, -1)),
    }
    rows = db.all(
        f"""SELECT b.master_id, m.name AS master_name, b.service_name, b.price, b.paid_amount, b.date, b.start, b.end, b.status
            FROM bookings b JOIN masters m ON m.id = b.master_id
            WHERE b.master_id IN ({db.marks(ids) or 'NULL'}) AND b.date >= ? AND b.date <= ?""",
        *ids, prev_start, month_end if month_end > periods['week'][1] else periods['week'][1],
    )
    out = {}
    for key, (frm, to) in periods.items():
        s = {'from': frm, 'to': to, 'visits': 0, 'revenue': 0, 'upcoming': 0, 'upcoming_revenue': 0, 'no_show': 0, 'cancelled': 0,
             'services': [], 'masters': []}
        svc = {}
        mst = {}
        for b in rows:
            if b['date'] < frm or b['date'] > to:
                continue
            if b['status'] == 'cancelled':
                s['cancelled'] += 1
            elif b['status'] == 'no_show':
                s['no_show'] += 1
            elif b['status'] == 'done' or is_past(b['date'], b['end'], now):
                money = b['paid_amount'] if b['paid_amount'] is not None else b['price']
                s['visits'] += 1
                s['revenue'] += money
                svc[b['service_name']] = svc.get(b['service_name'], 0) + 1
                x = mst.setdefault(b['master_id'], {'name': b['master_name'], 'visits': 0, 'revenue': 0})
                x['visits'] += 1
                x['revenue'] += money
            else:
                s['upcoming'] += 1
                s['upcoming_revenue'] += b['price']
        s['services'] = sorted(({'name': n, 'count': c} for n, c in svc.items()), key=lambda x: -x['count'])[:5]
        if len(ids) > 1:
            s['masters'] = sorted(mst.values(), key=lambda x: -x['revenue'])
        out[key] = s
    return {'today': now['date'], **out}


def manage_bookings(ctx):
    ids = managed_ids(ctx)
    if not ids:
        return {'today': now_local()['date'], 'bookings': []}
    now = now_local()
    args = list(ids)
    order = 'b.date, b.start'
    scope = ctx.query.get('scope') or 'upcoming'
    if scope == 'today':
        where = 'b.date = ?'
        args.append(now['date'])
    elif scope == 'day':
        where = 'b.date = ?'
        d = ctx.query.get('date')
        args.append(d if is_valid_date(d) else now['date'])
        order = 'b.start'
    elif scope == 'past':
        where = 'b.date < ?'
        args.append(now['date'])
        order = 'b.date DESC, b.start DESC'
    else:
        where = 'b.date >= ?'
        args.append(now['date'])
    rows = db.all(f'{MANAGER_BOOKING_SQL} WHERE b.master_id IN ({db.marks(ids)}) AND {where} ORDER BY {order} LIMIT 300', *args)
    owners = [owner_of({'id': b['master_id'], 'salon_id': b['master_salon_id']}) for b in rows]
    notes = notes_for(owners)
    ns = no_shows_for(owners, now)
    out = []
    for i, b in enumerate(rows):
        v = manager_view(b, now, notes)
        v['no_shows'] = ns.get(owners[i] + '|' + v['client_key'], 0)
        v['no_show_blocked'] = v['no_shows'] >= NO_SHOW_LIMIT
        out.append(v)
    return {'today': now['date'], 'no_show_limit': NO_SHOW_LIMIT, 'bookings': out}


def manage_waitlist(ctx):
    """Кто из клиентов ждёт свободного времени (мастер может позвонить, когда время освободится)."""
    ids = managed_ids(ctx.with_query(master=ctx.query.get('master') or 'all'))
    if not ids:
        return {'items': []}
    now = now_local()
    rows = db.all(
        f"""SELECT w.id, w.master_id, w.date, w.duration, m.name AS master_name, u.name AS client_name, u.phone AS client_phone
            FROM waitlist w JOIN masters m ON m.id = w.master_id JOIN users u ON u.id = w.client_id
            WHERE w.master_id IN ({db.marks(ids)}) AND w.date >= ? ORDER BY w.date, w.id LIMIT 100""",
        *ids, now['date'],
    )
    return {'items': [{**w, 'free_time': first_free(w['master_id'], w['date'], w['duration'], now)} for w in rows]}


def pulse(ctx):
    """Сигнал о новых записях: что изменилось с прошлой проверки.
    Новая запись от клиента, отмена клиентом, перенос клиентом. since — время сервера из прошлого ответа."""
    ids = managed_ids(ctx.with_query(master=ctx.query.get('master') or 'all'))
    now = db.one("SELECT datetime('now') AS t")['t']
    since = js_string(ctx.query.get('since') or '')
    if not ids or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}', since):
        return {'now': now, 'events': []}
    rows = db.all(
        f"""SELECT b.id, b.date, b.start, b.service_name, b.client_id, b.created_at, b.cancelled_at, b.cancelled_by, b.moved_at, b.moved_from,
                   m.name AS master_name, COALESCE(cu.name, b.guest_name) AS client_name
            FROM bookings b JOIN masters m ON m.id = b.master_id LEFT JOIN users cu ON cu.id = b.client_id
            WHERE b.master_id IN ({db.marks(ids)})
              AND ((b.client_id IS NOT NULL AND b.created_at > ?) OR (b.cancelled_by = 'client' AND b.cancelled_at > ?) OR b.moved_at > ?)
            LIMIT 200""",
        *ids, since, since, since,
    )
    events = []
    for b in rows:
        base = {'booking_id': b['id'], 'date': b['date'], 'start': b['start'], 'service_name': b['service_name'],
                'master_name': b['master_name'], 'client_name': b['client_name'] or ''}
        if b['client_id'] and b['created_at'] > since:
            events.append({'type': 'new', 'at': b['created_at'], **base})
        if b['moved_at'] and b['moved_at'] > since:
            events.append({'type': 'moved', 'at': b['moved_at'], 'moved_from': b['moved_from'] or '', **base})
        if b['cancelled_by'] == 'client' and b['cancelled_at'] and b['cancelled_at'] > since:
            events.append({'type': 'cancelled', 'at': b['cancelled_at'], **base})
    events = sorted(events, key=lambda e: e['at'], reverse=True)
    return {'now': now, 'events': events[:50]}


def client_note(ctx):
    """Заметка о клиенте (видит только мастер / салон)."""
    owner, _ = kassa_scope(ctx.with_query(master=ctx.body.get('master')), True)
    key = js_string(ctx.body.get('key') or '')
    if not re.fullmatch(r'[pn].{1,100}', key, re.DOTALL):
        raise bad('bad_client')
    note = clean_str(ctx.body.get('note'), 500)
    if note:
        db.run(
            """INSERT INTO client_notes(owner, client_key, note, updated_at) VALUES(?, ?, ?, datetime('now'))
               ON CONFLICT(owner, client_key) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at""",
            owner, key, note,
        )
    else:
        db.run('DELETE FROM client_notes WHERE owner = ? AND client_key = ?', owner, key)
    return {'ok': True, 'note': note}


# ---------- Расходы в кассе ----------
EXPENSE_CATS = ('rent', 'materials', 'salary', 'utilities', 'other')


def expenses_of(ctx, frm, to):
    owner, master_id = kassa_scope(ctx, False)
    if master_id:
        where, args = 'e.master_id = ?', [master_id]
    elif owner:
        where, args = 'e.owner = ?', [owner]
    else:
        where, args = '1 = 1', []
    return db.all(
        f"""SELECT e.id, e.date, e.amount, e.category, e.note, e.master_id, m.name AS master_name
            FROM expenses e LEFT JOIN masters m ON m.id = e.master_id
            WHERE {where} AND e.date >= ? AND e.date <= ? ORDER BY e.date DESC, e.id DESC""",
        *args, frm, to,
    )


def expenses(ctx):
    now = now_local()
    frm, to = cash_period(ctx.query.get('period'), now)
    items = expenses_of(ctx, frm, to)
    return {'today': now['date'], 'from': frm, 'to': to, 'total': sum(e['amount'] for e in items), 'items': items}


def expense_add(ctx):
    owner, master_id = kassa_scope(ctx.with_query(master=ctx.body.get('master')), True)
    b = ctx.body
    date = b.get('date') if is_valid_date(b.get('date')) else now_local()['date']
    if days_between(now_local()['date'], date) > 31:
        raise bad('bad_date')
    amount = to_int(b.get('amount'))
    if not (isinstance(amount, int) and 1 <= amount <= 10_000_000):
        raise bad('bad_amount')
    if b.get('category') not in EXPENSE_CATS:
        raise bad('bad_category')
    eid = db.run(
        'INSERT INTO expenses(owner, master_id, date, amount, category, note) VALUES(?, ?, ?, ?, ?, ?)',
        owner, master_id, date, amount, b['category'], clean_str(b.get('note'), 200),
    ).lastrowid
    return {'id': eid}


def expense_remove(ctx):
    u = require_user(ctx)
    if u['role'] == 'client':
        raise HttpError(403, 'forbidden')
    if u['role'] != 'admin':
        require_active(u)
    e = db.one('SELECT * FROM expenses WHERE id = ?', int_param(ctx.params['id']))
    if not e:
        raise HttpError(404, 'not_found')
    ok = u['role'] == 'admin'
    if not ok and e['owner'].startswith('m'):
        ok = can_manage(u, load_master(to_int(e['owner'][1:]), with_removed=True))
    if not ok and e['owner'].startswith('s'):
        s = salon_of(u)
        ok = u['role'] == 'salon' and bool(s) and s['id'] == to_int(e['owner'][1:])
    if not ok:
        raise HttpError(404, 'not_found')
    db.run('DELETE FROM expenses WHERE id = ?', e['id'])
    return {'ok': True}
