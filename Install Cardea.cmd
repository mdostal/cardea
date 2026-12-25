@echo off
cd /d "%~dp0" || exit /b 1
wsl.exe -d Ubuntu -- bash "Install Cardea.command"
if errorlevel 1 (
  echo Check that Ubuntu is installed and you have opened it once to finish setup.
  pause
  exit /b 1
)
