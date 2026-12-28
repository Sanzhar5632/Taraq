"""Помощники для автотестов: запросы к API, вход, подмена «текущего времени».

Каждый файл тестов — сценарий из шагов (step_01_..., step_02_...), которые идут по порядку
и продолжают друг друга (как живой человек: зарегистрировался → записался → отменил)."""
import json
import shutil
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from django.test import TestCase, override_settings

from booking import util
from booking.views import account, common

PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='


def ms(iso):
    """Момент времени UTC в миллисекундах: ms('2027-03-01T03:00:00')."""
    return datetime.fromisoformat(iso).replace(tzinfo=timezone.utc).timestamp() * 1000


class Res:
    def __init__(self, status, data, response):
        self.status = status
        self.data = data
        self.response = response

    def __repr__(self):
        return f'<{self.status} {self.data!r}>'


class ApiTestCase(TestCase):
    """База для тестов: своя папка для фото, своё «сейчас» (self.now в миллисекундах или None — настоящее время)."""

    now = None

    @classmethod
    def setUpClass(cls):
        cls._tmp = Path(tempfile.mkdtemp(prefix='taraq-test-'))
        cls._settings = override_settings(UPLOADS_DIR=cls._tmp / 'uploads')
        cls._settings.enable()
        super().setUpClass()

    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        cls._settings.disable()
        shutil.rmtree(cls._tmp, ignore_errors=True)

    def setUp(self):
        common._failures.clear()
        account._tickets.clear()
        util.set_clock(lambda: self.now if self.now is not None else util.time.time() * 1000)

    def tearDown(self):
        util.set_clock(None)

    # ---------- запросы ----------
    def call(self, method, url, body=None, token=None):
        extra = {}
        if token:
            extra['HTTP_AUTHORIZATION'] = 'Bearer ' + token
        if body is not None:
            r = self.client.generic(method, url, json.dumps(body), content_type='application/json', **extra)
        else:
            r = self.client.generic(method, url, **extra)
        data = None
        if r.get('Content-Type', '').startswith('application/json'):
            data = json.loads(r.content)
        return Res(r.status_code, data, r)

    def get(self, url, token=None):
        return self.call('GET', url, None, token)

    def post(self, url, body=None, token=None):
        return self.call('POST', url, {} if body is None else body, token)

    def put(self, url, body=None, token=None):
        return self.call('PUT', url, {} if body is None else body, token)

    def delete(self, url, token=None):
        return self.call('DELETE', url, None, token)

    def fetch(self, url, **headers):
        """Обычный запрос файла (страница, фото). Файл сразу закрывается, как после отправки телефону."""
        r = self.client.get(url, headers=headers)
        if getattr(r, 'streaming', False):
            r.body = b''.join(r.streaming_content)
        else:
            r.body = r.content
        r.close()
        return r

    def login(self, phone, password='123456'):
        r = self.post('/api/login', {'phone': phone, 'password': password})
        self.assertEqual(r.status, 200, r.data)
        return r.data['token']

    def seed_demo(self):
        from booking.management.commands.seed_demo import seed

        seed()

    # ---------- шаги сценария ----------
    def __init_subclass__(cls, **kwargs):
        super().__init_subclass__(**kwargs)
        # Класс с шагами step_... получает один тест, который проходит все шаги по порядку.
        if any(n.startswith('step_') for n in vars(cls)):
            cls.test_scenario = _run_steps


def _run_steps(self):
    for name in sorted(n for n in dir(self) if n.startswith('step_')):
        with self.subTest(step=name):
            getattr(self, name)()


def grid(frm, to, step=15):
    out = []
    m = frm
    while m <= to:
        out.append(f'{m // 60:02d}:{m % 60:02d}')
        m += step
    return out
