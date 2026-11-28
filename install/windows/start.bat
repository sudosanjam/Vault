@echo off
setlocal
for %%I in ("%~dp0..\..") do set "REPO_ROOT=%%~fI"
cd /d "%REPO_ROOT%"

if exist "%REPO_ROOT%\vault.exe" (
    start "" "%REPO_ROOT%\vault.exe" %*
    exit /b 0
)

if not exist "%REPO_ROOT%\vault-app\backend\venv\Scripts\python.exe" goto :do_setup
if not exist "%REPO_ROOT%\vault-app\frontend\dist\index.html" goto :do_setup

:run_app
start "" "%REPO_ROOT%\vault-app\backend\venv\Scripts\pythonw.exe" "%REPO_ROOT%\vault-app\scripts\tray_app.py" %*
exit /b 0

:do_setup
echo ========================================================
echo [!] Initial setup or build required before launch.
echo     Running one-click environment setup...
echo ========================================================
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%REPO_ROOT%\vault-app\scripts\setup.ps1"
if %ERRORLEVEL% neq 0 (
    echo.
    echo [ERROR] Setup failed with code %ERRORLEVEL%.
    pause
    exit /b %ERRORLEVEL%
)
goto :run_app
