@echo off
cd /d "%~dp0"
title Bingo Night - GAME window (keep open)

where node >nul 2>nul
if errorlevel 1 goto nonode

node server.js
pause
exit /b

:nonode
echo Node.js is not installed yet. Install the LTS version from https://nodejs.org and run this again.
pause
