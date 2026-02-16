@echo off
cd /d "%~dp0"
start "BONSU Dev Server" powershell.exe -NoExit -ExecutionPolicy Bypass -File "%~dp0RUN-DEV.ps1"
exit
