@echo off
REM Double-click this file to start LUMS Hub.
cd /d "%~dp0"
if not exist node_modules (
  echo Installing LUMS Hub for the first time, this takes a minute...
  call npm install
)
call npm run build >nul
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
