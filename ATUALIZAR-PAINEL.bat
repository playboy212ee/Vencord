@echo off
setlocal EnableExtensions
title Atualizar - Painel do Mediador
color 0B

set "SERVIDOR=https://carteiramediador.shardweb.app"
set "PASTA=%USERPROFILE%\PainelMediador"

echo.
echo  =====================================================
echo     PAINEL DO MEDIADOR - atualizar
echo  =====================================================
echo.

if not exist "%PASTA%\.painel-key" (
    echo  Nao achei a sua key. Rode o INSTALAR-PAINEL.bat.
    pause
    exit /b 1
)
set /p "KEY=" < "%PASTA%\.painel-key"
if "%KEY%"=="" (
    echo  Key vazia. Rode o INSTALAR-PAINEL.bat de novo.
    pause
    exit /b 1
)

set "PATH=%PATH%;%ProgramFiles%\Git\cmd;%ProgramFiles%\nodejs"

echo  [1/4] Baixando a versao nova com a sua key...
set "TGZ=%TEMP%\painel.tar.gz"
if exist "%TGZ%" del /q "%TGZ%"
curl -fL --retry 2 -o "%TGZ%" "%SERVIDOR%/plugin/baixar?key=%KEY%"
if errorlevel 1 goto erro_key
rem substitui os arquivos do painel (mantem node_modules e a key)
tar -xzf "%TGZ%" -C "%PASTA%" --strip-components=1 || goto erro
del /q "%TGZ%" >nul 2>nul
cd /d "%PASTA%" || goto erro
git init -q >nul 2>nul
git add -A >nul 2>nul
git -c user.name=painel -c user.email=painel@local commit -qm painel >nul 2>nul

echo  [2/4] Preparando...
call npx.cmd -y pnpm install --frozen-lockfile || goto erro

echo  [3/4] Compilando...
call npx.cmd -y pnpm build || goto erro

echo  [4/4] Instalando no Discord...
taskkill /IM Discord.exe /F >nul 2>nul
taskkill /IM DiscordPTB.exe /F >nul 2>nul
taskkill /IM DiscordCanary.exe /F >nul 2>nul
timeout /t 3 /nobreak >nul
if exist "%LOCALAPPDATA%\Discord\Update.exe" call npx.cmd -y pnpm inject -branch stable
if exist "%LOCALAPPDATA%\DiscordPTB\Update.exe" call npx.cmd -y pnpm inject -branch ptb
if exist "%LOCALAPPDATA%\DiscordCanary\Update.exe" call npx.cmd -y pnpm inject -branch canary
if exist "%LOCALAPPDATA%\Discord\Update.exe" start "" "%LOCALAPPDATA%\Discord\Update.exe" --processStart Discord.exe
if exist "%LOCALAPPDATA%\DiscordPTB\Update.exe" start "" "%LOCALAPPDATA%\DiscordPTB\Update.exe" --processStart DiscordPTB.exe
if exist "%LOCALAPPDATA%\DiscordCanary\Update.exe" start "" "%LOCALAPPDATA%\DiscordCanary\Update.exe" --processStart DiscordCanary.exe

echo.
echo  Pronto! O Discord vai abrir atualizado.
echo.
pause
exit /b 0

:erro_key
echo.
echo  Nao deu para baixar. A key pode ter vencido, ou sem internet.
echo.
pause
exit /b 1

:erro
echo.
echo  Deu erro. Tire um print e mande para quem te passou o painel.
echo.
pause
exit /b 1
