"""Общие помощники: ошибки, время по Шымкенту, проверка данных, пароли."""
import hashlib
import hmac
import math
import os
import re
import secrets
import time
from datetime import date as Date, datetime, timedelta, timezone

from . import conf


class HttpError(Exception):
    """Ошибка, которую увидит приложение: код ответа и короткий код ошибки (тексты — в i18n.js)."""

    def __init__(self, status, code, extra=None):
        super().__init__(code)
        self.status = status
        self.code = code
        self.extra = extra or {}


def bad(code, extra=None):
    return HttpError(400, code, extra)


NAN = float('nan')


def is_nan(v):
    return isinstance(v, float) and v != v


# ---------- Время (всегда по Шымкенту, UTC+5) ----------
_clock = None


def set_clock(fn):
    """Только для тестов: подменить «текущее время» (функция возвращает миллисекунды)."""
    global _clock
    _clock = fn


def now_ms():
    return _clock() if _clock else time.time() * 1000


def now_local():
    d = datetime(1970, 1, 1, tzinfo=timezone.utc) + timedelta(milliseconds=int(now_ms()) + conf.TZ_OFFSET_MIN * 60000)
    return {'date': d.strftime('%Y-%m-%d'), 'minutes': d.hour * 60 + d.minute}


DATE_RE = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}')
TIME_RE = re.compile(r'([01][0-9]|2[0-3]):[0-5][0-9]')


def is_valid_date(s):
    if not isinstance(s, str) or not DATE_RE.fullmatch(s):
        return False
    try:
        Date.fromisoformat(s)
        return True
    except ValueError:
        return False


def is_valid_time(s):
    return isinstance(s, str) and bool(TIME_RE.fullmatch(s))


def to_min(s):
    h, m = s.split(':')
    return int(h) * 60 + int(m)


def from_min(m):
    return f'{m // 60:02d}:{m % 60:02d}'


def weekday_of(d):
    """День недели: 0 = понедельник ... 6 = воскресенье."""
    return Date.fromisoformat(d).weekday()


def add_days(d, n):
    return (Date.fromisoformat(d) + timedelta(days=n)).isoformat()


def days_between(a, b):
    return (Date.fromisoformat(b) - Date.fromisoformat(a)).days


def is_past(d, t, now=None):
    """Наступил ли уже момент d+t (по Шымкенту)."""
    now = now or now_local()
    return d < now['date'] or (d == now['date'] and to_min(t) <= now['minutes'])


def minutes_until(d, t, now=None):
    """Сколько минут осталось до d+t (отрицательное — уже прошло)."""
    now = now or now_local()
    return days_between(now['date'], d) * 1440 + to_min(t) - now['minutes']


# ---------- Значения из запроса ----------
def js_string(v):
    """Текст из любого значения (как его видит браузер): True → 'true', 5.0 → '5'."""
    if v is None:
        return 'null'
    if v is True:
        return 'true'
    if v is False:
        return 'false'
    if isinstance(v, float):
        if v != v:
            return 'NaN'
        if v.is_integer() and abs(v) < 1e21:
            return str(int(v))
        return repr(v)
    if isinstance(v, (int, str)):
        return str(v)
    if isinstance(v, list):
        return ','.join('' if x is None else js_string(x) for x in v)
    if isinstance(v, dict):
        return '[object Object]'
    return str(v)


_NUM_RE = re.compile(r'[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?')


def js_number(v):
    """Число из значения запроса: '12' → 12, '' → 0, 'abc' → NaN."""
    if v is None:
        return NAN
    if isinstance(v, bool):
        return 1 if v else 0
    if isinstance(v, (int, float)):
        return v
    if isinstance(v, list):
        if not v:
            return 0
        return js_number(js_string(v[0])) if len(v) == 1 else NAN
    if not isinstance(v, str):
        return NAN
    s = v.strip()
    if s == '':
        return 0
    if _NUM_RE.fullmatch(s):
        f = float(s)
        return int(f) if f.is_integer() and 'e' not in s.lower() and '.' not in s else f
    m = re.fullmatch(r'0[xX]([0-9a-fA-F]+)|0[oO]([0-7]+)|0[bB]([01]+)', s)
    if m:
        if m.group(1):
            return int(m.group(1), 16)
        if m.group(2):
            return int(m.group(2), 8)
        return int(m.group(3), 2)
    if s in ('Infinity', '+Infinity'):
        return math.inf
    if s == '-Infinity':
        return -math.inf
    return NAN


def to_int(v):
    """Целое число или NaN (с NaN любое сравнение ложно)."""
    n = js_number(v)
    if isinstance(n, int):
        return n
    if isinstance(n, float) and math.isfinite(n) and n.is_integer():
        return int(n)
    return NAN


def pos_int(v):
    """Целое число больше нуля или None."""
    n = to_int(v)
    return n if isinstance(n, int) and n > 0 else None


def norm_phone(value):
    """Приводит номер к виду 77011234567. 8 701... и +7 701... считаются одним номером."""
    d = re.sub(r'[^0-9]', '', '' if value is None else js_string(value))
    if len(d) == 11 and d[0] == '8':
        d = '7' + d[1:]
    if len(d) == 10 and d[0] == '7':
        d = '7' + d
    return d if 10 <= len(d) <= 15 else None


def clean_str(v, max_len=200):
    if v is None:
        return ''
    return js_string(v).strip()[:max_len]


def req_str(v, code, max_len=200):
    s = clean_str(v, max_len)
    if not s:
        raise bad(code)
    return s


def opt_phone(v, code='bad_phone'):
    if v is None or js_string(v).strip() == '':
        return ''
    p = norm_phone(v)
    if not p:
        raise bad(code)
    return p


def safe_url(v):
    s = clean_str(v, 500)
    if not s:
        return ''
    if not re.fullmatch(r'https?://\S+', s, re.IGNORECASE):
        raise bad('bad_url')
    return s


def lower(s):
    """Маленькими буквами — как в браузере (без особых правил для ß и т.п.)."""
    return s.lower()


# ---------- Пароли и сессии ----------
def hash_password(pw):
    salt = os.urandom(16)
    h = hashlib.scrypt(pw.encode('utf-8'), salt=salt, n=16384, r=8, p=1, dklen=64, maxmem=64 * 1024 * 1024)
    return salt.hex() + ':' + h.hex()


def check_password(pw, stored):
    parts = str(stored or '').split(':')
    if len(parts) < 2 or not parts[0] or not parts[1]:
        return False
    try:
        salt = bytes.fromhex(parts[0])
        expected = bytes.fromhex(parts[1])
    except ValueError:
        return False
    h = hashlib.scrypt(js_string(pw).encode('utf-8'), salt=salt, n=16384, r=8, p=1, dklen=64, maxmem=64 * 1024 * 1024)
    return len(expected) == len(h) and hmac.compare_digest(expected, h)


def new_token():
    return secrets.token_hex(32)


def temp_password():
    """Временный пароль из 8 цифр: его легко продиктовать или отправить в WhatsApp."""
    return str(secrets.randbelow(90_000_000) + 10_000_000)
