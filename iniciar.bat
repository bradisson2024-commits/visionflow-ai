@echo off
chcp 65001 >nul
title VisionFlow
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo No se encontro Node.js. Instalelo desde https://nodejs.org y vuelva a abrir este archivo.
  start https://nodejs.org
  pause
  exit /b
)

if not exist node_modules (
  echo Instalando el programa por primera vez, espere unos minutos...
  call npm install
)

if not exist .env (
  copy .env.example .env >nul
  echo.
  echo Se abrira el archivo .env: pegue su clave de Gemini despues de GEMINI_API_KEY= y guarde con Ctrl+G.
  notepad .env
)

echo.
echo Abriendo VisionFlow en el navegador. Para cerrar el programa, cierre esta ventana.
start "" http://localhost:3000
call npm start
pause
