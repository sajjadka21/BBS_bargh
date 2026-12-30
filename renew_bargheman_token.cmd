@echo off
cd /d "%~dp0"
echo =========================================================
echo   Bargheman JWT Renewal (GitHub + Arvan VPS auto-sync)
echo =========================================================
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File ".\run_bargheman_bootstrap.ps1"
if errorlevel 1 (
  echo.
  echo [ERROR] Token renewal failed.
  pause
  exit /b 1
)
echo.
echo [OK] Synced to GitHub and Arvan VPS (4x/day cron enabled).
pause
