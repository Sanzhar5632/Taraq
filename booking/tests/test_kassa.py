"""Касса мастера: несколько услуг сразу, запись на любое время, оплата, свои клиенты. На демо-данных."""
from booking.util import add_days, to_min

from .test_admin import DemoTestCase


class KassaScenario(DemoTestCase):
    """Шаги идут по порядку: клиенты из кассы, записанные в начале, видны в конце."""

    def setUp(self):
        super().setUp()
        self.timur = self.login('77051234567')
        self.aziza = self.login('77079876543')
        self.salon = self.login('77021112233')
        self.client_tok = self.login('77011111111')
        self.mid = self.get('/api/panel', self.timur).data['master']['id']
        d = self.get(f'/api/manage/masters/{self.mid}', self.timur).data
        self.services = d['services']
        self.today = d['today']

    def book(self, body, tok=None):
        return self.post(f'/api/manage/masters/{self.mid}/bookings',
                         {'clientName': 'Касса Тест', 'clientPhone': '+7 701 777 88 99', **body}, tok or self.timur)

    def day_list(self, date):
        return self.get(f'/api/manage/bookings?master={self.mid}&scope=day&date={date}', self.timur).data['bookings']

    def step_01_several_services(self):
        """Несколько услуг сразу: цена и время складываются, свободное время — по общей длительности."""
        a, b = self.services[:2]
        dur = a['duration'] + b['duration']
        free = None
        for i in range(1, 10):
            date = add_days(self.today, i)
            free = next((s for s in self.get(f'/api/manage/masters/{self.mid}/slots?date={date}&duration={dur}', self.timur).data['slots'] if s['free']), None)
            if free:
                break
        self.assertTrue(free, 'есть свободное время')
        r = self.book({'serviceIds': [a['id'], b['id']], 'date': date, 'time': free['time']})
        self.assertEqual(r.status, 200, r.data)
        row = next(x for x in self.day_list(date) if x['id'] == r.data['id'])
        self.assertEqual(row['service_name'], f"{a['name']} + {b['name']}")
        self.assertEqual(row['price'], a['price'] + b['price'])
        self.assertEqual(to_min(row['end']) - to_min(row['start']), dur)
        again = self.get(f'/api/manage/masters/{self.mid}/slots?date={date}&duration={dur}', self.timur).data['slots']
        self.assertIs(next(s for s in again if s['time'] == free['time'])['free'], False)
        foreign = self.book({'serviceIds': [a['id'], 999999], 'date': date, 'time': '05:00', 'anyTime': True})
        self.assertEqual((foreign.status, foreign.data['error']), (400, 'service_required'))

    def step_02_any_time(self):
        """Любое время: вне графика можно, поверх другого клиента — нельзя."""
        s = next(x for x in self.services if x['duration'] >= 30)
        for i in range(4, 14):
            date = add_days(self.today, i)
            sl = self.get(f"/api/masters/{self.mid}/slots?date={date}&service={s['id']}", self.client_tok).data.get('slots') or []
            if any(x['free'] and x['time'] >= '12:00' for x in sl):
                break
        early = self.book({'serviceIds': [s['id']], 'date': date, 'time': '05:00', 'anyTime': True})
        self.assertEqual(early.status, 200, early.data)
        clash = self.book({'serviceIds': [s['id']], 'date': date, 'time': '05:10', 'anyTime': True})
        self.assertEqual((clash.status, clash.data['error'], clash.data['from']), (409, 'busy_at', '05:00'))
        end = next(x for x in self.day_list(date) if x['id'] == early.data['id'])['end']
        self.assertEqual(self.book({'serviceIds': [s['id']], 'date': date, 'time': end, 'anyTime': True}).status, 200)
        online = next(x for x in self.get(f"/api/masters/{self.mid}/slots?date={date}&service={s['id']}", self.client_tok).data['slots'] if x['free'])
        ob = self.post('/api/bookings', {'masterId': self.mid, 'serviceId': s['id'], 'date': date, 'time': online['time']}, self.client_tok)
        self.assertEqual(ob.status, 200, ob.data)
        over = self.book({'serviceIds': [s['id']], 'date': date, 'time': online['time'], 'anyTime': True})
        self.assertEqual((over.status, over.data['error']), (409, 'busy_at'))
        self.assertEqual(self.book({'serviceIds': [s['id']], 'date': date, 'time': '23:50', 'anyTime': True}).data['error'], 'past_midnight')
        self.assertEqual(self.book({'serviceIds': [s['id']], 'date': add_days(self.today, -1), 'time': '12:00', 'anyTime': True}).data['error'], 'bad_date')

    def step_03_walk_in_and_pay(self):
        """Пришёл сейчас и оплата: сумму можно изменить, оплаченную запись нельзя отменить, отчёт считает деньги."""
        s = self.services[0]
        r = self.book({'serviceIds': [s['id']], 'date': self.today, 'time': '00:05', 'anyTime': True, 'clientName': 'Пришёл сам', 'clientPhone': ''})
        self.assertEqual(r.status, 200, r.data)
        bid = r.data['id']

        def pay(body, tok=None, id_=bid):
            return self.post(f'/api/bookings/{id_}/pay', body, tok or self.timur)

        fut = self.book({'serviceIds': [s['id']], 'date': add_days(self.today, 20), 'time': '03:00', 'anyTime': True})
        self.assertEqual(pay({'amount': 100, 'method': 'cash'}, id_=fut.data['id']).data['error'], 'cannot_pay_future')
        self.assertEqual(pay({'amount': -5, 'method': 'cash'}).data['error'], 'bad_amount')
        self.assertEqual(pay({'amount': 100, 'method': 'bitcoin'}).data['error'], 'bad_pay_method')
        self.assertEqual(pay({'amount': 100, 'method': 'cash'}, self.aziza).status, 403)
        self.assertEqual(pay({'amount': 100, 'method': 'cash'}, self.client_tok).status, 403)

        amount = s['price'] - 500  # скидка
        self.assertEqual(pay({'amount': amount, 'method': 'kaspi'}).status, 200)
        row = next(x for x in self.day_list(self.today) if x['id'] == bid)
        self.assertEqual((row['paid_amount'], row['pay_method'], row['raw_status'], row['can_cancel']), (amount, 'kaspi', 'done', False))
        self.assertEqual(self.post(f'/api/bookings/{bid}/cancel', {'reason': 'x'}, self.timur).data['error'], 'is_paid')
        self.assertEqual(self.post(f'/api/bookings/{bid}/status', {'status': 'no_show'}, self.timur).data['error'], 'is_paid')

        cash = self.get(f'/api/manage/cash?master={self.mid}&period={self.today}', self.timur).data
        self.assertEqual((cash['total'], cash['methods']['kaspi'], cash['paid_count']), (amount, amount, 1))
        self.assertEqual(self.get('/api/manage/cash?master=all&period=week', self.salon).status, 200)
        self.assertEqual(self.get(f'/api/manage/cash?master={self.mid}&period=week', self.salon).status, 404)

        self.assertEqual(self.delete(f'/api/bookings/{bid}/pay', self.timur).status, 200)
        self.assertEqual(self.get(f'/api/manage/cash?master={self.mid}&period={self.today}', self.timur).data['total'], 0)
        self.assertIsNone(next(x for x in self.day_list(self.today) if x['id'] == bid)['paid_amount'])

    def step_04_own_clients(self):
        """Свои клиенты: онлайн и из кассы, поиск по номеру, без чужих мастеров."""
        clients = self.get(f'/api/manage/clients?master={self.mid}', self.timur).data['clients']
        self.assertGreaterEqual(len(clients), 3)
        guest = next(c for c in clients if c['phone'] == '77017778899')
        self.assertEqual(guest['name'], 'Касса Тест')
        self.assertTrue(guest['next'], 'видна следующая запись')
        regular = next(c for c in clients if c['phone'] == '77011111111')
        self.assertGreaterEqual(regular['visits'], 1)
        found = self.get(f'/api/manage/clients?master={self.mid}&q=7778', self.timur).data['clients']
        self.assertEqual([c['phone'] for c in found], ['77017778899'])
        other = self.get('/api/manage/clients?master=all', self.aziza).data['clients']
        self.assertFalse(any(c['phone'] == '77017778899' for c in other))
        self.assertEqual(self.get(f'/api/manage/clients?master={self.mid}', self.aziza).status, 404)
        self.assertEqual(self.get(f'/api/manage/clients?master={self.mid}', self.client_tok).status, 403)
