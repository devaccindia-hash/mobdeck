@echo off
rem Double-click to start MobDeck. Plug in your phone any time; the USB link is set up automatically.
title MobDeck
cd /d "%~dp0"
if not exist node_modules (
  echo Installing dependencies...
  call npm install --no-audit --no-fund
)
node server\index.js
pause
