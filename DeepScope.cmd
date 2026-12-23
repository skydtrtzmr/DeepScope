@echo off
setlocal
cd /d "%~dp0"
if "%~1"=="" goto start
if /i "%~1"=="status" goto manage
if /i "%~1"=="stop" goto manage
if /i "%~1"=="restart" goto manage
echo Usage: DeepScope.cmd [status^|stop^|restart]
exit /b 2

:manage
set "DEEPSCOPE_ACTION=%~1"
powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop'; $exe=Join-Path $PWD '.venv\Scripts\DeepScope.exe'; $services=@(Get-Process -Name DeepScope -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }); if (!$services.Count) { Write-Host 'DeepScope is not running' }; foreach ($service in $services) { if ($env:DEEPSCOPE_ACTION -eq 'status') { $service | Format-List Id,ProcessName,Path,StartTime } else { $service.Kill(); if (!$service.WaitForExit(10000)) { throw 'DeepScope stop timed out' }; Write-Host 'Stopped DeepScope PID' $service.Id } }"
if errorlevel 1 exit /b 1
if /i not "%~1"=="restart" exit /b 0

:start
if not exist ".venv\Scripts\python.exe" (
    echo Create the .venv environment first. 1>&2
    exit /b 1
)
".venv\Scripts\python.exe" start.py
