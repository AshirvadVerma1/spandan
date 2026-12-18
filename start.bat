@echo off
setlocal
title Spandan - local dev launcher
cd /d "%~dp0"

REM ---- 1. Node 20+ ---------------------------------------------------------
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Install Node 20+ from https://nodejs.org and run this again.
  pause
  exit /b 1
)
node -e "process.exit(+process.versions.node.split('.')[0]>=20?0:1)"
if errorlevel 1 (
  echo [ERROR] Node 20 or newer is required. You have:
  node -v
  pause
  exit /b 1
)

REM ---- 2. Dependencies (first run only) --------------------------------------
if not exist "node_modules" (
  echo [1/4] Installing dependencies - first run only, this takes a few minutes...
  call npm run install:all
  if errorlevel 1 (
    echo [ERROR] npm install failed.
    pause
    exit /b 1
  )
) else (
  echo [1/4] Dependencies already installed.
)

REM ---- 3. Env files (never overwrites existing ones) --------------------------
echo [2/4] Checking env files...
if not exist "backend\.env" (
  copy /y "backend\.env.example" "backend\.env" >nul
  echo   Created backend\.env from the template.
  echo   Edit MONGODB_URI and JWT_SECRET if needed, then close Notepad to continue.
  start /wait notepad "backend\.env"
)
if not exist "frontend\.env" (
  REM Local dev serves the app at http://localhost:5173/ only when the base path is empty.
  >"frontend\.env" echo VITE_BASE_PATH=
  echo   Created frontend\.env with an empty VITE_BASE_PATH for local development.
)

REM ---- 4. MongoDB reachable? (warning only - you may be using a remote URI) ----
echo [3/4] Checking MongoDB on localhost:27017...
powershell -NoProfile -Command "if((Test-NetConnection -ComputerName localhost -Port 27017 -WarningAction SilentlyContinue).TcpTestSucceeded){exit 0}else{exit 1}" >nul 2>nul
if errorlevel 1 (
  echo   [WARN] Nothing is listening on localhost:27017. Start MongoDB, or ignore this
  echo          if MONGODB_URI in backend\.env points to a remote database.
) else (
  echo   MongoDB is up.
)

REM ---- 5. Run ------------------------------------------------------------------
REM The Vite dev server proxies /api and /socket.io to port 3001, so force the backend onto it
REM (a PORT set in the shell wins over backend\.env, whose template says 7001).
set PORT=3001
echo [4/4] Starting backend on http://localhost:3001 and frontend on http://localhost:5173
echo        Opening the browser in a few seconds. Press Ctrl+C here to stop both.
start "" /min cmd /c "timeout /t 8 >nul & start http://localhost:5173"
call npm run dev

endlocal
