@echo off
chcp 65001 >nul
cd /d "%~dp0"
title SpectralMosaic
echo 正在启动 SpectralMosaic：http://127.0.0.1:4173/
echo 请不要直接双击 index.html。
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0serve.ps1"
echo.
echo 服务已停止。
pause
