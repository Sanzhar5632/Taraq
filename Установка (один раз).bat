@echo off
chcp 65001 >nul
title Taraq - установка Django
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Не найден Python. Установите его с сайта https://www.python.org
  echo   ^(при установке поставьте галочку "Add python.exe to PATH"^) и запустите этот файл снова.
  echo.
  pause
  exit /b 1
)
echo.
echo   Устанавливаю Django (нужен интернет, 1-2 минуты)...
echo.
python -m pip install -r requirements.txt
echo.
if errorlevel 1 (
  echo   Не получилось. Проверьте интернет и попробуйте снова.
) else (
  echo   Готово! Теперь запускайте "Taraq — запустить.vbs".
)
echo.
pause
