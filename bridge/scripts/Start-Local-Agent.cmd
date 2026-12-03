@echo off
setlocal
title ANCO Local Agent

set "BRIDGE_DIR=D:\HeThongs\local-agent"
set "TASK_NAME=ANCO Persistent Local Agent"
set "FALLBACK=%BRIDGE_DIR%\scripts\Start-Persistent-Agent.ps1"

echo ============================================================
echo  ANCO Local Agent - Persistent Issue Channel + Existing Chrome
echo ============================================================
echo.

rem The persistent Agent owns relay port 17761 itself. Stop only the legacy
rem standalone Browser Host, never Chrome.
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ps=Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*D:\HeThongs\local-agent\local-runtime\browser-host.mjs*' }; foreach($p in $ps){Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue}"
timeout /t 1 /nobreak >nul

rem Check the exact Node PID written by the Agent.
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$lock=Join-Path $env:LOCALAPPDATA 'WindowsAIBridge\agent.lock'; if(Test-Path -LiteralPath $lock){try{$j=Get-Content -LiteralPath $lock -Raw ^| ConvertFrom-Json; $p=Get-Process -Id ([int]$j.pid) -ErrorAction Stop; if($p.ProcessName -eq 'node'){Write-Host '[OK] Persistent Local Agent is already running. PID' $p.Id; exit 7}}catch{Remove-Item -LiteralPath $lock -Force -ErrorAction SilentlyContinue}}"
if %ERRORLEVEL% EQU 7 goto :running

rem Preferred path: start the installed Windows Scheduled Task. The task is
rem independent of GitHub Actions and survives closing this CMD window.
schtasks /Query /TN "%TASK_NAME%" >nul 2>&1
if %ERRORLEVEL% EQU 0 (
  echo [START] Windows Scheduled Task: %TASK_NAME%
  schtasks /Run /TN "%TASK_NAME%" >nul
  if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] Khong khoi dong duoc Scheduled Task.
    goto :failed
  )
  timeout /t 3 /nobreak >nul
  goto :verify
)

rem Fallback for a machine that has not received the installer yet.
if not exist "%FALLBACK%" (
  echo [ERROR] Khong tim thay persistent Agent:
  echo         %FALLBACK%
  echo         Hay chay workflow Install ANCO persistent local agent mot lan.
  goto :failed
)
echo [WARN] Scheduled Task chua duoc cai; dang chay foreground fallback.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%FALLBACK%"
exit /b %ERRORLEVEL%

:verify
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$lock=Join-Path $env:LOCALAPPDATA 'WindowsAIBridge\agent.lock'; if(Test-Path -LiteralPath $lock){try{$j=Get-Content -LiteralPath $lock -Raw ^| ConvertFrom-Json; $p=Get-Process -Id ([int]$j.pid) -ErrorAction Stop; if($p.ProcessName -eq 'node'){Write-Host '[OK] Persistent Local Agent started. PID' $p.Id; exit 0}}catch{}}; exit 9"
if %ERRORLEVEL% NEQ 0 goto :failed

:running
echo [OK] GitHub Issue #1 command channel dang san sang.
echo [OK] Chrome relay: persistent Agent quan ly port 17761.
echo [INFO] GitHub Actions runner KHONG nam tren duong thao tac realtime.
echo [INFO] Co the dong cua so CMD nay.
echo.
pause
exit /b 0

:failed
echo.
echo [ERROR] Persistent Local Agent chua san sang.
echo        Xem D:\HeThongs\local-agent\logs\persistent-agent.err.log
echo.
pause
exit /b 1
