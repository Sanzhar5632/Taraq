"""Вход в админ-панель Django (/admin): номер телефона и пароль суперадмина Taraq.
Отдельного пароля для админки нет — меняете пароль в приложении, он меняется и здесь."""
from django.contrib.auth.backends import ModelBackend
from django.contrib.auth.models import User

from .models import Account
from .util import check_password, norm_phone


class TaraqAdminBackend(ModelBackend):
    def authenticate(self, request, username=None, password=None, **kwargs):
        phone = norm_phone(username)
        if not phone or password is None:
            return None
        acc = Account.objects.filter(phone=phone, role='admin', status='active').first()
        if not acc or not acc.pass_hash or not check_password(password, acc.pass_hash):
            return None
        user, _ = User.objects.get_or_create(username='taraq-admin-' + phone, defaults={'first_name': acc.name})
        changed = False
        for field, value in (('is_staff', True), ('is_superuser', True), ('is_active', True), ('first_name', acc.name)):
            if getattr(user, field) != value:
                setattr(user, field, value)
                changed = True
        if user.has_usable_password():
            user.set_unusable_password()
            changed = True
        if changed:
            user.save()
        return user
