@echo off
rem Desktop Memo Card launcher
rem ASCII only + CRLF on purpose: cmd.exe parses this file as GBK,
rem so any UTF-8 Chinese here would be mangled into fake commands.

rem Clear inherited ELECTRON_RUN_AS_NODE, otherwise electron runs as plain node
set "ELECTRON_RUN_AS_NODE="

cd /d "%~dp0"

if not exist "node_modules\electron\dist\electron.exe" (
    echo.
    echo   [!] Electron runtime not found in node_modules.
    echo       Run this first:  npm install
    echo.
    pause
    exit /b 1
)

start "" "node_modules\electron\dist\electron.exe" .
