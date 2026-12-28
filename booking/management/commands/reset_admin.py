"""Сброс пароля суперадмина, если он его забыл. Запускается на компьютере, где стоит приложение:
    python manage.py reset_admin
Выдаёт временный пароль; при входе с ним приложение попросит придумать новый.
Вывод в одну строку (его читает «Сброс пароля суперадмина.vbs»):
    OK <телефон> <временный пароль>   — пароль сброшен
    NO_ADMIN                          — суперадмина ещё нет (приложение не настроено)"""
from django.core.management import call_command
from django.core.management.base import BaseCommand

from booking import db
from booking.util import hash_password, temp_password


class Command(BaseCommand):
    help = 'Сбросить пароль суперадмина (выдаёт временный пароль)'

    def handle(self, *args, **options):
        call_command('migrate', verbosity=0, interactive=False)
        admin = db.one("SELECT id, phone FROM users WHERE role = 'admin' ORDER BY id LIMIT 1")
        if not admin:
            self.stdout.write('NO_ADMIN')
            return
        password = temp_password()
        with db.tx():
            db.run('UPDATE users SET pass_hash = ?, must_change_password = 1 WHERE id = ?', hash_password(password), admin['id'])
            db.run('DELETE FROM sessions WHERE user_id = ?', admin['id'])
        self.stdout.write(f"OK {admin['phone']} {password}")
