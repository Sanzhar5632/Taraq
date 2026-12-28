"""Суперадмин: поиск, карточки людей, «Рекомендуем», объявление, график активности. На демо-данных."""
from urllib.parse import quote

from booking.management.commands.seed_demo import seed
from booking.util import add_days

from .helpers import ApiTestCase


class DemoTestCase(ApiTestCase):
    """Тесты на демо-данных (как в «Демо-режим.bat»)."""

    @classmethod
    def setUpTestData(cls):
        seed()


class AdminTests(DemoTestCase):
    def setUp(self):
        super().setUp()
        self.admin = self.login('77000000000', 'admin123')

    def test_providers_search(self):
        """Поиск мастеров и салонов: по имени, телефону, городу, мастеру салона."""
        self.assertGreaterEqual(len(self.get('/api/admin/providers', self.admin).data), 3)
        by_name = self.get('/api/admin/providers?q=' + quote('тимур'), self.admin).data
        self.assertEqual(len(by_name), 1)
        self.assertEqual(by_name[0]['name'], 'Тимур')
        by_phone = self.get('/api/admin/providers?q=' + quote('705 123'), self.admin).data
        self.assertTrue(any(x['name'] == 'Тимур' for x in by_phone))
        self.assertEqual(len(self.get('/api/admin/providers?q=zzzz', self.admin).data), 0)
        by_salon_master = self.get('/api/admin/providers?q=' + quote('дильноза'), self.admin).data
        self.assertEqual([x['role'] for x in by_salon_master], ['salon'])
        # Только суперадмин.
        self.assertEqual(self.get('/api/admin/providers?q=a', self.login('77012222222')).status, 403)

    def test_bookings_search(self):
        """Поиск записей и фильтр по датам и статусу."""
        every = self.get('/api/admin/bookings', self.admin).data
        self.assertGreater(len(every), 0)
        b = every[0]
        by_master = self.get('/api/admin/bookings?q=' + quote(b['master_name'].lower()), self.admin).data
        self.assertTrue(by_master and all(x['master_name'] == b['master_name'] or b['master_name'] in x['client_name'] for x in by_master))
        day = self.get(f"/api/admin/bookings?from={b['date']}&to={b['date']}", self.admin).data
        self.assertTrue(day and all(x['date'] == b['date'] for x in day))
        self.assertTrue(all(x['status'] == 'cancelled' for x in self.get('/api/admin/bookings?status=cancelled', self.admin).data))
        self.assertGreaterEqual(len(self.get('/api/admin/bookings?full=1', self.admin).data), len(every))

    def test_client_card(self):
        """Карточка клиента: история, сводка, заметка админа."""
        c = next(x for x in self.get('/api/admin/clients', self.admin).data if x['bookings'] > 0)
        card = self.get(f"/api/admin/user/{c['id']}", self.admin).data
        self.assertEqual(card['user']['id'], c['id'])
        self.assertEqual(len(card['bookings']), c['bookings'])
        self.assertEqual(card['summary']['total'], c['bookings'])
        saved = self.post(f"/api/admin/user/{c['id']}/note", {'note': '  Постоянный клиент  '}, self.admin)
        self.assertEqual(saved.data['admin_note'], 'Постоянный клиент')
        self.assertEqual(self.get(f"/api/admin/user/{c['id']}", self.admin).data['user']['admin_note'], 'Постоянный клиент')
        # По заметке тоже ищется.
        found = self.get('/api/admin/clients?q=' + quote('постоянный'), self.admin).data
        self.assertEqual([x['id'] for x in found], [c['id']])
        # Заметку не видит сам человек.
        me = self.get('/api/me', self.login(c['phone']))
        self.assertNotIn('Постоянный', str(me.data))

    def test_master_card(self):
        """Карточка мастера: записи как мастер, выручка, рейтинг."""
        p = self.get('/api/admin/providers?q=' + quote('тимур'), self.admin).data[0]
        card = self.get(f"/api/admin/user/{p['id']}", self.admin).data
        self.assertEqual(card['user']['role'], 'master')
        self.assertEqual(len(card['masters']), 1)
        self.assertTrue(all(b['master_id'] == card['masters'][0]['id'] for b in card['bookings']))
        self.assertEqual(card['summary']['rating'], 5)
        self.assertEqual(self.get('/api/admin/user/999999', self.admin).status, 404)

    def test_featured(self):
        """«Рекомендуем»: мастер первым на главной и в списке."""
        masters = self.get('/api/masters').data['masters']
        last = masters[-1]
        self.assertIs(last['featured'], False)
        self.assertEqual(self.post(f"/api/admin/masters/{last['id']}/featured", {'on': True}, self.admin).status, 200)
        lst = self.get('/api/masters').data['masters']
        self.assertEqual(lst[0]['id'], last['id'])
        self.assertIs(lst[0]['featured'], True)
        self.assertEqual(self.get('/api/home').data['top'][0]['id'], last['id'])
        self.post(f"/api/admin/masters/{last['id']}/featured", {'on': False}, self.admin)
        self.assertIs(next(m for m in self.get('/api/masters').data['masters'] if m['id'] == last['id'])['featured'], False)

    def test_announcement(self):
        """Объявление на главной: включить, выключить, пустое нельзя."""
        self.assertEqual(self.get('/api/home').data['announcement'], '')
        bad = self.put('/api/admin/settings', {'announce_text': '  ', 'announce_on': True}, self.admin)
        self.assertEqual(bad.status, 400)
        self.assertEqual(bad.data['error'], 'announce_empty')
        ok = self.put('/api/admin/settings', {'announce_text': 'Скидка 20%!', 'announce_on': True}, self.admin)
        self.assertIs(ok.data['announce_on'], True)
        self.assertEqual(self.get('/api/home').data['announcement'], 'Скидка 20%!')
        # Сохранение Google не трогает объявление.
        self.put('/api/admin/settings', {'google_client_id': ''}, self.admin)
        self.assertEqual(self.get('/api/home').data['announcement'], 'Скидка 20%!')
        self.put('/api/admin/settings', {'announce_on': False}, self.admin)
        self.assertEqual(self.get('/api/home').data['announcement'], '')
        self.assertEqual(self.get('/api/admin/settings', self.admin).data['announce_text'], 'Скидка 20%!')

    def test_activity(self):
        """График по дням и что было в выбранный день."""
        a = self.get('/api/admin/activity', self.admin).data
        self.assertEqual(len(a['days']), 30)
        self.assertEqual(a['to'], a['today'])
        self.assertEqual(sum(d['new_clients'] for d in a['days']), a['totals']['new_clients'])
        # Демо-клиенты зарегистрированы сегодня.
        self.assertGreater(a['days'][-1]['new_clients'], 0)
        # Свой период; даты наоборот — тоже работает; больше года — обрезается.
        r = self.get('/api/admin/activity?from=2026-01-10&to=2026-01-01', self.admin).data
        self.assertEqual(r['from'], '2026-01-01')
        self.assertEqual(len(r['days']), 10)
        self.assertEqual(len(self.get('/api/admin/activity?from=2020-01-01&to=2026-01-01', self.admin).data['days']), 366)
        # Записи в периоде попадают на свои дни.
        w = self.get(f"/api/admin/activity?from={a['today']}&to={add_days(a['today'], 14)}", self.admin).data
        d = next(x for x in w['days'] if x['bookings'] > 0)
        detail = self.get('/api/admin/day?date=' + d['date'], self.admin).data
        self.assertEqual(len([b for b in detail['bookings'] if b['status'] not in ('cancelled', 'no_show')]), d['bookings'])
        self.assertGreater(len(self.get('/api/admin/day?date=' + a['today'], self.admin).data['new_users']), 0)
        self.assertEqual(self.get('/api/admin/day?date=bad', self.admin).status, 400)
