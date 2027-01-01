@echo off
title Work Tracker v2 - Windows Setup and Updater
cd /d "%~dp0"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1"
if errorlevel 1 (
  echo.
  echo Setup encountered an error. Press any key to close.
  pause >nul
)
