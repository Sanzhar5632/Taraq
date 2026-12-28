"""Резервные копии: раз в день копия базы в папку backups рядом с базой
(например data/backups/taraq-2026-12-07.db). Хранятся последние conf.BACKUPS_KEEP копий.
Фото (папка uploads) докопируются в backups/uploads — удалённые фото там остаются."""
import re
import shutil
import sqlite3
import threading
from pathlib import Path

from . import conf
from .util import now_local


def backup_dir(db_file):
    return Path(db_file).parent / 'backups'


def backup_now(db_file, uploads_dir=None, keep=None, date=None):
    """Сделать копию за сегодня, если её ещё нет. Возвращает путь к новой копии или None."""
    keep = conf.BACKUPS_KEEP if keep is None else keep
    date = date or now_local()['date']
    db_file = Path(db_file)
    d = backup_dir(db_file)
    d.mkdir(parents=True, exist_ok=True)
    base = db_file.stem
    file = d / f'{base}-{date}.db'
    made = None
    if not file.exists():
        # VACUUM INTO делает целую, согласованную копию даже во время работы приложения.
        tmp = Path(str(file) + '.tmp')
        tmp.unlink(missing_ok=True)
        con = sqlite3.connect(db_file)
        try:
            con.execute('VACUUM INTO ?', (str(tmp),))
        finally:
            con.close()
        tmp.replace(file)
        made = str(file)

    # Фото: копируем те, которых ещё нет в копии.
    if uploads_dir and Path(uploads_dir).exists():
        dst = d / 'uploads'
        dst.mkdir(parents=True, exist_ok=True)
        for f in Path(uploads_dir).iterdir():
            to = dst / f.name
            if f.is_file() and not to.exists():
                shutil.copy2(f, to)

    # Старые копии удаляем, оставляем последние keep.
    pattern = re.compile(re.escape(base) + r'-[0-9]{4}-[0-9]{2}-[0-9]{2}\.db')
    copies = sorted(n.name for n in d.iterdir() if pattern.fullmatch(n.name))
    for old in copies[: max(0, len(copies) - keep)]:
        (d / old).unlink(missing_ok=True)
    return made


def schedule_backups(db_file, uploads_dir):
    """Копия при запуске и затем проверка каждый час (новая копия появится после полуночи)."""
    stop = threading.Event()

    def loop():
        while True:
            try:
                f = backup_now(db_file, uploads_dir)
                if f:
                    print(f'  Резервная копия: {f}', flush=True)
            except Exception as e:  # копия не должна останавливать приложение
                print(f'  Не удалось сделать резервную копию: {e}', flush=True)
            if stop.wait(3600):
                return

    threading.Thread(target=loop, daemon=True, name='backups').start()
    return stop
