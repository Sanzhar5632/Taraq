"""Вход через Google: проверка «пропуска» (ID token), который выдаёт кнопка Google в браузере.
Проверку делает сам Google (адрес tokeninfo), поэтому компьютеру с приложением нужен интернет."""
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request

from .util import HttpError

ISSUERS = {'accounts.google.com', 'https://accounts.google.com'}
TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo?id_token='


def verify_google_token(credential, client_id):
    """Возвращает {'sub', 'email', 'name'} или выдаёт ошибку."""
    tok = str(credential or '')
    if not tok or len(tok) > 4096:
        raise HttpError(401, 'google_bad_token')
    try:
        with urllib.request.urlopen(TOKENINFO_URL + urllib.parse.quote(tok, safe=''), timeout=10) as res:
            body = res.read()
    except urllib.error.HTTPError:
        raise HttpError(401, 'google_bad_token')
    except (urllib.error.URLError, OSError):
        raise HttpError(502, 'google_unreachable')
    try:
        p = json.loads(body)
    except ValueError:
        p = {}
    try:
        exp = float(p.get('exp')) * 1000
    except (TypeError, ValueError):
        exp = 0
    if p.get('aud') != client_id or p.get('iss') not in ISSUERS or not exp > time.time() * 1000 or not p.get('sub'):
        raise HttpError(401, 'google_bad_token')
    verified = p.get('email_verified') in (True, 'true')
    return {'sub': str(p['sub']), 'email': str(p.get('email') or '') if verified else '', 'name': str(p.get('name') or '')}


def is_google_client_id(s):
    """Похоже ли на Client ID из Google Cloud."""
    return bool(re.fullmatch(r'[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com', s, re.IGNORECASE))
