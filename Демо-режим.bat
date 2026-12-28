@echo off
chcp 65001 >nul
title Taraq - ДЕМО (примеры, не настоящие данные)
cd /d "%~dp0"
python -c "import django" >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Не найден Python с Django.
  echo   1. Установите Python с сайта https://www.python.org ^(галочка "Add python.exe to PATH"^).
  echo   2. Дважды щёлкните "Установка (один раз).bat".
  echo.
  pause
  exit /b 1
)
echo.
echo   ДЕМО-РЕЖИМ: отдельная база с примерами. Настоящие данные не затрагиваются.
echo.
echo   Вход для проверки (пароль у всех 123456, у админа admin123):
echo     Суперадмин:      +7 700 000 00 00  / admin123
echo     Мастер Тимур:    +7 705 123 45 67  / 123456
echo     Салон "Нур":     +7 702 111 22 33  / 123456
echo     Клиент Айгерим:  +7 701 111 11 11  / 123456
echo.
set PYTHONUTF8=1
set DB_FILE=data\demo\taraq-demo.db
set PORT=3001
set OPEN_BROWSER=1
set BACKUPS=0
python manage.py seed_demo
python manage.py serve
pause
