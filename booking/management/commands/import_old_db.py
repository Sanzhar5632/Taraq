"""Перенос данных из старой версии Taraq (Node.js, файл data/app.db) в новую базу Django.

    python manage.py import_old_db                 — из data/app.db
    python manage.py import_old_db путь/к/app.db   — из другого файла

Старый файл только читается и не меняется. Фото (data/uploads) остаются на месте — новая версия берёт их оттуда же.
Номера (id) пользователей, мастеров и записей сохраняются, поэтому ссылки и QR-коды продолжают работать."""
import sqlite3
from pathlib import Path

from django.conf import settings
from django.core.management import call_command
from django.core.management.base import BaseCommand, CommandError
from django.db import connection, transaction

# Порядок важен: сначала то, на что ссылаются другие таблицы.
TABLES = [
    'users', 'sessions', 'salons', 'masters', 'services', 'schedule', 'days_off', 'bookings', 'reviews',
    'master_photos', 'favorites', 'client_notes', 'waitlist', 'expenses', 'settings',
]
# В этих таблицах в новой базе появился свой номер строки (id) — старый порядок сохраняем.
NO_ID = {'schedule', 'days_off', 'favorites', 'client_notes'}


class Command(BaseCommand):
    help = 'Перенести данные из старой версии (data/app.db) в новую базу'

    def add_arguments(self, parser):
        parser.add_argument('source', nargs='?', default=None, help='старый файл базы (по умолчанию data/app.db)')

    def handle(self, *args, source=None, **options):
        src = Path(source).resolve() if source else settings.BASE_DIR / 'data' / 'app.db'
        if not src.exists():
            raise CommandError(f'Не найден файл старой базы: {src}')
        if src == Path(settings.DB_FILE).resolve():
            raise CommandError('Старая и новая база — один и тот же файл.')
        call_command('migrate', verbosity=0, interactive=False)
        with connection.cursor() as c:
            c.execute('SELECT COUNT(*) FROM users')
            if c.fetchone()[0] > 0:
                raise CommandError('В новой базе уже есть данные — перенос не нужен (или удалите новую базу и повторите).')

        old = sqlite3.connect(f'file:{src.as_posix()}?mode=ro', uri=True)
        counts = {}
        try:
            with transaction.atomic(), connection.cursor() as c:
                for table in TABLES:
                    if not old.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (table,)).fetchone():
                        continue
                    old_cols = [r[1] for r in old.execute(f'PRAGMA table_info({table})')]
                    c.execute(f'PRAGMA table_info({table})')
                    new_cols = {r[1] for r in c.fetchall()}
                    cols = [x for x in old_cols if x in new_cols and not (table in NO_ID and x == 'id')]
                    names = ', '.join(f'"{x}"' for x in cols)
                    rows = old.execute(f'SELECT {names} FROM {table} ORDER BY rowid').fetchall()
                    if rows:
                        c.executemany(f'INSERT INTO {table} ({names}) VALUES ({", ".join(["%s"] * len(cols))})', rows)
                    counts[table] = len(rows)
        finally:
            old.close()
        self.stdout.write('Перенесено:')
        for table, n in counts.items():
            self.stdout.write(f'  {table}: {n}')
        self.stdout.write(f'Новая база: {settings.DB_FILE}')
