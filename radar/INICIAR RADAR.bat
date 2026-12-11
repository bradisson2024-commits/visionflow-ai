@echo off
title Radar Viral
cd /d "%~dp0"
echo.
echo  Encendiendo Radar Viral... NO cierres esta ventana mientras lo uses.
echo.
start "" cmd /c "timeout /t 5 >nul & start http://localhost:8000"
py -3.12 -m uvicorn app:app --port 8000
echo.
echo  El radar se detuvo. Si ves un error arriba, mandale una foto a Claude.
pause
