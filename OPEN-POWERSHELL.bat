@echo off
cd /d "%~dp0"
start "BONSU Project PowerShell" powershell.exe -NoExit -Command "Set-Location -LiteralPath '%~dp0'"
exit
