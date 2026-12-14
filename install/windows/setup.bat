@echo off
setlocal
for %%I in ("%~dp0..\..") do set "REPO_ROOT=%%~fI"
cd /d "%REPO_ROOT%"

:: Unblock downloaded scripts/executables (clears Mark-of-the-Web on fresh ZIP downloads)
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Get-ChildItem -Path '%REPO_ROOT%' -Recurse -Include *.ps1,*.bat,*.exe -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue" >nul 2>&1

if exist "%REPO_ROOT%\setup.exe" (
    "%REPO_ROOT%\setup.exe" %*
    exit /b %ERRORLEVEL%
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%REPO_ROOT%\vault-app\scripts\setup.ps1" %*
set "EXIT_CODE=%ERRORLEVEL%"

if %EXIT_CODE% neq 0 (
    echo.
    echo ========================================================
    echo [ERROR] Vault setup encountered an error ^(Code: %EXIT_CODE%^).
    echo ========================================================
    pause
    exit /b %EXIT_CODE%
) else (
    echo.
    echo ========================================================
    echo [SUCCESS] Vault setup completed successfully!
    echo Double-click vault.exe or install\windows\start.bat to launch Vault.
    echo ========================================================
    pause
)
