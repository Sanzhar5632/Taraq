"""Обслуживание: удаление давно забытых входов и фоновые задачи (резервные копии, чистка входов)."""
import os
import threading

from django.db import connections

from . import conf, db


def cleanup_sessions():
    """Удалить входы, которыми не пользовались дольше conf.SESSION_DAYS дней. Возвращает, сколько удалено."""
    return db.run(
        "DELETE FROM sessions WHERE COALESCE(last_used, created_at) < datetime('now', ?)", f'-{conf.SESSION_DAYS} days',
    ).changes


def _cleanup_loop():
    stop = threading.Event()
    while True:
        try:
            cleanup_sessions()
        except Exception as e:  # чистка не должна останавливать приложение
            print(f'  Не удалось почистить старые входы: {e}', flush=True)
        finally:
            connections.close_all()
        if stop.wait(24 * 3600):
            return


_started = False


def start_background():
    """Резервные копии (раз в сутки, в демо-режиме BACKUPS=0 — нет) и чистка старых входов (при запуске и раз в сутки)."""
    global _started
    if _started:
        return
    _started = True
    from django.conf import settings

    from .backup import schedule_backups

    if os.environ.get('BACKUPS') != '0':
        schedule_backups(settings.DB_FILE, settings.UPLOADS_DIR)
    threading.Thread(target=_cleanup_loop, daemon=True, name='sessions').start()
