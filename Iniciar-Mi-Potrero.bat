@echo off
title Mi Potrero - Bot WhatsApp + Panel Admin
echo ===================================================
echo   Iniciando Mi Potrero (PostgreSQL + Bot + Panel)
echo ===================================================

cd /d "%~dp0"

start "Mi Potrero - PostgreSQL 18" cmd /k "npm run db:local"
timeout /t 3 /nobreak >nul

start "Mi Potrero - Bot WhatsApp + API" cmd /k "npm run dev:server"
start "Mi Potrero - Panel Web" cmd /k "npm run dev:web"

timeout /t 4 /nobreak >nul
start "" "http://localhost:3000/partidos"

echo Listo! Se abrio el panel en http://localhost:3000/partidos
