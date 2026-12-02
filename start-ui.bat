@echo off
cd /d "%~dp0"
echo Starting Auto-Apply Workbench...
start "Auto-Apply Workbench Server" /min cmd /k "node server/index.js --open"
