"""Настройки Django для Taraq.

Правила работы приложения (часовой пояс, шаг записи, лимиты) — в booking/conf.py.
Настройки сервера в интернете можно записать в файл taraq.env (образец: taraq.env.example).
"""
import os
import secrets
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent


def _load_env_file(path):
    """Простые строки KEY=VALUE из taraq.env (переменные окружения важнее файла)."""
    if not path.exists():
        return
    for line in path.read_text(encoding='utf-8').splitlines():
        line = line.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        key, value = line.split('=', 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


# В тестах файл не читается, чтобы они всегда шли одинаково.
if os.environ.get('TARAQ_TESTING') != '1':
    _load_env_file(BASE_DIR / 'taraq.env')

# Файл базы данных. Для демо-режима подставляется другой файл (DB_FILE=data\demo\demo.db).
DB_FILE = Path(os.environ['DB_FILE']).resolve() if os.environ.get('DB_FILE') else BASE_DIR / 'data' / 'taraq.db'
if not DB_FILE.is_absolute():
    DB_FILE = (BASE_DIR / DB_FILE).resolve()
DATA_DIR = DB_FILE.parent
DATA_DIR.mkdir(parents=True, exist_ok=True)
# Фото мастеров и салонов лежат рядом с базой.
UPLOADS_DIR = DATA_DIR / 'uploads'
PUBLIC_DIR = BASE_DIR / 'public'


def _secret_key():
    """Секретный ключ: из окружения, иначе создаётся один раз и хранится в data/ (не в GitHub)."""
    if os.environ.get('SECRET_KEY'):
        return os.environ['SECRET_KEY']
    f = BASE_DIR / 'data' / 'secret_key.txt'
    try:
        return f.read_text(encoding='utf-8').strip()
    except OSError:
        key = secrets.token_urlsafe(50)
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(key, encoding='utf-8')
        return key


SECRET_KEY = _secret_key()
DEBUG = os.environ.get('DJANGO_DEBUG') == '1'
# Телефоны в Wi-Fi заходят по адресу компьютера (192.168.x.x), он меняется — поэтому любой адрес.
ALLOWED_HOSTS = ['*']

PUBLIC_URL = os.environ.get('PUBLIC_URL', '')
if PUBLIC_URL.startswith('https://'):
    CSRF_TRUSTED_ORIGINS = [PUBLIC_URL.rstrip('/')]
    SESSION_COOKIE_SECURE = True
    CSRF_COOKIE_SECURE = True
# За Caddy (TRUST_PROXY=1) сайт открыт по https, хотя до приложения запрос доходит по http.
if os.environ.get('TRUST_PROXY') == '1':
    SECURE_PROXY_SSL_HEADER = ('HTTP_X_FORWARDED_PROTO', 'https')

INSTALLED_APPS = [
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',
    'booking',
]

MIDDLEWARE = [
    'booking.middleware.SecurityHeadersMiddleware',
    'django.contrib.sessions.middleware.SessionMiddleware',
    'django.middleware.csrf.CsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
]

ROOT_URLCONF = 'taraq.urls'
APPEND_SLASH = False

TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',
        'DIRS': [],
        'APP_DIRS': True,
        'OPTIONS': {
            'context_processors': [
                'django.template.context_processors.request',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
            ],
        },
    },
]

WSGI_APPLICATION = 'taraq.wsgi.application'

DATABASES = {
    'default': {
        'ENGINE': 'django.db.backends.sqlite3',
        'NAME': DB_FILE,
        'OPTIONS': {
            # Запись в базу — по очереди: две записи на одно время невозможны.
            'transaction_mode': 'IMMEDIATE',
            'timeout': 20,
            'init_command': 'PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;',
        },
    },
}

# Вход в админку Django (/admin) — номером и паролем суперадмина Taraq.
AUTHENTICATION_BACKENDS = ['booking.auth.TaraqAdminBackend']

LANGUAGE_CODE = 'ru'
TIME_ZONE = 'Asia/Almaty'
USE_I18N = True
USE_TZ = True

STATIC_URL = '/static/'
STATIC_ROOT = BASE_DIR / 'data' / 'static'
DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'

# Фото приходят в запросе целиком (до 2,5 МБ, в base64 — больше), поэтому лимит 4 МБ.
DATA_UPLOAD_MAX_MEMORY_SIZE = 4 * 1024 * 1024

# Запросы в журнал не пишем (только ошибки) — журнал не растёт.
LOGGING = {
    'version': 1,
    'disable_existing_loggers': False,
    'handlers': {'console': {'class': 'logging.StreamHandler'}},
    'loggers': {
        'django.server': {'handlers': ['console'], 'level': 'ERROR', 'propagate': False},
        'django.request': {'handlers': ['console'], 'level': 'ERROR', 'propagate': False},
    },
}
