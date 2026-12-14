@echo off
chcp 65001 >nul
title Actualizar VisionFlow
cd /d "%~dp0"
echo Descargando la ultima version de VisionFlow...
echo (su archivo .env, sus ebooks en "salida" y node_modules NO se tocan)
powershell -NoProfile -Command "$z=Join-Path $env:TEMP 'vf.zip'; $d=Join-Path $env:TEMP 'vf'; Invoke-WebRequest -UseBasicParsing 'https://github.com/bradisson2024-commits/visionflow-ai/archive/refs/heads/claude/gallant-goldberg-tkl9j6.zip' -OutFile $z; if (Test-Path $d) { Remove-Item $d -Recurse -Force }; Expand-Archive $z $d -Force; $src=(Get-ChildItem $d -Directory)[0].FullName; robocopy $src '%~dp0.' /E /XF .env /XD node_modules salida | Out-Null; Write-Host 'Listo: VisionFlow actualizado.'"
echo.
echo Ahora abra "iniciar" para usar la version nueva.
pause
