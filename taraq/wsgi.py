"""Точка входа WSGI для сервера в интернете (gunicorn taraq.wsgi, см. deploy/taraq.service).

На домашнем компьютере приложение запускается командой python manage.py serve."""
import os

from django.core.wsgi import get_wsgi_application

os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'taraq.settings')
application = get_wsgi_application()

# Резервные копии и чистка старых входов (на сервере gunicorn работает одним процессом).
if os.environ.get('TARAQ_BACKGROUND') == '1':
    from booking.maintenance import start_background

    start_background()
