@echo off
title Work Tracker - Fix Start Menu Shortcut and Auto-Start
cd /d "%~dp0"
if exist "%~dp0fix-shortcuts.ps1" (
  "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0fix-shortcuts.ps1"
) else if exist "%~dp0windows\fix-shortcuts.ps1" (
  "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\fix-shortcuts.ps1"
) else (
  echo Could not find fix-shortcuts.ps1. Keep it next to Fix-WorkTracker-Shortcut.bat.
  pause
  exit /b 1
)
echo.
echo Press any key to close this window...
pause >nul
