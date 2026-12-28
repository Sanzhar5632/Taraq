@echo off
chcp 65001 >nul
title Taraq - запись к мастеру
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
set PYTHONUTF8=1
set OPEN_BROWSER=1
python manage.py serve
pause
