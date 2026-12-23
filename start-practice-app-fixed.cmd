@echo off
cd /d "%~dp0"
@where node >nul 2>nul
@if errorlevel 1 (echo Node.js is missing. Get the LTS version from https://nodejs.org, install it, and start this again. & pause & exit /b 1)
node practice-app\app.mjs --fixed
pause
