@echo off
cd /d "%~dp0"
start "BONSU Dev Server" powershell.exe -NoExit -ExecutionPolicy Bypass -File "%~dp0RUN-DEV.ps1"
timeout /t 2 /nobreak >nul
start "" http://127.0.0.1:5501/admin.html
exit
