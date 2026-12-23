@echo off
rem Subagent Console for Claude - double-click this file to start it.
rem It runs subagent-console.ps1 with Windows PowerShell (built into Windows).
rem Options are passed on, for example:  Start-Subagent-Console.cmd -Port 5000 -NoOpen
rem This file must stay pure ASCII and keep Windows (CRLF) line endings.
setlocal
title Subagent Console for Claude
set "SC_PS1=%~dp0subagent-console.ps1"
if not exist "%SC_PS1%" goto nofiles
set "SC_POWERSHELL=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%SC_POWERSHELL%" set "SC_POWERSHELL=powershell.exe"
rem Started from PowerShell 7, the variable below would point Windows PowerShell to modules it cannot load.
set "PSModulePath="
"%SC_POWERSHELL%" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%SC_PS1%" %*
set "SC_EXIT=%ERRORLEVEL%"
if "%SC_EXIT%"=="0" goto done
echo.
echo Subagent Console for Claude stopped with exit code %SC_EXIT%.
echo.
pause
:done
exit /b %SC_EXIT%

:nofiles
echo.
echo The file subagent-console.ps1 is missing in this folder.
echo Unpack the whole zip file first: Extract All, then try again.
echo.
pause
exit /b 1
