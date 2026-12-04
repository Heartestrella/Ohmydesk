@echo off
setlocal
cd /d "%~dp0"
if not exist "wallpaper_mypage-companion.exe" (
  echo 找不到 wallpaper_mypage-companion.exe
  pause
  exit /b 1
)
start "" "wallpaper_mypage-companion.exe" -token gh039test -minimized
