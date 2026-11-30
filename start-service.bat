@echo off
set PROJECT=d:\Suchith\Project\5TB NEW
set BACKEND=%PROJECT%\backend
set CLOUDFLARED=%PROJECT%\cloudflared.exe
set LOGFILE=%PROJECT%\tunnel.log

:: 1. Kill any existing instances to avoid port conflicts
taskkill /F /IM node.exe /T >nul 2>&1
taskkill /F /IM cloudflared.exe /T >nul 2>&1
ping 127.0.0.1 -n 3 >nul

:: 2. Start backend server
cd /d "%BACKEND%"
start "MEMOPIX-Backend" /MIN node dist\server.js

:: Wait 8 seconds for backend to fully start (was 4 — was race condition causing tunnel 1033)
ping 127.0.0.1 -n 8 >nul

:: Verify backend is up before starting tunnel
:CHECK_BACKEND
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri 'http://localhost:5000/api/health' -TimeoutSec 3 -ErrorAction Stop; exit 0 } catch { exit 1 }"
if %errorlevel% NEQ 0 (
  ping 127.0.0.1 -n 3 >nul
  goto CHECK_BACKEND
)

:: 3. Start Cloudflare Tunnel (backend confirmed running)
cd /d "%PROJECT%"
del /f /q "%LOGFILE%" >nul 2>&1
start "MEMOPIX-Cloudflare-Tunnel" /MIN cloudflared.exe tunnel --url http://localhost:5000 --no-autoupdate > "%LOGFILE%" 2>&1

:: Wait 15 seconds for tunnel to establish (was 9)
ping 127.0.0.1 -n 15 >nul

:: 4. Extract and register tunnel URL
for /f "usebackq tokens=*" %%u in (`powershell -NoProfile -Command "$m = (Get-Content '%LOGFILE%' -ErrorAction SilentlyContinue) | Select-String -Pattern 'https://[a-zA-Z0-9-]+\.trycloudflare\.com'; if ($m) { $m.Matches[0].Value }"`) do (
  set TUNNEL_URL=%%u
)

if not "%TUNNEL_URL%"=="" (
  powershell -NoProfile -Command "Invoke-RestMethod -Uri 'http://localhost:5000/api/tunnel-url' -Method Post -ContentType 'application/json' -Body (@{tunnelUrl='%TUNNEL_URL%'; secret='memopix-tunnel-secret-2024'} | ConvertTo-Json)" >nul 2>&1
  echo %TUNNEL_URL% > "%PROJECT%\tunnel_url.txt"
  echo [MEMOPIX] Tunnel registered: %TUNNEL_URL%
)
