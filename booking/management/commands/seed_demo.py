"""Заполняет ДЕМО-базу примерами (мастера, салон, клиенты, записи, отзывы).
Работает только с пустой базой. Настоящая база не трогается — см. «Демо-режим.bat»."""
from django.core.management import call_command
from django.core.management.base import BaseCommand

from booking import db
from booking.util import add_days, hash_password, now_local, weekday_of


class Command(BaseCommand):
    help = 'Заполнить пустую базу примерами (демо-режим)'

    def handle(self, *args, **options):
        call_command('migrate', verbosity=0, interactive=False)
        if db.one('SELECT COUNT(*) AS c FROM users')['c'] > 0:
            self.stdout.write('  Демо-база уже заполнена — пропускаю.')
            return
        with db.tx():
            seed()
        self.stdout.write('  Демо-данные добавлены.')


def seed():
    password = hash_password('123456')
    today = now_local()['date']

    def user(role, name, phone, status='active'):
        return db.run(
            'INSERT INTO users(phone, pass_hash, role, name, status) VALUES(?, ?, ?, ?, ?)',
            phone, hash_password('admin123') if role == 'admin' else password, role, name, status,
        ).lastrowid

    def master(**f):
        v = {'user_id': None, 'salon_id': None, 'phone': '', 'whatsapp': '', 'city': '', 'address': '', 'map_url': '', 'description': '',
             'gender': 'all', **f}
        return db.run(
            'INSERT INTO masters(user_id, salon_id, name, phone, whatsapp, city, address, map_url, description, gender) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            v['user_id'], v['salon_id'], v['name'], v['phone'], v['whatsapp'], v['city'], v['address'], v['map_url'], v['description'], v['gender'],
        ).lastrowid

    def services(mid, items):
        return [
            db.run('INSERT INTO services(master_id, name, price, duration, sort) VALUES(?, ?, ?, ?, ?)', mid, name, price, duration, i).lastrowid
            for i, (name, price, duration) in enumerate(items)
        ]

    def schedule(mid, days):
        for d in days:
            wd, start, end = d[0], d[1], d[2]
            bs = d[3] if len(d) > 3 else None
            be = d[4] if len(d) > 4 else None
            loc = d[5] if len(d) > 5 else ''
            db.run(
                'INSERT INTO schedule(master_id, weekday, start, end, break_start, break_end, location) VALUES(?, ?, ?, ?, ?, ?, ?)',
                mid, wd, start, end, bs, be, loc,
            )

    def add_min(t, m):
        x = int(t[:2]) * 60 + int(t[3:]) + m
        return f'{x // 60:02d}:{x % 60:02d}'

    def booking(mid, client_id, svc_id, date, start, guest_name='', guest_phone='', note='', status='active'):
        s = db.one('SELECT * FROM services WHERE id = ?', svc_id)
        sch = db.one('SELECT location FROM schedule WHERE master_id = ? AND weekday = ?', mid, weekday_of(date))
        m = db.one('SELECT m.address, s.address AS salon_address FROM masters m LEFT JOIN salons s ON s.id = m.salon_id WHERE m.id = ?', mid)
        location = (sch and sch['location']) or m['address'] or m['salon_address'] or ''
        return db.run(
            """INSERT INTO bookings(master_id, client_id, guest_name, guest_phone, service_id, service_name, price, duration, date, start, end, location, note, status)
               VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            mid, client_id, guest_name, guest_phone, svc_id, s['name'], s['price'], s['duration'], date, start, add_min(start, s['duration']),
            location, note, status,
        ).lastrowid

    def next_weekday(wd, frm):
        """Ближайший день (от frm, включая), у которого нужный день недели."""
        for i in range(7):
            d = add_days(frm, i)
            if weekday_of(d) == wd:
                return d

    user('admin', 'Администратор', '77000000000')

    # ---- Частный мастер (мужской), работает в Шымкенте, по вт и чт — в Сайраме ----
    u_timur = user('master', 'Тимур', '77051234567')
    timur = master(user_id=u_timur, name='Тимур', phone='77051234567', whatsapp='77051234567', city='Шымкент',
                   address='ул. Тауке хана 45, ТЦ «Мега», 2 этаж', gender='men',
                   description='Мужские и детские стрижки, оформление бороды. Опыт 7 лет.')
    t_cut, _t_beard, t_kid, t_combo = services(timur, [
        ('Мужская стрижка', 3000, 45), ('Стрижка бороды', 1500, 30), ('Детская стрижка', 2000, 30), ('Стрижка + борода', 4000, 60),
    ])
    sairam = 'Сайрам, ул. Юлдашева 7 (рядом с мечетью)'
    schedule(timur, [
        (0, '10:00', '20:00', '14:00', '15:00'),
        (1, '09:00', '18:00', None, None, sairam),
        (2, '10:00', '20:00', '14:00', '15:00'),
        (3, '09:00', '18:00', None, None, sairam),
        (4, '10:00', '20:00', '14:00', '15:00'),
        (5, '10:00', '17:00'),
    ])

    # ---- Частный мастер (женский) в Сайраме ----
    u_aziza = user('master', 'Азиза', '77079876543')
    aziza = master(user_id=u_aziza, name='Азиза', phone='77079876543', whatsapp='77079876543', city='Сайрам',
                   address='ул. Амира Темура 18', gender='women', description='Женские стрижки, укладки на той, окрашивание.')
    a_cut, a_style, _a_color = services(aziza, [('Женская стрижка', 4000, 60), ('Укладка', 5000, 60), ('Окрашивание', 12000, 150)])
    schedule(aziza, [(1, '10:00', '19:00'), (2, '10:00', '19:00'), (3, '10:00', '19:00'), (4, '10:00', '19:00'),
                     (5, '09:00', '20:00'), (6, '09:00', '15:00')])

    # ---- Салон с двумя мастерами ----
    u_salon = user('salon', 'Салон «Нур»', '77021112233')
    salon_id = db.run(
        'INSERT INTO salons(owner_id, name, phone, whatsapp, city, address, description) VALUES(?, ?, ?, ?, ?, ?, ?)',
        u_salon, 'Салон «Нур»', '77021112233', '77021112233', 'Шымкент', 'мкр. Нурсат, 112', 'Семейный салон: мужской и женский зал.',
    ).lastrowid
    nurlan = master(salon_id=salon_id, name='Нурлан', gender='men', description='Классические и модные мужские стрижки.')
    n_cut, _n_shave = services(nurlan, [('Мужская стрижка', 2500, 30), ('Бритьё', 2000, 30)])
    schedule(nurlan, [(wd, '09:00', '19:00', '13:00', '14:00') for wd in range(6)])
    dilnoza = master(salon_id=salon_id, name='Дильноза', gender='women')
    services(dilnoza, [('Женская стрижка', 3500, 60), ('Укладка', 4000, 45)])
    schedule(dilnoza, [(wd, '10:00', '19:00') for wd in range(1, 7)])

    # ---- Новая заявка (ждёт одобрения админа) ----
    u_erbol = user('master', 'Ербол', '77753334455', 'pending')
    master(user_id=u_erbol, name='Ербол', phone='77753334455', whatsapp='77753334455')

    # ---- Клиенты ----
    c1 = user('client', 'Айгерим', '77011111111')
    c2 = user('client', 'Бекзат', '77012222222')
    c3 = user('client', 'Сардор', '77013333333')

    # ---- Записи: занятые места у Тимура на ближайший рабочий день в Шымкенте ----
    tomorrow = add_days(today, 1)
    t_day = min(next_weekday(0, tomorrow), next_weekday(2, tomorrow))
    booking(timur, c2, t_cut, t_day, '10:00')
    booking(timur, c3, t_combo, t_day, '11:00', note='Хочу коротко по бокам')
    booking(timur, None, t_kid, t_day, '16:00', guest_name='Ерлан (по телефону)', guest_phone='77015556677')

    # ---- Прошедшие записи с отзывами ----
    past1 = booking(timur, c1, t_kid, add_days(today, -5), '12:00', status='done')
    past2 = booking(timur, c2, t_cut, add_days(today, -9), '15:00', status='done')
    past3 = booking(aziza, c1, a_style, add_days(today, -3), '10:00', status='done')
    past4 = booking(nurlan, c3, n_cut, add_days(today, -2), '09:00', status='done')

    def review(bid, mid, cid, rating, text):
        db.run('INSERT INTO reviews(booking_id, master_id, client_id, rating, text) VALUES(?, ?, ?, ?, ?)', bid, mid, cid, rating, text)

    review(past1, timur, c1, 5, 'Сына подстригли быстро и аккуратно, ребёнок доволен!')
    review(past2, timur, c2, 5, 'Лучший мастер в районе. Всегда вовремя.')
    review(past3, aziza, c1, 5, 'Укладка продержалась весь той, спасибо!')
    review(past4, nurlan, c3, 4, 'Хорошо, но пришлось немного подождать.')

    # Предстоящая запись Айгерим — чтобы в «Мои записи» было что посмотреть
    booking(aziza, c1, a_cut, next_weekday(5, tomorrow), '12:00', note='Подровнять кончики')
