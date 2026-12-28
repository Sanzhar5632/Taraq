#!/usr/bin/env python
"""Управление Taraq (Django): python manage.py <команда>.

Основные команды:
  serve          — запустить приложение (адрес для телефона пишется при запуске)
  seed_demo      — заполнить пустую базу примерами (для демо-режима)
  import_old_db  — перенести данные из старой версии (data/app.db)
  reset_admin    — сбросить пароль суперадмина
  test booking   — автоматическая проверка
"""
import os
import sys


def main():
    os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'taraq.settings')
    from django.core.management import execute_from_command_line

    execute_from_command_line(sys.argv)


if __name__ == '__main__':
    main()
