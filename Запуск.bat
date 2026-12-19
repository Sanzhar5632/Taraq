@echo off
chcp 65001 >nul
title Taraq - запись к мастеру
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Не найден Node.js. Установите его с сайта https://nodejs.org и запустите снова.
  echo.
  pause
  exit /b 1
)
set OPEN_BROWSER=1
node server\index.js
pause
