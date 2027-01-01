@echo off
title Work Tracker Server Client - Fix Shortcuts and Enable Startup
cd /d "%~dp0"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0fix-client-shortcuts.ps1"
echo.
echo Press any key to close...
pause >nul
