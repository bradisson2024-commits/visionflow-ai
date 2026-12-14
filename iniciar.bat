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

set PORT=3210
for /f "tokens=2 delims==" %%a in ('findstr /b "PORT=" .env') do set PORT=%%a

echo.
rem Si quedo abierta una version anterior del programa en ese puerto, se cierra
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /R /C:":%PORT% .*LISTENING"') do taskkill /F /PID %%p >nul 2>&1
echo Arrancando VisionFlow en http://localhost:%PORT%
echo Para cerrar el programa, cierre esta ventana.
rem Abre el navegador cuando el programa ya esta listo (espera 5 segundos)
start "" /min cmd /c "timeout /t 5 /nobreak >nul & start http://localhost:%PORT%"
call npm start
pause
