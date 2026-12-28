"""Переводы: все тексты есть на всех языках, все ошибки сервера переведены."""
import re
from pathlib import Path

from django.conf import settings
from django.test import SimpleTestCase

ROOT = Path(settings.BASE_DIR)
JS = Path(settings.PUBLIC_DIR) / 'js'
LINE = re.compile(r"^  '([a-z_.0-9]+)': '((?:[^'\\]|\\.)*)',\s*$")


def load_dict():
    """Словари ru/kk/uz из public/js/i18n.js (каждый текст — одна строка вида  'ключ': 'текст',)."""
    out, cur = {}, None
    for line in (JS / 'i18n.js').read_text('utf-8').splitlines():
        m = re.match(r'^const (ru|kk|uz) = \{', line)
        if m:
            cur = out.setdefault(m.group(1), {})
        elif line.startswith('};'):
            cur = None
        elif cur is not None:
            m = LINE.match(line)
            if m:
                cur[m.group(1)] = re.sub(r'\\(.)', lambda e: {'n': '\n'}.get(e.group(1), e.group(1)), m.group(2))
            elif line.strip() and not line.strip().startswith('//'):
                raise AssertionError('не удалось разобрать строку i18n.js: ' + line)
    return out


def read_all(folder, ext):
    return '\n'.join(p.read_text('utf-8') for p in sorted(folder.rglob('*' + ext)) if 'tests' not in p.parts)


def placeholders(s):
    return sorted(re.findall(r'\{(\w+)\}', s))


class I18nTests(SimpleTestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.dict = load_dict()
        cls.ru = cls.dict['ru']

    def test_same_keys(self):
        """У всех языков одинаковый набор ключей и плейсхолдеров."""
        self.assertGreater(len(self.ru), 500)
        for code in ('kk', 'uz'):
            d = self.dict[code]
            self.assertEqual([k for k in self.ru if k not in d], [], f'{code}: нет перевода')
            self.assertEqual([k for k in d if k not in self.ru], [], f'{code}: лишние ключи')
            for k, v in self.ru.items():
                self.assertEqual(placeholders(d[k]), placeholders(v), f'{code}: плейсхолдеры в {k}')
                self.assertEqual(len(d[k].split('|')), len(v.split('|')), f'{code}: количество элементов списка в {k}')
                self.assertTrue(d[k].strip(), f'{code}: пустой перевод {k}')

    def test_used_texts_exist(self):
        """Все тексты, которые использует интерфейс, существуют."""
        code = read_all(JS, '.js')
        used = set(re.findall(r"\bt(?:List)?\('([a-z_.0-9]+)'", code))
        dynamic = {
            'booking.cancelled_by_': ['client', 'master', 'admin'],
            'bstatus.': ['active', 'done', 'cancelled', 'no_show'],
            'gender.filter_': ['all', 'men', 'women'],
            'gender.serves_': ['all', 'men', 'women'],
            'role.': ['client', 'master', 'salon', 'admin'],
            'ustatus.': ['active', 'pending', 'rejected', 'blocked'],
        }
        missing = []
        for k in used:
            if k in dynamic:
                missing += [k + s for s in dynamic[k] if k + s not in self.ru]
            elif k not in self.ru:
                missing.append(k)
        self.assertEqual(sorted(missing), [])

    def test_server_errors_translated(self):
        """Каждая ошибка сервера имеет понятный текст."""
        code = read_all(ROOT / 'booking', '.py')
        codes = set()
        for pattern in (r"\bbad\('([a-z_]+)'", r"HttpError\(\d+, '([a-z_]+)'[,)]",
                        r"req_str\([^,]+, '([a-z_]+)'", r"opt_phone\([^,]+, '([a-z_]+)'"):
            codes |= set(re.findall(pattern, code))
        self.assertGreater(len(codes), 50)
        codes |= {'account_pending', 'account_rejected', 'account_blocked', 'network', 'server_error'}
        technical = {'bad_json', 'method_not_allowed'}  # пользователь их не увидит
        self.assertEqual(sorted(c for c in codes if c not in technical and 'err.' + c not in self.ru), [])
