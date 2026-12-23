@echo off
title 대구 도착 알림 챗봇
cd /d "%~dp0"
set "URL=http://localhost:8000"

rem 이미 켜져 있으면 브라우저만 연다.
curl.exe -s -f -m 3 -o nul %URL%/config.js
if not errorlevel 1 (
  start "" %URL%
  exit /b
)

rem 다른 프로그램이 8000번을 쓰고 있으면 알려준다.
netstat -ano | findstr /c:"127.0.0.1:8000 " | findstr LISTENING >nul
if not errorlevel 1 (
  echo 예전에 켠 서버가 아직 남아 있습니다.
  echo "Serving HTTP on..." 이라고 나온 다른 검은 창을 닫고 다시 실행해 주세요.
  pause
  exit /b 1
)

set "PY=python"
if exist ".venv\Scripts\python.exe" set "PY=.venv\Scripts\python.exe"

echo 챗봇을 켰습니다. 잠시 뒤 브라우저가 열립니다.
echo 안 열리면 주소창에 localhost:8000 을 입력하세요.
echo.
echo 이 창을 닫으면 챗봇 화면이 꺼집니다.
echo.
start "" /min cmd /c "ping -n 3 127.0.0.1 >nul & start %URL%"
"%PY%" -m http.server 8000 --bind 127.0.0.1 --directory web
echo.
echo 챗봇 화면이 꺼졌습니다.
pause
