@echo off
REM Сборка WC3-Connector-TEST.exe (portable). Запускать из папки connector.
REM Результат: connector\out\WC3-Connector-TEST.exe
REM Адрес сервера по умолчанию зашит в src\main\index.ts (http://185.125.101.19:3001);
REM для другого сервера задайте WC3_SERVER_HTTP_URL / WC3_SERVER_WS_URL перед запуском exe.
setlocal
cd /d "%~dp0"
pushd ..
call npm install --include-workspace-root=false --workspace=connector || goto :fail
popd
call npm run build || goto :fail
call npx electron-builder --win portable || goto :fail
echo.
echo Готово: %cd%\out\WC3-Connector-TEST.exe
exit /b 0
:fail
echo Сборка не удалась.
exit /b 1
