@echo off
chcp 65001 >nul
title Taraq - автоматическая проверка
cd /d "%~dp0"
echo.
echo   Запускаю автоматическую проверку приложения...
echo.
node --test tests\
echo.
pause
