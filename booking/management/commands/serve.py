"""Запуск приложения: python manage.py serve

Окно можно не держать открытым: «Taraq — запустить.vbs» запускает это без чёрного окна."""
import atexit
import os
import subprocess
import sys

from django.conf import settings
from django.core.management import call_command
from django.core.management.base import BaseCommand
from django.core.servers.basehttp import WSGIServer, run
from django.core.wsgi import get_wsgi_application
from django.db import connections

from booking import conf
from booking.maintenance import start_background
from booking.views.common import lan_ips


class QuietServer(WSGIServer):
    """Обычный сервер Django, только без сообщений об оборванных соединениях (телефон ушёл со страницы)."""

    # В Windows иначе второй запуск «займёт» тот же порт вместе с первым.
    allow_reuse_address = sys.platform != 'win32'

    def handle_error(self, request, client_address):
        exc = sys.exc_info()[1]
        if isinstance(exc, (ConnectionError, TimeoutError)):
            return
        super().handle_error(request, client_address)


class Command(BaseCommand):
    help = 'Запустить Taraq (адрес для телефона пишется при запуске)'

    def handle(self, *args, **options):
        for stream in (sys.stdout, sys.stderr):
            try:
                stream.reconfigure(encoding='utf-8')
            except (AttributeError, ValueError):
                pass
        # Новые таблицы и столбцы после обновления приложения создаются сами.
        call_command('migrate', verbosity=0, interactive=False)
        connections.close_all()

        port, host = conf.PORT, conf.HOST
        db_file = settings.DB_FILE
        # Номер процесса в файле рядом с базой: по нему «Taraq — остановить.vbs» находит и останавливает приложение.
        pid_file = settings.DATA_DIR / 'server.pid'

        def remove_pid():
            try:
                if pid_file.read_text().strip() == str(os.getpid()):
                    pid_file.unlink()
            except OSError:
                pass

        def on_bind(server_port):
            nonlocal port
            port = server_port
            pid_file.write_text(str(os.getpid()))
            atexit.register(remove_pid)
            url = f'http://localhost:{port}'
            print('')
            print('  Приложение запущено!')
            print(f'  На этом компьютере:  {url}')
            for ip in lan_ips():
                print(f'  С телефона (та же Wi-Fi сеть):  http://{ip}:{port}')
            print(f'  База данных: {db_file}')
            print(f'  Админ-панель Django:  {url}/admin/')
            print('')
            # Резервные копии базы и чистка старых входов — в фоне.
            start_background()
            if conf.public_url():
                print(f'  Адрес в интернете: {conf.public_url()}')
            print('  Чтобы остановить — закройте это окно (или нажмите Ctrl+C) либо запустите «Taraq — остановить.vbs».')
            print('', flush=True)
            if os.environ.get('OPEN_BROWSER') == '1' and sys.platform == 'win32':
                subprocess.Popen(['cmd', '/c', 'start', '', url], creationflags=0x08000000)

        try:
            run(host, port, get_wsgi_application(), threading=True, on_bind=on_bind, server_cls=QuietServer)
        except OSError as e:
            if getattr(e, 'winerror', None) == 10048 or e.errno in (98, 48, 10048):
                print(f'\n  Порт {port} уже занят. Скорее всего, приложение уже запущено.')
                print(f'  Откройте в браузере: http://localhost:{port}\n', flush=True)
                sys.exit(1)
            raise
        except KeyboardInterrupt:
            pass
