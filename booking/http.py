"""Обёртка для адресов /api/...: разбор запроса, проверка входа, ответ в JSON, ошибки.
И раздача файлов приложения (public/) и фото (data/uploads/) — сжато и с меткой версии."""
import gzip
import json
import mimetypes
import re
import threading
import time
import traceback
from datetime import datetime, timezone
from pathlib import Path

from django.conf import settings
from django.core.exceptions import RequestDataTooBig
from django.http import FileResponse, HttpResponse
from django.views.decorators.csrf import csrf_exempt

from . import conf, db
from .util import HttpError


class Ctx:
    """Всё о запросе, что нужно обработчику."""

    def __init__(self, request, params, query, body, token, user, ip):
        self.request = request
        self.params = params
        self.query = query
        self.body = body
        self.token = token
        self.user = user
        self.ip = ip

    def with_query(self, **changes):
        q = dict(self.query)
        q.update(changes)
        return Ctx(self.request, self.params, q, self.body, self.token, self.user, self.ip)


def _plain(v):
    """Для JSON: 5.0 → 5 (как в браузере), NaN → null."""
    if isinstance(v, float):
        if v != v or v in (float('inf'), float('-inf')):
            return None
        return int(v) if v.is_integer() else v
    if isinstance(v, dict):
        return {k: _plain(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_plain(x) for x in v]
    return v


def json_response(status, data):
    body = json.dumps(_plain(data), ensure_ascii=False, separators=(',', ':'))
    res = HttpResponse(body.encode('utf-8'), status=status, content_type='application/json; charset=utf-8')
    res['Cache-Control'] = 'no-store'
    return res


def _read_body(request):
    try:
        raw = request.body
    except RequestDataTooBig:
        raise HttpError(413, 'too_large')
    if len(raw) > 4 * 1024 * 1024:
        raise HttpError(413, 'too_large')
    if not raw:
        return {}
    try:
        v = json.loads(raw.decode('utf-8'))
    except (ValueError, UnicodeDecodeError):
        raise HttpError(400, 'bad_json')
    return v if isinstance(v, dict) else {}


def _session_age_days(used):
    t = datetime.strptime(used, '%Y-%m-%d %H:%M:%S').replace(tzinfo=timezone.utc).timestamp()
    return (time.time() - t) / 86400


def auth_user(request):
    """Кто вошёл: по заголовку «Authorization: Bearer <token>»."""
    m = re.fullmatch(r'Bearer\s+([a-f0-9]{64})', request.headers.get('Authorization', ''), re.IGNORECASE)
    if not m:
        return None, None
    token = m.group(1)
    user = db.one(
        """SELECT u.id, u.phone, u.role, u.name, u.status, u.reject_reason, u.must_change_password,
                  COALESCE(s.last_used, s.created_at) AS session_used
           FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?""",
        token,
    )
    if not user:
        return None, None
    # Отмечаем, что вход живой (не чаще раза в сутки). Слишком давний вход не принимаем.
    age = _session_age_days(user.pop('session_used'))
    if age > conf.SESSION_DAYS:
        db.run('DELETE FROM sessions WHERE token = ?', token)
        return None, None
    if age > 1:
        db.run("UPDATE sessions SET last_used = datetime('now') WHERE token = ?", token)
    return token, user


def client_ip(request):
    """Адрес посетителя. За Caddy/nginx — последний адрес из X-Forwarded-For (его добавил наш прокси)."""
    if conf.TRUST_PROXY:
        xff = [x.strip() for x in request.headers.get('X-Forwarded-For', '').split(',') if x.strip()]
        if xff:
            return xff[-1]
    return request.META.get('REMOTE_ADDR', '')


def api(**handlers):
    """Адрес API: api(GET=функция, POST=функция...). Функция получает Ctx и возвращает данные для JSON."""

    @csrf_exempt
    def view(request, **params):
        try:
            handler = handlers.get(request.method)
            if handler is None:
                raise HttpError(405, 'method_not_allowed')
            body = {} if request.method in ('GET', 'HEAD') else _read_body(request)
            token, user = auth_user(request)
            # Повторяющийся параметр: берём последнее значение (как браузерный URLSearchParams).
            query = {k: request.GET.getlist(k)[-1] for k in request.GET}
            ctx = Ctx(request, params, query, body, token, user, client_ip(request))
            result = handler(ctx)
            return json_response(200, {'ok': True} if result is None else result)
        except HttpError as e:
            return json_response(e.status, {'error': e.code, **e.extra})
        except Exception:
            traceback.print_exc()
            return json_response(500, {'error': 'server_error'})

    return view


@csrf_exempt
def api_not_found(request, rest=''):
    return json_response(404, {'error': 'not_found'})


# ---------- Файлы приложения ----------
# Сжатые копии текстовых файлов (js, css, html…): сжимаем один раз, пока файл не изменился.
GZ_TYPES = {'.html', '.js', '.css', '.json', '.webmanifest', '.svg'}
MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
}
_gz_cache = {}
_gz_lock = threading.Lock()


def _b36(n):
    digits = '0123456789abcdefghijklmnopqrstuvwxyz'
    out = ''
    while True:
        n, r = divmod(n, 36)
        out = digits[r] + out
        if not n:
            return out


def _gzipped(file, tag):
    with _gz_lock:
        hit = _gz_cache.get(file)
        if hit and hit[0] == tag:
            return hit[1]
    body = gzip.compress(Path(file).read_bytes(), compresslevel=9)
    with _gz_lock:
        _gz_cache[file] = (tag, body)
    return body


def _not_found():
    return HttpResponse('Not found', status=404, content_type='text/plain; charset=utf-8')


def serve_file(request, base_dir, rel):
    """Файл из папки. Чтобы на телефоне открывалось быстро:
    - текст отдаём сжатым (gzip) — в 4–5 раз меньше;
    - метка версии (ETag): если файл не менялся, телефон берёт его из своей памяти (ответ 304)."""
    if request.method not in ('GET', 'HEAD'):
        return HttpResponse(status=405)
    base = Path(base_dir).resolve()
    if not rel:
        return _not_found()
    file = (base / rel).resolve()
    if file != base and base not in file.parents:
        return _not_found()
    if not file.is_file():
        return _not_found()
    st = file.stat()
    ext = file.suffix.lower()
    tag = f'W/"{_b36(st.st_size)}-{_b36(int(st.st_mtime * 1000))}"'
    ctype = MIME.get(ext) or mimetypes.guess_type(file.name)[0] or 'application/octet-stream'

    def head(res):
        res['Content-Type'] = ctype
        res['Cache-Control'] = 'no-cache'
        res['ETag'] = tag
        return res

    if request.headers.get('If-None-Match') == tag:
        return head(HttpResponse(status=304))
    if ext in GZ_TYPES and st.st_size > 1024 and re.search(r'\bgzip\b', request.headers.get('Accept-Encoding', '')):
        try:
            body = _gzipped(str(file), tag)
        except OSError:
            body = None
        if body is not None:
            res = head(HttpResponse(body))
            res['Content-Encoding'] = 'gzip'
            res['Vary'] = 'Accept-Encoding'
            res['Content-Length'] = str(len(body))
            return res
    res = head(FileResponse(open(file, 'rb')))
    res['Content-Length'] = str(st.st_size)
    return res


def public_file(request, path=''):
    return serve_file(request, settings.PUBLIC_DIR, path or 'index.html')


def upload_file(request, path=''):
    return serve_file(request, settings.UPLOADS_DIR, path)
