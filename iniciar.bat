@echo off
wscript "%~dp0iniciar-oculto.vbs"
timeout /t 4 /nobreak >nul
start "" http://localhost:3000

