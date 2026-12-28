"""Подготовка переноса на сервер: папка и zip-архив с кодом приложения, копией базы и фото.

    python manage.py export_bundle [куда положить]

По умолчанию — на Рабочий стол. Сама база не меняется: делается её копия (VACUUM INTO),
целая, даже если приложение сейчас работает. В конце печатается JSON: {folder, zip, database}."""
import json
import shutil
import sqlite3
from pathlib import Path

from django.conf import settings
from django.core.management.base import BaseCommand

from booking.util import now_local

CODE_DIRS = ['booking', 'taraq', 'public', 'deploy']
CODE_FILES = ['manage.py', 'requirements.txt', 'taraq.env.example', 'ИНТЕРНЕТ.md', 'README.md']
SKIP = shutil.ignore_patterns('__pycache__', '*.pyc', 'tests')


class Command(BaseCommand):
    help = 'Сделать архив для переноса Taraq на сервер (код, копия базы, фото)'

    def add_arguments(self, parser):
        parser.add_argument('dest', nargs='?', help='Папка, куда положить архив (по умолчанию — Рабочий стол)')

    def handle(self, *args, dest=None, **options):
        root = Path(settings.BASE_DIR)
        out_root = Path(dest).resolve() if dest else Path.home() / 'Desktop'
        # Имя латиницей: архив без проблем распакуется на сервере Linux.
        name = f"Taraq-server-{now_local()['date']}"
        out = out_root / name
        shutil.rmtree(out, ignore_errors=True)
        out.mkdir(parents=True)

        for d in CODE_DIRS:
            shutil.copytree(root / d, out / d, ignore=SKIP)
        for f in CODE_FILES:
            if (root / f).exists():
                shutil.copy2(root / f, out / f)

        data_out = out / 'data'
        data_out.mkdir()
        db_file = Path(settings.DB_FILE)
        has_db = db_file.exists()
        if has_db:
            con = sqlite3.connect(f'file:{db_file.as_posix()}?mode=ro', uri=True)
            try:
                con.execute('VACUUM INTO ?', (str(data_out / 'taraq.db'),))
            finally:
                con.close()
        uploads = Path(settings.UPLOADS_DIR)
        if uploads.exists():
            shutil.copytree(uploads, data_out / 'uploads')

        base = out_root / name
        zip_file = Path(str(base) + '.zip')
        zip_file.unlink(missing_ok=True)
        try:
            zipped = shutil.make_archive(str(base), 'zip', root_dir=out_root, base_dir=name)
        except OSError:
            zipped = None
        self.stdout.write(json.dumps({'folder': str(out), 'zip': zipped, 'database': has_db}, ensure_ascii=False))
