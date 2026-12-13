@echo off
cd /d "%~dp0"
where npm.cmd >nul 2>nul || (echo Install Node.js and npm first. See docs\installation.md & pause & exit /b 1)
call npm.cmd start
if errorlevel 1 pause
