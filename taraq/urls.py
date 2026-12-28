"""Главные адреса сайта:
  /api/...     — данные для приложения (booking/urls.py)
  /admin/      — админ-панель Django (вход — номер и пароль суперадмина)
  /uploads/... — фото мастеров и салонов
  всё остальное — само приложение (папка public/)
"""
from django.contrib import admin
from django.contrib.staticfiles.views import serve as static_serve
from django.urls import include, path, re_path

from booking.http import public_file, upload_file


def admin_static(request, path):
    # Оформление админки (CSS, значки) отдаём сами — отдельный веб-сервер не нужен.
    return static_serve(request, path, insecure=True)


urlpatterns = [
    path('api/', include('booking.urls')),
    path('admin/', admin.site.urls),
    re_path(r'^static/(?P<path>.+)$', admin_static),
    re_path(r'^uploads/(?P<path>.*)$', upload_file),
    re_path(r'^(?P<path>.*)$', public_file),
]
