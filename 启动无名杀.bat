@echo off
chcp 65001 >nul
title noname
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Please install it from https://nodejs.org/
  pause
  exit /b 1
)
node "%~dp0launcher\server.mjs"
if errorlevel 1 pause
