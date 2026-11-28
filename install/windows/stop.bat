@echo off
setlocal
for %%I in ("%~dp0..\..") do set "REPO_ROOT=%%~fI"
cd /d "%REPO_ROOT%"

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%REPO_ROOT%\vault-app\scripts\stop.ps1" %*
ping 127.0.0.1 -n 2 >nul
