@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo =========================================================
echo   تمدید و انتقال خودکار توکن برق‌من (GitHub + سرور آروان)
echo =========================================================
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File ".\run_bargheman_bootstrap.ps1"
if errorlevel 1 (
  echo.
  echo [ERROR] تمدید توکن ناموفق بود.
  pause
  exit /b 1
)
echo.
echo همه چیز روی GitHub و سرور آروان (cron چهار نوبت در روز) فعال شد!
pause
