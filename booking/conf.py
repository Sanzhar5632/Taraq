"""Правила работы приложения. Здесь можно менять, как всё устроено."""
import os

from django.conf import settings

# Порт и адрес. 0.0.0.0 — доступно с телефонов в Wi-Fi. На сервере за Caddy: 127.0.0.1.
PORT = int(os.environ.get('PORT') or 3000)
HOST = os.environ.get('HOST') or '0.0.0.0'
# 1 = приложение стоит за Caddy/nginx: настоящий адрес посетителя берём из X-Forwarded-For.
TRUST_PROXY = os.environ.get('TRUST_PROXY') == '1'
# Через сколько дней без входа сессия на устройстве закрывается (нужно войти снова).
SESSION_DAYS = int(os.environ.get('SESSION_DAYS') or 60)

# Часовой пояс Шымкента: UTC+5 (в минутах). Не зависит от времени на компьютере.
TZ_OFFSET_MIN = 300
# Шаг сетки времени для записи (минуты).
SLOT_STEP = 15
# На сколько дней вперёд можно записаться.
BOOKING_DAYS_AHEAD = 30
# Сколько активных (будущих) записей может быть у одного клиента одновременно.
MAX_ACTIVE_BOOKINGS = 3
# За сколько минут до начала клиент ещё может сам отменить запись (0 = до самого начала).
CANCEL_MIN_BEFORE = 0
# Сколько фото работ может загрузить один мастер.
GALLERY_MAX = 12
# Сколько ежедневных резервных копий базы хранить (папка data/backups).
BACKUPS_KEEP = 14


def public_url():
    """Адрес приложения в интернете (например https://taraq.kz). Пусто — адрес в Wi-Fi сети."""
    return settings.PUBLIC_URL
