"""Для клиентов: главная, поиск мастеров, избранное, запись, перенос, отмена, отзывы, лист ожидания."""
from .. import conf, db
from ..slots import day_slots
from ..util import (
    HttpError, bad, clean_str, days_between, from_min, is_past, is_valid_date, is_valid_time, minutes_until,
    now_local, to_int, to_min,
)
from .account import announcement
from .common import (
    can_manage, check_no_shows, cmp_str, eff, first_free, gallery_of, int_param, is_visible, load_master,
    master_visible, next_free, no_show_info, rating_of, require_active, require_role, require_user, ru_key, schedule_of,
    services_of, sort_cmp, visible_masters, days_off_of,
)


def cities(ctx):
    seen = []
    for m in visible_masters():
        c = eff(m)['city']
        if c and c not in seen:
            seen.append(c)
    return sorted(seen, key=ru_key)


def public_card(m, services, now):
    """Короткие данные мастера для карточек в списке и на главной."""
    e = eff(m)
    min_dur = min(s['duration'] for s in services)
    return {
        'id': m['id'],
        'name': m['name'],
        'photo': m['photo'],
        'salon_name': m['salon_name'] or '',
        'city': e['city'],
        'address': e['address'],
        'gender': m['gender'],
        'min_price': min(s['price'] for s in services),
        'services': [s['name'] for s in services][:4],
        **rating_of(m['id']),
        'featured': bool(m['featured']),
        'next_free': next_free(m, min_dur, now),
    }


def home(ctx):
    """Главная: лучшие мастера, кто свободен сегодня, свежие фото работ."""
    now = now_local()
    every = [public_card(m, services_of(m['id']), now) for m in visible_masters()]

    def score(x):
        return x['rating'] * 10 + min(x['reviews'], 50) / 10 if x['reviews'] else 0

    def top_cmp(a, b):
        return (b['featured'] - a['featured']) or (score(b) - score(a)) or (a['id'] - b['id'])

    top = sort_cmp(every, top_cmp)[:8]
    free_today = sorted(
        [x for x in every if x['next_free'] and x['next_free']['date'] == now['date']],
        key=lambda x: x['next_free']['time'],
    )[:8]
    by_id = {x['id']: x for x in every}
    works = (
        db.all(
            f"""SELECT p.id, p.path AS url, p.master_id FROM master_photos p
                WHERE p.master_id IN ({db.marks(every)}) ORDER BY p.id DESC LIMIT 60""",
            *[x['id'] for x in every],
        )
        if every else []
    )
    # Не больше двух фото от одного мастера, чтобы лента была разнообразной.
    per_master = {}
    feed = []
    for w in works:
        n = per_master.get(w['master_id'], 0)
        if n >= 2:
            continue
        per_master[w['master_id']] = n + 1
        feed.append({'url': w['url'], 'master_id': w['master_id'], 'master_name': by_id[w['master_id']]['name']})
        if len(feed) >= 9:
            break
    return {
        'today': now['date'],
        'announcement': announcement(),
        'top': top,
        'free_today': free_today,
        'works': feed,
        'counts': {'masters': len(every), 'cities': len({x['city'] for x in every if x['city']})},
    }


# ---------- Избранные мастера ----------
def _fav_ids(user_id):
    return [r['master_id'] for r in db.all('SELECT master_id FROM favorites WHERE user_id = ? ORDER BY created_at DESC, id DESC', user_id)]


def _add_fav(user_id, master_id):
    if db.one('SELECT 1 AS x FROM masters WHERE id = ? AND removed = 0', master_id):
        db.run('INSERT OR IGNORE INTO favorites(user_id, master_id) VALUES(?, ?)', user_id, master_id)


def favorites(ctx):
    return {'ids': _fav_ids(require_user(ctx)['id'])}


def favorite_set(ctx):
    u = require_user(ctx)
    mid = int_param(ctx.params['id'])
    if ctx.body.get('on') is False:
        db.run('DELETE FROM favorites WHERE user_id = ? AND master_id = ?', u['id'], mid)
    else:
        _add_fav(u['id'], mid)
    return {'ids': _fav_ids(u['id'])}


def favorites_merge(ctx):
    """После входа: перенести избранное, отмеченное до входа на этом телефоне."""
    u = require_user(ctx)
    ids = ctx.body.get('ids')
    lst = ids[:100] if isinstance(ids, list) else []
    with db.tx():
        for x in lst:
            n = to_int(x)
            if isinstance(n, int) and n > 0:
                _add_fav(u['id'], n)
    return {'ids': _fav_ids(u['id'])}


# ---------- Поиск мастеров ----------
def masters(ctx):
    q = clean_str(ctx.query.get('q'), 100).lower()
    city = clean_str(ctx.query.get('city'), 100).lower()
    gender = ctx.query.get('gender')
    # ids=1,2,3 — только эти мастера (для «Избранного»).
    ids = None
    if ctx.query.get('ids') is not None:
        ids = set([n for n in (to_int(x) for x in str(ctx.query['ids']).split(',')) if isinstance(n, int) and n > 0][:200])
    # salon=<id> — мастера одного салона (ссылка/QR-код салона).
    salon_id = to_int(ctx.query['salon']) if ctx.query.get('salon') is not None else None
    if not isinstance(salon_id, int) or salon_id == 0:
        salon_id = None
    # today=1 — только те, у кого ещё есть свободное время сегодня.
    today_only = ctx.query.get('today') == '1'
    salon_row = (
        db.one("SELECT s.* FROM salons s JOIN users u ON u.id = s.owner_id WHERE s.id = ? AND u.status = 'active'", salon_id)
        if salon_id else None
    )
    now = now_local()
    out = []
    for m in visible_masters():
        if salon_id and m['salon_id'] != salon_id:
            continue
        e = eff(m)
        services = services_of(m['id'])
        if city and e['city'].lower() != city:
            continue
        if gender in ('men', 'women') and m['gender'] != 'all' and m['gender'] != gender:
            continue
        if q:
            hay = ' '.join([m['name'], m['salon_name'] or '', e['city'], e['address'], m['description']] + [s['name'] for s in services]).lower()
            if q not in hay:
                continue
        if ids is not None and m['id'] not in ids:
            continue
        card = public_card(m, services, now)
        if today_only and not (card['next_free'] and card['next_free']['date'] == now['date']):
            continue
        out.append(card)

    def key(x):
        return x['next_free']['date'] + ' ' + x['next_free']['time'] if x['next_free'] else '9999'

    def order(a, b):
        return (b['featured'] - a['featured']) or cmp_str(key(a), key(b)) or ((b['rating'] or 0) - (a['rating'] or 0))

    out = sort_cmp(out, order)
    # Салоны, у которых ещё нет видимых мастеров: показываем с адресом и телефоном, запись — по звонку.
    with_masters = {m['salon_id'] for m in visible_masters() if m['salon_id']}
    salons = []
    if ids is None and not today_only:
        rows = db.all(
            """SELECT s.* FROM salons s JOIN users u ON u.id = s.owner_id
               WHERE u.status = 'active' AND s.name <> '' AND s.phone <> '' AND s.city <> '' AND s.address <> '' ORDER BY s.id"""
        )
        for s in rows:
            if s['id'] in with_masters:
                continue
            if salon_id and s['id'] != salon_id:
                continue
            if city and s['city'].lower() != city:
                continue
            if q and q not in ' '.join([s['name'], s['city'], s['address'], s['description']]).lower():
                continue
            salons.append({
                'id': s['id'], 'name': s['name'], 'photo': s['photo'], 'city': s['city'], 'address': s['address'], 'map_url': s['map_url'],
                'phone': s['phone'], 'whatsapp': s['whatsapp'] or s['phone'], 'description': s['description'],
            })
    return {
        'today': now['date'],
        'masters': out,
        'salons': salons,
        'salon': {'id': salon_row['id'], 'name': salon_row['name'], 'city': salon_row['city'], 'address': salon_row['address']} if salon_row else None,
    }


def master_detail(ctx):
    m = load_master(int_param(ctx.params['id']))
    visible = is_visible(m)
    if not m or (not visible and not can_manage(ctx.user, m)):
        raise HttpError(404, 'master_not_found')
    e = eff(m)
    now = now_local()
    reviews = [
        {**x, 'client_name': str(x['client_name'] or '').split(' ')[0]}
        for x in db.all(
            """SELECT r.rating, r.text, r.created_at, u.name AS client_name FROM reviews r
               LEFT JOIN users u ON u.id = r.client_id WHERE r.master_id = ? AND r.hidden = 0 ORDER BY r.id DESC LIMIT 50""",
            m['id'],
        )
    ]
    out = {
        'today': now['date'],
        'booking_days': conf.BOOKING_DAYS_AHEAD,
        'master': {
            'id': m['id'], 'name': m['name'], 'photo': m['photo'], 'description': m['description'], 'gender': m['gender'],
            'salon_name': m['salon_name'] or '', 'city': e['city'], 'address': e['address'], 'map_url': e['map_url'], 'visible': visible,
        },
        'gallery': gallery_of(m['id']),
        'services': services_of(m['id']),
        'schedule': schedule_of(m['id']),
        'days_off': days_off_of(m['id'], now['date']),
        **rating_of(m['id']),  # rating, reviews (количество)
        'review_list': reviews,
    }
    # Клиент, который несколько раз не пришёл: предупреждение, а после лимита — запись только по звонку.
    if ctx.user and ctx.user['role'] == 'client':
        out.update(no_show_info(ctx.user, m))
    return out


def master_slots(ctx):
    m = load_master(int_param(ctx.params['id']))
    if not m or (not is_visible(m) and not can_manage(ctx.user, m)):
        raise HttpError(404, 'master_not_found')
    date = ctx.query.get('date')
    if not is_valid_date(date):
        raise bad('bad_date')
    # move=<id записи> — клиент переносит свою запись: длительность как у записи, её собственное время не считается занятым.
    exclude = None
    if ctx.query.get('move') is not None:
        b = movable_booking(ctx, int_param(ctx.query['move']))
        if b['master_id'] != m['id']:
            raise HttpError(404, 'not_found')
        duration = b['duration']
        exclude = b['id']
    else:
        # service=5 или services=5,7 (несколько услуг подряд)
        raw = str(ctx.query['services']).split(',') if ctx.query.get('services') is not None else [ctx.query.get('service')]
        duration = pick_services(m, raw)['duration']
    now = now_local()
    diff = days_between(now['date'], date)
    if diff < 0 or diff > conf.BOOKING_DAYS_AHEAD:
        return {'working': False, 'slots': [], 'out_of_range': True}
    d = day_slots(m['id'], date, duration, now, exclude)
    return {**d, 'location': d.get('location') or eff(m)['address']}


# ---------- Перенос записи клиентом ----------
MAX_MOVES = 2


def _is_day_off(master_id, date):
    return db.one('SELECT 1 AS x FROM days_off WHERE master_id = ? AND date = ?', master_id, date) is not None


def move_problem(b, now, master_is_visible):
    """Можно ли клиенту перенести запись (без ошибки — для кнопки в «Моих записях»)."""
    if b['status'] != 'active' or b['paid_amount'] is not None:
        return 'cannot_move'
    if minutes_until(b['date'], b['start'], now) <= conf.CANCEL_MIN_BEFORE:
        return 'too_late_to_move'
    if (b['move_count'] or 0) >= MAX_MOVES and not _is_day_off(b['master_id'], b['date']):
        return 'move_limit'
    if not master_is_visible:
        return 'master_unavailable'
    return None


def movable_booking(ctx, booking_id):
    """Запись клиента, которую можно перенести, иначе понятная ошибка."""
    u = require_role(ctx, 'client')
    require_active(u)
    b = db.one('SELECT * FROM bookings WHERE id = ?', booking_id)
    if not b or b['client_id'] != u['id']:
        raise HttpError(404, 'not_found')
    problem = move_problem(b, now_local(), is_visible(load_master(b['master_id'])))
    if problem:
        raise bad(problem, {'max': MAX_MOVES})
    return b


def booking_move(ctx):
    date = ctx.body.get('date')
    t = ctx.body.get('time')
    if not is_valid_date(date) or not is_valid_time(t):
        raise bad('bad_date')
    with db.tx():
        b = movable_booking(ctx, int_param(ctx.params['id']))
        if b['date'] == date and b['start'] == t:
            raise bad('same_time')
        now = now_local()
        diff = days_between(now['date'], date)
        if diff < 0 or diff > conf.BOOKING_DAYS_AHEAD:
            raise bad('bad_date')
        m = load_master(b['master_id'])
        d = day_slots(m['id'], date, b['duration'], now, b['id'])
        slot = next((s for s in d['slots'] if s['time'] == t), None)
        if not slot or not slot['free']:
            raise HttpError(409, 'slot_taken')
        # Перенос из-за выходного мастера не считается в лимит переносов.
        count = 0 if _is_day_off(b['master_id'], b['date']) else 1
        db.run(
            """UPDATE bookings SET date = ?, start = ?, end = ?, location = ?, reminded_at = NULL,
                 moved_from = ?, moved_at = datetime('now'), move_count = move_count + ? WHERE id = ?""",
            date, t, from_min(to_min(t) + b['duration']), d['location'] or eff(m)['address'], b['date'] + ' ' + b['start'], count, b['id'],
        )
        db.run('DELETE FROM waitlist WHERE client_id = ? AND master_id = ? AND date = ?', b['client_id'], b['master_id'], date)
    bid = int_param(ctx.params['id'])
    return {'booking': client_view(db.one(f'{CLIENT_BOOKING_SQL} WHERE b.id = ?', bid), now_local())}


# ================= Записи (бронирование) =================
def pick_services(m, raw_ids):
    """Одна или несколько услуг мастера (до 6) → одна запись: время и цена складываются."""
    seen = []
    for x in raw_ids if isinstance(raw_ids, list) else [raw_ids]:
        n = to_int(x)
        if isinstance(n, int) and n != 0 and n not in seen:
            seen.append(n)
    ids = seen[:6]
    found = [db.one('SELECT * FROM services WHERE id = ? AND master_id = ?', i, m['id']) for i in ids]
    lst = [s for s in found if s]
    if not lst or len(lst) != len(ids):
        raise bad('service_required')
    if len(lst) == 1:
        return lst[0]
    return {
        'id': lst[0]['id'],
        'name': ' + '.join(s['name'] for s in lst)[:200],
        'price': sum(s['price'] for s in lst),
        'duration': sum(s['duration'] for s in lst),
    }


def create_booking(m, svc, date, t, extra):
    if not is_valid_date(date) or not is_valid_time(t):
        raise bad('bad_date')
    with db.tx():
        now = now_local()
        diff = days_between(now['date'], date)
        if diff < 0 or diff > conf.BOOKING_DAYS_AHEAD:
            raise bad('bad_date')
        if extra.get('client_id'):
            cnt = db.one(
                "SELECT COUNT(*) AS c FROM bookings WHERE client_id = ? AND status = 'active' AND (date > ? OR (date = ? AND end > ?))",
                extra['client_id'], now['date'], now['date'], from_min(now['minutes']),
            )['c']
            if cnt >= conf.MAX_ACTIVE_BOOKINGS:
                raise bad('too_many_bookings', {'max': conf.MAX_ACTIVE_BOOKINGS})
        d = day_slots(m['id'], date, svc['duration'], now)
        slot = next((s for s in d['slots'] if s['time'] == t), None)
        if not slot or not slot['free']:
            raise HttpError(409, 'slot_taken')
        end = from_min(to_min(t) + svc['duration'])
        return db.run(
            """INSERT INTO bookings(master_id, client_id, guest_name, guest_phone, service_id, service_name, price, duration, date, start, end, location, note)
               VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            m['id'], extra.get('client_id'), extra.get('guest_name', ''), extra.get('guest_phone', ''), svc['id'], svc['name'], svc['price'],
            svc['duration'], date, t, end, d['location'] or eff(m)['address'], extra.get('note', ''),
        ).lastrowid


CLIENT_BOOKING_SQL = """
    SELECT b.*, m.name AS master_name, m.photo AS master_photo, m.phone AS m_phone, m.whatsapp AS m_whatsapp,
           s.name AS salon_name, s.phone AS s_phone, s.whatsapp AS s_whatsapp,
           rv.rating AS review_rating, rv.text AS review_text,
           EXISTS(SELECT 1 FROM days_off dof WHERE dof.master_id = b.master_id AND dof.date = b.date) AS master_off
    FROM bookings b
    JOIN masters m ON m.id = b.master_id
    LEFT JOIN salons s ON s.id = m.salon_id
    LEFT JOIN reviews rv ON rv.booking_id = b.id"""


def client_view(b, now, vis_of=master_visible):
    """vis_of — проверка «мастер виден» (для списка передаётся с запоминанием в пределах одного запроса)."""
    ended = is_past(b['date'], b['end'], now)
    return {
        'id': b['id'], 'master_id': b['master_id'], 'service_id': b['service_id'], 'master_name': b['master_name'],
        'master_photo': b['master_photo'], 'salon_name': b['salon_name'] or '',
        'phone': b['m_phone'] or b['s_phone'] or '',
        'whatsapp': b['m_whatsapp'] or b['m_phone'] or b['s_whatsapp'] or b['s_phone'] or '',
        'service_name': b['service_name'], 'price': b['price'], 'date': b['date'], 'start': b['start'], 'end': b['end'],
        'location': b['location'], 'note': b['note'],
        'status': 'done' if b['status'] == 'active' and ended else b['status'],
        'cancelled_by': b['cancelled_by'], 'cancel_reason': b['cancel_reason'] or '',
        'can_cancel': b['status'] == 'active' and minutes_until(b['date'], b['start'], now) > conf.CANCEL_MIN_BEFORE,
        'can_move': b['status'] == 'active' and not ended and not move_problem(b, now, vis_of(b['master_id'])),
        'moves_left': max(0, MAX_MOVES - (b['move_count'] or 0)),
        # Мастер поставил выходной (отпуск) на день записи — клиента просим перенести.
        'master_off': b['status'] == 'active' and not ended and bool(b['master_off']),
        'moved_from': b['moved_from'] or '',
        'can_review': not b['review_rating'] and b['status'] in ('active', 'done') and ended,
        'review': {'rating': b['review_rating'], 'text': b['review_text']} if b['review_rating'] else None,
    }


def booking_create(ctx):
    u = require_role(ctx, 'client')
    require_active(u)
    b = ctx.body
    m = load_master(to_int(b.get('masterId')))
    if not is_visible(m):
        raise HttpError(404, 'master_not_found')
    svc = pick_services(m, b['serviceIds'] if isinstance(b.get('serviceIds'), list) else [b.get('serviceId')])
    check_no_shows(u, m)
    bid = create_booking(m, svc, b.get('date'), b.get('time'), {'client_id': u['id'], 'note': clean_str(b.get('note'), 300)})
    db.run('DELETE FROM waitlist WHERE client_id = ? AND master_id = ? AND date = ?', u['id'], m['id'], b.get('date'))
    return {'booking': client_view(db.one(f'{CLIENT_BOOKING_SQL} WHERE b.id = ?', bid), now_local())}


# ---------- Лист ожидания ----------
MAX_WAITS = 5


def waitlist_add(ctx):
    u = require_role(ctx, 'client')
    require_active(u)
    m = load_master(to_int(ctx.body.get('masterId')))
    if not is_visible(m):
        raise HttpError(404, 'master_not_found')
    date = ctx.body.get('date')
    now = now_local()
    if not is_valid_date(date):
        raise bad('bad_date')
    diff = days_between(now['date'], date)
    if diff < 0 or diff > conf.BOOKING_DAYS_AHEAD:
        raise bad('bad_date')
    check_no_shows(u, m)
    raw = ctx.body.get('serviceIds')
    svc = pick_services(m, raw)
    ids = []
    for x in raw if isinstance(raw, list) else [raw]:
        n = to_int(x)
        if isinstance(n, int) and n != 0 and n not in ids:
            ids.append(n)
    has = db.one('SELECT id FROM waitlist WHERE client_id = ? AND master_id = ? AND date = ?', u['id'], m['id'], date)
    if not has:
        cnt = db.one('SELECT COUNT(*) AS c FROM waitlist WHERE client_id = ? AND date >= ?', u['id'], now['date'])['c']
        if cnt >= MAX_WAITS:
            raise bad('too_many_waits', {'max': MAX_WAITS})
    db.run(
        """INSERT INTO waitlist(client_id, master_id, date, service_ids, duration) VALUES(?, ?, ?, ?, ?)
           ON CONFLICT(client_id, master_id, date) DO UPDATE SET service_ids = excluded.service_ids, duration = excluded.duration""",
        u['id'], m['id'], date, ','.join(str(i) for i in ids), svc['duration'],
    )
    return {'ok': True}


def waitlist_remove(ctx):
    u = require_role(ctx, 'client')
    db.run('DELETE FROM waitlist WHERE id = ? AND client_id = ?', int_param(ctx.params['id']), u['id'])
    return {'ok': True}


def my_waitlist(ctx):
    """Мои ожидания: free_time — время, которое уже освободилось (можно записаться)."""
    u = require_role(ctx, 'client')
    now = now_local()
    db.run('DELETE FROM waitlist WHERE client_id = ? AND date < ?', u['id'], now['date'])
    rows = db.all(
        """SELECT w.*, m.name AS master_name FROM waitlist w JOIN masters m ON m.id = w.master_id
           WHERE w.client_id = ? ORDER BY w.date, w.id""",
        u['id'],
    )
    items = []
    for w in rows:
        m = load_master(w['master_id'])
        items.append({
            'id': w['id'], 'master_id': w['master_id'], 'master_name': w['master_name'], 'date': w['date'], 'service_ids': w['service_ids'],
            'free_time': first_free(w['master_id'], w['date'], w['duration'], now) if m and is_visible(m) else None,
        })
    return {'items': items}


def my_bookings(ctx):
    u = require_role(ctx, 'client')
    now = now_local()
    rows = db.all(f'{CLIENT_BOOKING_SQL} WHERE b.client_id = ? ORDER BY b.date DESC, b.start DESC LIMIT 200', u['id'])
    seen = {}

    def vis_of(mid):
        if mid not in seen:
            seen[mid] = master_visible(mid)
        return seen[mid]

    return {'today': now['date'], 'bookings': [client_view(b, now, vis_of) for b in rows]}


def booking_cancel(ctx):
    u = require_user(ctx)
    b = db.one('SELECT * FROM bookings WHERE id = ?', int_param(ctx.params['id']))
    if not b:
        raise HttpError(404, 'not_found')
    now = now_local()
    if u['role'] == 'client':
        if b['client_id'] != u['id']:
            raise HttpError(404, 'not_found')
        if b['status'] != 'active' or b['paid_amount'] is not None:
            raise bad('cannot_cancel')
        if minutes_until(b['date'], b['start'], now) <= conf.CANCEL_MIN_BEFORE:
            raise bad('too_late_to_cancel')
        by = 'client'
    else:
        m = load_master(b['master_id'], with_removed=True)
        if not can_manage(u, m):
            raise HttpError(403, 'forbidden')
        if b['paid_amount'] is not None:
            raise bad('is_paid')
        if b['status'] != 'active':
            raise bad('cannot_cancel')
        by = 'admin' if u['role'] == 'admin' else 'master'
    db.run(
        "UPDATE bookings SET status = 'cancelled', cancelled_by = ?, cancel_reason = ?, cancelled_at = datetime('now') WHERE id = ?",
        by, clean_str(ctx.body.get('reason'), 300), b['id'],
    )
    return {'ok': True}


def booking_status(ctx):
    u = require_user(ctx)
    b = db.one('SELECT * FROM bookings WHERE id = ?', int_param(ctx.params['id']))
    if not b:
        raise HttpError(404, 'not_found')
    m = load_master(b['master_id'], with_removed=True)
    if not can_manage(u, m):
        raise HttpError(403, 'forbidden')
    status = ctx.body.get('status')
    if status not in ('done', 'no_show'):
        raise bad('bad_status')
    if b['status'] == 'cancelled':
        raise bad('cannot_change')
    if status == 'no_show' and b['paid_amount'] is not None:
        raise bad('is_paid')
    if not is_past(b['date'], b['start']):
        raise bad('not_started_yet')
    db.run('UPDATE bookings SET status = ? WHERE id = ?', status, b['id'])
    return {'ok': True}


def booking_review(ctx):
    u = require_role(ctx, 'client')
    require_active(u)
    b = db.one('SELECT * FROM bookings WHERE id = ?', int_param(ctx.params['id']))
    if not b or b['client_id'] != u['id']:
        raise HttpError(404, 'not_found')
    if b['status'] in ('cancelled', 'no_show'):
        raise bad('cannot_review')
    if not is_past(b['date'], b['end']):
        raise bad('cannot_review_yet')
    rating = to_int(ctx.body.get('rating'))
    if not (isinstance(rating, int) and 1 <= rating <= 5):
        raise bad('bad_rating')
    with db.tx():
        if db.one('SELECT 1 AS x FROM reviews WHERE booking_id = ?', b['id']):
            raise bad('already_reviewed')
        db.run(
            'INSERT INTO reviews(booking_id, master_id, client_id, rating, text) VALUES(?, ?, ?, ?, ?)',
            b['id'], b['master_id'], u['id'], rating, clean_str(ctx.body.get('text'), 1000),
        )
        if b['status'] == 'active':
            db.run("UPDATE bookings SET status = 'done' WHERE id = ?", b['id'])
    return {'ok': True}

