"""Расчёт свободного времени мастера на конкретный день."""
from . import conf, db
from .util import add_days, from_min, to_min, weekday_of

DAY = 24 * 60


def day_slots(master_id, date, duration, now, exclude_booking_id=None):
    """Сетка времени на день.

    slots: [{time: '10:00', free: True|False}] — прошедшее время и перерыв не показываются.
    Занятые (кем-то забронированные) слоты показываются с free: False.

    Ночная смена: если в графике конец позже 24:00 (например «26:00» = 02:00 ночи),
    то время после полуночи относится к следующему календарному дню.
    Поэтому день состоит из двух частей: «хвост» вчерашней смены (с 00:00) и своя смена.
    Запись никогда не переходит через полночь — так она остаётся в одном дне.
    """
    if date < now['date']:
        return {'working': False, 'slots': []}

    def is_off(d):
        return db.one('SELECT 1 AS x FROM days_off WHERE master_id = ? AND date = ?', master_id, d) is not None

    def sch_of(d):
        return db.one('SELECT * FROM schedule WHERE master_id = ? AND weekday = ?', master_id, weekday_of(d))

    parts = []  # [(начало, конец, перерыв с, перерыв до)] в минутах этого дня
    prev_date = add_days(date, -1)
    prev = sch_of(prev_date)
    prev_loc = ''
    if prev and to_min(prev['end']) > DAY and not is_off(prev_date):
        def shift(x):
            return to_min(x) - DAY if x else None
        parts.append((0, to_min(prev['end']) - DAY, shift(prev['break_start']), shift(prev['break_end'])))
        prev_loc = prev['location'] or ''
    own = sch_of(date)
    sch = own if own and not is_off(date) else None
    if sch:
        parts.append((
            to_min(sch['start']), min(to_min(sch['end']), DAY),
            to_min(sch['break_start']) if sch['break_start'] else None,
            to_min(sch['break_end']) if sch['break_end'] else None,
        ))
    if not parts:
        return {'working': False, 'slots': []}

    busy = [
        (to_min(b['start']), to_min(b['end']))
        for b in db.all(
            "SELECT start, end FROM bookings WHERE master_id = ? AND date = ? AND status <> 'cancelled' AND id <> ?",
            master_id, date, exclude_booking_id or 0,
        )
    ]

    slots = []
    for s, e, bs, be in parts:
        t = s
        while t + duration <= e:
            if bs is not None and be is not None and t < be and t + duration > bs:
                t += conf.SLOT_STEP
                continue  # перерыв
            if date == now['date'] and t <= now['minutes']:
                t += conf.SLOT_STEP
                continue  # уже прошло
            free = not any(t < b_end and t + duration > b_start for b_start, b_end in busy)
            slots.append({'time': from_min(t), 'free': free})
            t += conf.SLOT_STEP
    return {
        'working': True,
        'start': sch['start'] if sch else None,
        'end': sch['end'] if sch else None,
        'break_start': sch['break_start'] if sch else None,
        'break_end': sch['break_end'] if sch else None,
        'location': (sch['location'] if sch else prev_loc) or '',
        'slots': slots,
    }
