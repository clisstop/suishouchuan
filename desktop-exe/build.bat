@echo off
cd /d "%~dp0"

set "PS="
if exist "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not defined PS (
  for %%P in (pwsh.exe powershell.exe) do if not defined PS if exist "%%~$PATH:P" set "PS=%%~$PATH:P"
)
if not defined PS (
  echo 找不到 PowerShell，无法编译。
  pause
  exit /b 1
)

"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0build.ps1"
echo.
pause
