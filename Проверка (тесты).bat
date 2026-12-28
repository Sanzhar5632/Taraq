@echo off
chcp 65001 >nul
title Taraq - автоматическая проверка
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
echo   Запускаю автоматическую проверку приложения (около минуты)...
echo   Настоящие данные не затрагиваются: проверка идёт на отдельной временной базе.
echo.
set PYTHONUTF8=1
set TARAQ_TESTING=1
set SECRET_KEY=test
python manage.py test booking
echo.
pause
