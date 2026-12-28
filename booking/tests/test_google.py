"""Вход через Google и значки интерфейса. Google подменён: настоящий Google не вызывается."""
import re
from pathlib import Path
from unittest import mock

from django.conf import settings

from booking.google import is_google_client_id
from booking.util import HttpError

from .helpers import ApiTestCase

CLIENT_ID = '1234567890-abcdefghijklmnop.apps.googleusercontent.com'


def fake_verify(credential, client_id):
    """«Пропуск» вида fake:<sub>:<email>:<имя>, действителен только для нашего Client ID."""
    parts = (credential.split(':') + [None] * 4)[:4]
    kind, sub, email, name = parts
    if kind != 'fake' or client_id != CLIENT_ID:
        raise HttpError(401, 'google_bad_token')
    return {'sub': sub, 'email': email, 'name': name}


class GoogleTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        patcher = mock.patch('booking.google.verify_google_token', fake_verify)
        patcher.start()
        self.addCleanup(patcher.stop)

    def g(self, cred):
        return self.post('/api/auth/google', {'credential': cred})

    def test_google_login(self):
        """Настройка, регистрация, вход, привязка."""
        admin = self.post('/api/setup', {'name': 'Админ', 'phone': '77000000000', 'password': 'admin123'}).data['token']
        self.assertEqual(self.get('/api/auth/config').data['google_client_id'], '')
        self.assertEqual(self.g('fake:1:a@b.c:A').data['error'], 'google_off')

        client0 = self.post('/api/register', {'role': 'client', 'name': 'К', 'phone': '77010000000', 'password': 'secret1'}).data['token']
        self.assertEqual(self.put('/api/admin/settings', {'google_client_id': CLIENT_ID}, client0).status, 403)
        self.assertEqual(self.put('/api/admin/settings', {'google_client_id': 'abc'}, admin).data['error'], 'bad_google_client_id')
        self.assertEqual(self.put('/api/admin/settings', {'google_client_id': CLIENT_ID}, admin).data['google_client_id'], CLIENT_ID)
        self.assertEqual(self.get('/api/auth/config').data['google_client_id'], CLIENT_ID)
        self.assertEqual(self.g('bad').status, 401)

        # Новый человек: сначала талон, потом имя и телефон.
        g1 = self.g('fake:g-100:aida@gmail.com:Аида')
        self.assertEqual(g1.status, 200)
        self.assertIs(g1.data['need_signup'], True)
        self.assertEqual(g1.data['name'], 'Аида')
        self.assertNotIn('token', g1.data)
        ticket = g1.data['ticket']

        taken = self.post('/api/auth/google/register', {'ticket': ticket, 'role': 'client', 'name': 'Аида', 'phone': '77010000000'})
        self.assertEqual((taken.status, taken.data['error']), (409, 'phone_taken_google'))
        reg = self.post('/api/auth/google/register', {'ticket': ticket, 'role': 'client', 'name': 'Аида', 'phone': '+7 701 222 33 44'})
        self.assertEqual(reg.status, 200, reg.data)
        u = reg.data['me']['user']
        self.assertEqual((u['google'], u['email'], u['has_password'], u['status']), (True, 'aida@gmail.com', False, 'active'))
        again = self.post('/api/auth/google/register', {'ticket': ticket, 'role': 'client', 'name': 'X', 'phone': '77013334455'})
        self.assertEqual(again.data['error'], 'google_ticket_expired')

        g2 = self.g('fake:g-100:aida@gmail.com:Аида')
        self.assertTrue(g2.data['token'])
        self.assertEqual(g2.data['me']['user']['phone'], '77012223344')
        tok = g2.data['token']
        self.assertEqual(self.post('/api/login', {'phone': '77012223344', 'password': ''}).status, 401)

        self.assertEqual(self.delete('/api/me/google', tok).data['error'], 'set_password_first')
        self.assertEqual(self.post('/api/me/password', {'new': 'newpass1'}, tok).status, 200)
        self.assertIs(self.get('/api/me', tok).data['user']['has_password'], True)
        self.assertEqual(self.post('/api/login', {'phone': '77012223344', 'password': 'newpass1'}).status, 200)
        self.assertEqual(self.post('/api/me/password', {'new': 'other12'}, tok).data['error'], 'wrong_password')

        # Мастер через Google ждёт проверки.
        g3 = self.g('fake:g-200:bek@gmail.com:Бек')
        m = self.post('/api/auth/google/register', {'ticket': g3.data['ticket'], 'role': 'master', 'name': 'Бек', 'phone': '77015556677'})
        self.assertEqual((m.data['me']['user']['role'], m.data['me']['user']['status']), ('master', 'pending'))
        self.assertTrue(m.data['me']['master_id'])

        # Привязка к существующему аккаунту; чужой Google привязать нельзя.
        self.assertEqual(self.post('/api/me/google', {'credential': 'fake:g-100:aida@gmail.com:Аида'}, client0).data['error'], 'google_taken')
        link = self.post('/api/me/google', {'credential': 'fake:g-300:k@gmail.com:К'}, client0)
        self.assertIs(link.data['user']['google'], True)
        self.assertEqual(self.g('fake:g-300:k@gmail.com:К').data['me']['user']['id'], link.data['user']['id'])
        self.assertIs(self.delete('/api/me/google', client0).data['user']['google'], False)
        self.assertIs(self.g('fake:g-300:k@gmail.com:К').data['need_signup'], True)

    def test_client_id_format(self):
        self.assertIs(is_google_client_id(CLIENT_ID), True)
        self.assertIs(is_google_client_id('abc.apps.googleusercontent.com'), False)
        self.assertIs(is_google_client_id(''), False)

    def test_page_security_headers(self):
        """Страница разрешает кнопку Google и не пускает чужие скрипты."""
        res = self.fetch('/')
        csp = res['Content-Security-Policy']
        self.assertRegex(csp, r"script-src 'self' https://accounts\.google\.com/gsi/client;")
        self.assertRegex(csp, r'frame-src https://accounts\.google\.com/gsi/')
        self.assertEqual(res['Referrer-Policy'], 'strict-origin-when-cross-origin')

    def test_icons_exist(self):
        """Все значки, которые использует интерфейс, существуют; эмодзи в интерфейсе нет."""
        js = Path(settings.PUBLIC_DIR) / 'js'
        names = set(re.findall(r"^ {2}(\w+): '", (js / 'icons.js').read_text('utf-8'), re.M))
        used = {'user', 'scissors', 'home'}  # имя выбирается в коде
        emoji = re.compile('[\U0001F300-\U0001FAFF\u2600-\u27BF]')
        for f in [*js.glob('*.js'), *(js / 'pages').glob('*.js')]:
            code = f.read_text('utf-8')
            used |= set(re.findall(r"icon\('(\w+)'", code))
            if f.name != 'i18n.js':
                self.assertIsNone(emoji.search(code), f.name + ' содержит эмодзи')
        self.assertEqual(sorted(used - names), [])
