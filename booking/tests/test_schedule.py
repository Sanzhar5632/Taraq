"""График мастера: ночная смена, отпуск, лист ожидания, «не пришёл», «Свободно сегодня». На демо-данных."""
from booking import db, util
from booking.util import add_days, from_min, weekday_of

from .helpers import ms
from .test_admin import DemoTestCase


class AzizaCase(DemoTestCase):
    """Мастер Азиза и клиент 77013333333."""

    def setUp(self):
        super().setUp()
        self.aziza = self.login('77079876543')
        self.client_tok = self.login('77013333333')
        self.mid = self.get('/api/panel', self.aziza).data['master']['id']
        d = self.get(f'/api/manage/masters/{self.mid}', self.aziza).data
        self.all_services = d['services']
        self.svc = next((s for s in d['services'] if s['duration'] <= 60), d['services'][0])
        self.today = d['today']

    def day(self, n):
        return add_days(self.today, n)

    def slots(self, date):
        return self.get(f"/api/masters/{self.mid}/slots?date={date}&service={self.svc['id']}").data

    def set_days(self, days):
        return self.put(f'/api/manage/masters/{self.mid}/schedule', {'days': days}, self.aziza)

    def every_day(self, start='10:00', end='19:00'):
        return self.set_days([{'weekday': w, 'start': start, 'end': end} for w in range(7)])

    def book(self, date, time, tok=None):
        return self.post('/api/bookings', {'masterId': self.mid, 'serviceId': self.svc['id'], 'date': date, 'time': time}, tok or self.client_tok)


class NightShiftTests(AzizaCase):
    def test_end_midnight(self):
        """Конец 00:00 — работа до полуночи."""
        day = self.day(3)
        r = self.set_days([{'weekday': weekday_of(day), 'start': '10:00', 'end': '00:00'}])
        self.assertEqual(r.status, 200, r.data)
        self.assertEqual(r.data['schedule'][0]['end'], '24:00')
        last = self.slots(day)['slots'][-1]['time']
        end = util.to_min(last) + self.svc['duration']
        self.assertTrue(23 * 60 < end <= 24 * 60, 'есть вечерние окна')
        self.assertIs(self.slots(self.day(4))['working'], False)  # ночного «хвоста» нет

    def test_night_shift(self):
        """Ночная смена 18:00–02:00: после полуночи окна на следующий календарный день."""
        day, nxt = self.day(4), self.day(5)
        r = self.set_days([{'weekday': weekday_of(day), 'start': '18:00', 'end': '02:00', 'break_start': '23:30', 'break_end': '00:30'}])
        self.assertEqual(r.status, 200, r.data)
        s0 = r.data['schedule'][0]
        self.assertEqual([s0['end'], s0['break_start'], s0['break_end']], ['26:00', '23:30', '24:30'])

        a = self.slots(day)
        self.assertIs(a['working'], True)
        self.assertEqual(a['slots'][0]['time'], '18:00')
        self.assertFalse(any(x['time'] == '23:30' for x in a['slots']), 'перерыв')
        self.assertFalse(any(x['time'] < '18:00' for x in a['slots']), 'утром не работает')

        b = self.slots(nxt)
        self.assertIs(b['working'], True, 'ночь продолжается в следующем дне')
        times = [x['time'] for x in b['slots']]
        self.assertNotIn('00:00', times)
        self.assertIn('00:30', times)
        self.assertTrue(all(x < '02:00' for x in times))

        bk = self.book(nxt, '00:30')
        self.assertEqual(bk.status, 200, bk.data)
        self.assertEqual(bk.data['booking']['date'], nxt)
        self.assertIs(next(x for x in self.slots(nxt)['slots'] if x['time'] == '00:30')['free'], False)

        # Выходной в день смены убирает и ночной «хвост».
        self.assertEqual(self.post(f'/api/manage/masters/{self.mid}/daysoff', {'date': day}, self.aziza).status, 200)
        self.assertIs(self.slots(nxt)['working'], False)

    def test_bad_hours(self):
        """Конец раньше начала — ошибка, перерыв вне смены — ошибка."""
        r = self.set_days([{'weekday': 0, 'start': '10:00', 'end': '09:00'}])
        self.assertEqual((r.status, r.data['error']), (400, 'bad_hours'))
        r = self.set_days([{'weekday': 0, 'start': '18:00', 'end': '02:00', 'break_start': '01:00', 'break_end': '03:00'}])
        self.assertEqual((r.status, r.data['error']), (400, 'bad_break'))
        r = self.set_days([{'weekday': 0, 'start': '09:00', 'end': '19:00', 'break_start': '13:00', 'break_end': '14:00'}])
        self.assertEqual((r.status, r.data['schedule'][0]['end']), (200, '19:00'))

    def test_several_services(self):
        """Клиент записывается сразу на несколько услуг: время и цена складываются, шаг 15 минут."""
        a, b = self.all_services[:2]
        day = self.day(6)
        self.assertEqual(self.set_days([{'weekday': weekday_of(day), 'start': '10:00', 'end': '19:00'}]).status, 200)
        s = self.get(f"/api/masters/{self.mid}/slots?date={day}&services={a['id']},{b['id']}").data
        self.assertEqual([x['time'] for x in s['slots'][:3]], ['10:00', '10:15', '10:30'])
        r = self.post('/api/bookings', {'masterId': self.mid, 'serviceIds': [a['id'], b['id']], 'date': day, 'time': '10:15'}, self.client_tok)
        self.assertEqual(r.status, 200, r.data)
        self.assertEqual(r.data['booking']['price'], a['price'] + b['price'])
        self.assertEqual(r.data['booking']['end'], from_min(10 * 60 + 15 + a['duration'] + b['duration']))
        bad = self.post('/api/bookings', {'masterId': self.mid, 'serviceIds': [a['id'], 999999], 'date': day, 'time': '15:00'}, self.client_tok)
        self.assertEqual(bad.status, 400)


class VacationWaitlistTests(AzizaCase):
    def test_vacation(self):
        """Отпуск: несколько дней сразу, записи клиентов помечены, перенос не считается в лимит."""
        frm, to = self.day(10), self.day(16)
        self.assertEqual(self.every_day().status, 200)
        bk = self.book(self.day(12), '11:00')
        self.assertEqual(bk.status, 200, bk.data)
        bid = bk.data['booking']['id']
        r = self.post(f'/api/manage/masters/{self.mid}/daysoff', {'from': frm, 'to': to}, self.aziza)
        self.assertEqual((r.status, r.data['affected']), (200, 1))
        for i in range(10, 17):
            self.assertIn(self.day(i), r.data['days_off'])
        self.assertIs(self.slots(self.day(12))['working'], False)
        self.assertEqual(self.post(f'/api/manage/masters/{self.mid}/daysoff', {'from': frm, 'to': add_days(frm, 61)}, self.aziza).data['error'], 'too_long_off')
        self.assertEqual(self.post(f'/api/manage/masters/{self.mid}/daysoff', {'from': self.day(-1)}, self.aziza).status, 400)

        my = next(b for b in self.get('/api/my/bookings', self.client_tok).data['bookings'] if b['id'] == bid)
        self.assertEqual((my['master_off'], my['can_move']), (True, True))
        mb = next(b for b in self.get(f'/api/manage/bookings?master={self.mid}&scope=upcoming', self.aziza).data['bookings'] if b['id'] == bid)
        self.assertIs(mb['master_off'], True)
        mv = self.post(f'/api/bookings/{bid}/move', {'date': self.day(18), 'time': '12:00'}, self.client_tok)
        self.assertEqual(mv.status, 200, mv.data)
        self.assertEqual((mv.data['booking']['moves_left'], mv.data['booking']['master_off']), (2, False))
        d = self.delete(f'/api/manage/masters/{self.mid}/daysoff/{frm}?to={to}', self.aziza)
        self.assertFalse(any(frm <= x <= to for x in d.data['days_off']))

    def test_waitlist(self):
        """Лист ожидания: клиент ждёт занятый день, после отмены видит свободное время, мастер видит, кто ждёт."""
        day = self.day(20)
        self.assertEqual(self.set_days([{'weekday': weekday_of(day), 'start': '10:00', 'end': '11:00'}]).status, 200)
        c2 = self.login('77012222222')
        taken = self.book(day, '10:00', c2)
        self.assertEqual(taken.status, 200, taken.data)
        self.assertFalse(any(x['free'] for x in self.slots(day)['slots']))

        def wait(date, tok=None):
            return self.post('/api/waitlist', {'masterId': self.mid, 'date': date, 'serviceIds': [self.svc['id']]}, tok or self.client_tok)

        def mine():
            return self.get('/api/my/waitlist', self.client_tok).data['items']

        self.assertEqual(wait(day).status, 200)
        self.assertEqual(wait(day).status, 200)  # повторно — не дублируется
        w = mine()
        self.assertEqual(len(w), 1)
        self.assertIsNone(w[0]['free_time'])
        self.assertEqual(wait(day, self.aziza).status, 403)
        mw = self.get(f'/api/manage/waitlist?master={self.mid}', self.aziza).data['items']
        self.assertEqual([x['client_phone'] for x in mw], ['77013333333'])
        self.assertEqual(self.get(f'/api/manage/waitlist?master={self.mid}', self.login('77051234567')).status, 404)

        self.assertEqual(self.post(f"/api/bookings/{taken.data['booking']['id']}/cancel", {}, c2).status, 200)
        w = mine()
        self.assertEqual((w[0]['free_time'], w[0]['service_ids']), ('10:00', str(self.svc['id'])))
        self.assertEqual(self.book(day, '10:00').status, 200)
        self.assertEqual(len(mine()), 0)

        for i in range(5):
            self.assertEqual(wait(self.day(21 + i)).status, 200)
        self.assertEqual(wait(self.day(27)).data['error'], 'too_many_waits')
        self.assertEqual(self.delete(f"/api/waitlist/{mine()[0]['id']}", self.client_tok).status, 200)
        self.assertEqual(len(mine()), 4)


class NoShowTests(AzizaCase):
    """Фиксированное «сейчас» — среда 08:00 по Шымкенту, чтобы даты в проверке не совпадали с демо-записями."""

    now = ms('2027-03-03T03:00:00')

    @classmethod
    def setUpClass(cls):
        util.set_clock(lambda: cls.now)  # демо-данные строятся от этой же даты
        try:
            super().setUpClass()
        finally:
            util.set_clock(None)

    def setUp(self):
        super().setUp()
        self.other = self.login('77012222222')
        self.client_id = self.get('/api/me', self.client_tok).data['user']['id']
        self.every_day()

    def past_booking(self, days_ago, status):
        """Прошедшая запись клиента с нужным статусом."""
        s = self.svc
        return db.run(
            """INSERT INTO bookings(master_id, client_id, service_id, service_name, price, duration, date, start, end, location, status)
               VALUES(?, ?, ?, ?, ?, ?, ?, '11:00', '12:00', '', ?)""",
            self.mid, self.client_id, s['id'], s['name'], s['price'], 60, self.day(-days_ago), status,
        ).lastrowid

    def master(self, tok=None):
        return self.get(f'/api/masters/{self.mid}', tok).data

    def manage_row(self, bid):
        return next(b for b in self.get(f'/api/manage/bookings?master={self.mid}&scope=upcoming', self.aziza).data['bookings'] if b['id'] == bid)

    def test_no_show(self):
        """После 2 неявок — предупреждение, после 3 — только по звонку, визит всё обнуляет."""
        self.past_booking(40, 'done')  # давний визит — до него неявки не считаются
        self.past_booking(30, 'no_show')
        self.past_booking(20, 'no_show')
        m = self.master(self.client_tok)
        self.assertEqual(m['no_shows'], 2)
        self.assertNotIn('call', m)
        b1 = self.book(self.day(3), '11:00')
        self.assertEqual(b1.status, 200, b1.data)
        b1_id = b1.data['booking']['id']
        mb = self.manage_row(b1_id)
        self.assertEqual((mb['no_shows'], mb['no_show_blocked']), (2, False))

        last = self.past_booking(10, 'no_show')
        m = self.master(self.client_tok)
        self.assertEqual(m['no_shows'], 3)
        self.assertTrue(m['call']['phone'], 'телефон мастера для звонка')
        b2 = self.book(self.day(4), '11:00')
        self.assertEqual((b2.status, b2.data['error']), (400, 'no_show_blocked'))
        wl = self.post('/api/waitlist', {'masterId': self.mid, 'date': self.day(4), 'serviceIds': [self.svc['id']]}, self.client_tok)
        self.assertEqual(wl.data['error'], 'no_show_blocked')
        self.assertIs(self.manage_row(b1_id)['no_show_blocked'], True)
        manual = self.post(f'/api/manage/masters/{self.mid}/bookings', {
            'serviceId': self.svc['id'], 'date': self.day(5), 'time': '12:00', 'clientName': 'Клиент', 'clientPhone': '77013333333',
        }, self.aziza)
        self.assertEqual(manual.status, 200, manual.data)
        self.assertNotIn('no_shows', self.master())
        self.assertNotIn('no_shows', self.master(self.other))
        self.assertEqual(self.book(self.day(4), '13:00', self.other).status, 200)

        # Мастер исправил «Не пришёл» на «Пришёл» — запись снова открыта.
        self.assertEqual(self.post(f'/api/bookings/{last}/status', {'status': 'done'}, self.aziza).status, 200)
        self.assertNotIn('no_shows', self.master(self.client_tok))
        self.assertEqual(self.book(self.day(4), '15:00').status, 200)

    def test_free_today(self):
        """«Свободно сегодня»: только мастера со свободным временем сегодня."""
        every = self.get('/api/masters').data
        r = self.get('/api/masters?today=1').data
        self.assertLessEqual(len(r['masters']), len(every['masters']))
        for m in r['masters']:
            self.assertEqual(m['next_free']['date'], r['today'])
        self.assertEqual(r['salons'], [])
        expected = sorted(m['id'] for m in every['masters'] if (m.get('next_free') or {}).get('date') == every['today'])
        self.assertEqual(sorted(m['id'] for m in r['masters']), expected)
        self.assertTrue(expected, 'в 08:00 сегодня у кого-то есть свободное время')
