"""Главная, избранное, «записаться снова», значки для телефона — на демо-данных."""
import json

from .helpers import PNG_1PX
from .test_admin import DemoTestCase


class HomeTests(DemoTestCase):
    def test_home(self):
        """Лучшие мастера, счётчики, фото работ."""
        r = self.get('/api/home')
        self.assertEqual(r.status, 200)
        self.assertGreaterEqual(len(r.data['top']), 3)
        self.assertGreaterEqual(r.data['counts']['masters'], 3)
        rated = [m for m in r.data['top'] if m['reviews']]
        for a, b in zip(rated, rated[1:]):
            self.assertGreaterEqual(a['rating'], b['rating'])
        self.assertIsInstance(r.data['free_today'], list)
        for m in r.data['free_today']:
            self.assertEqual(m['next_free']['date'], r.data['today'])
        # Телефоны мастеров на главной не показываются.
        self.assertNotIn('7705', json.dumps(r.data))

        timur = self.login('77051234567')
        mid = next(m for m in r.data['top'] if m['name'] == 'Тимур')['id']
        self.assertEqual(self.post(f'/api/manage/masters/{mid}/gallery', {'dataUrl': 'data:image/png;base64,' + PNG_1PX}, timur).status, 200)
        w = self.get('/api/home').data['works'][0]
        self.assertEqual((w['master_id'], w['master_name']), (mid, 'Тимур'))

    def test_favorites(self):
        """Добавить, убрать, перенести после входа, фильтр списка."""
        client = self.login('77012222222')
        self.assertEqual(self.get('/api/favorites').status, 401)
        a, b, c = self.get('/api/masters').data['masters'][:3]
        self.assertEqual(self.post(f"/api/favorites/{a['id']}", {}, client).data['ids'], [a['id']])
        self.assertEqual(sorted(self.post(f"/api/favorites/{b['id']}", {'on': True}, client).data['ids']), sorted([a['id'], b['id']]))
        self.assertEqual(self.post(f"/api/favorites/{a['id']}", {'on': False}, client).data['ids'], [b['id']])
        merged = self.post('/api/favorites-merge', {'ids': [c['id'], b['id'], 'x', -1, 999999]}, client).data['ids']
        self.assertEqual(sorted(merged), sorted([b['id'], c['id']]))
        lst = [m['id'] for m in self.get('/api/masters?ids=' + ','.join(map(str, merged))).data['masters']]
        self.assertEqual(sorted(lst), sorted(merged))
        self.assertEqual(len(self.get('/api/masters?ids=').data['masters']), 0)

    def test_my_bookings_have_service(self):
        """У записей есть услуга — для «Записаться снова»."""
        r = self.get('/api/my/bookings', self.login('77012222222'))
        self.assertGreater(len(r.data['bookings']), 0)
        for b in r.data['bookings']:
            self.assertIsInstance(b['service_id'], int)

    def test_phone_icons(self):
        """Значки приложения для телефона на месте."""
        man = json.loads(self.fetch('/manifest.webmanifest').body)
        for ic in man['icons']:
            self.assertEqual(self.fetch(ic['src']).status_code, 200, ic['src'])
        self.assertEqual(self.fetch('/icon-180.png').status_code, 200)
