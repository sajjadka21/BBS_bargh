@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ===================================================
echo   تمدید خودکار توکن برق‌من (Bargheman JWT Renewal)
echo ===================================================
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File ".\run_bargheman_bootstrap.ps1"
if errorlevel 1 (
  echo.
  echo [ERROR] تمدید توکن ناموفق بود.
  pause
  exit /b 1
)
echo.
echo در حال اجرای تست زنده برای تأیید توکن جدید...
gh workflow run bargheman-special.yml
echo.
echo همه چیز با موفقیت انجام شد. می‌توانید پنجره را ببندید.
pause
