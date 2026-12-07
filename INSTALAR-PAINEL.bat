@echo off
setlocal EnableExtensions EnableDelayedExpansion
title Instalador - Painel do Mediador
color 0B

rem Servidor que entrega o painel (o mesmo da carteira). So baixa com uma key valida.
set "SERVIDOR=https://carteiramediador.shardweb.app"
set "PASTA=%USERPROFILE%\PainelMediador"

echo.
echo  =====================================================
echo     PAINEL DO MEDIADOR - instalador
echo  =====================================================
echo.
echo  Isso vai:
echo    1. Instalar Git e Node.js (se ainda nao tiver)
echo    2. Baixar o painel com a sua KEY em %PASTA%
echo    3. Fechar o Discord ^(normal, PTB e Canary^), instalar e abrir
echo.
echo  Aviso: o Vencord e um cliente modificado e vai contra
echo  os Termos do Discord. Use por sua conta.
echo.

rem ---------- key ----------
set "KEY="
set /p "KEY=  Cole a sua key (PM-XXXX-XXXX-XXXX) e tecle Enter: "
if "%KEY%"=="" (
    echo.
    echo  Sem key nao da para baixar. Peca uma key e rode de novo.
    pause
    exit /b 1
)

rem ---------- 1. Git e Node ----------
set "PATH=%PATH%;%ProgramFiles%\Git\cmd;%ProgramFiles%\nodejs"

where git >nul 2>nul
if errorlevel 1 (
    echo.
    echo  [1/5] Instalando Git...
    winget install --id Git.Git -e --silent --accept-package-agreements --accept-source-agreements
    if errorlevel 1 goto sem_winget
) else (
    echo  [1/5] Git ja instalado.
)

where node >nul 2>nul
if errorlevel 1 (
    echo  [1/5] Instalando Node.js...
    winget install --id OpenJS.NodeJS.LTS -e --silent --accept-package-agreements --accept-source-agreements
    if errorlevel 1 goto sem_winget
) else (
    echo  [1/5] Node.js ja instalado.
)

set "PATH=%PATH%;%ProgramFiles%\Git\cmd;%ProgramFiles%\nodejs"
where git >nul 2>nul || goto reabrir
where node >nul 2>nul || goto reabrir

rem ---------- 2. Baixar com a key ----------
echo.
echo  [2/5] Baixando o painel com a sua key...
rem fecha o Discord antes: se estiver aberto, ele trava os arquivos da pasta
taskkill /IM Discord.exe /F >nul 2>nul
taskkill /IM DiscordPTB.exe /F >nul 2>nul
taskkill /IM DiscordCanary.exe /F >nul 2>nul
timeout /t 2 /nobreak >nul
if exist "%PASTA%" rmdir /s /q "%PASTA%"
if exist "%PASTA%" (
    echo  Nao consegui apagar %PASTA%.
    echo  Feche o Explorer ou o terminal que esteja aberto nessa pasta e rode de novo.
    goto erro
)
mkdir "%PASTA%" || goto erro
set "TGZ=%TEMP%\painel.tar.gz"
if exist "%TGZ%" del /q "%TGZ%"
curl -fL --retry 2 -o "%TGZ%" "%SERVIDOR%/plugin/baixar?key=%KEY%"
if errorlevel 1 goto erro_key
rem o arquivo sai do servidor sem pasta por cima: extrai direto
tar -xzf "%TGZ%" -C "%PASTA%" || goto erro
del /q "%TGZ%" >nul 2>nul
cd /d "%PASTA%" || goto erro
rem guarda a key (so neste PC) para o atualizador usar depois
> "%PASTA%\.painel-key" echo %KEY%
attrib +h "%PASTA%\.painel-key" >nul 2>nul
rem o build precisa de um repo git para a versao; cria um local (sem servidor)
git init -q >nul 2>nul
git add -A >nul 2>nul
git -c user.name=painel -c user.email=painel@local commit -qm painel >nul 2>nul

rem ---------- 3. Dependencias ----------
echo.
echo  [3/5] Preparando (pode demorar 1-2 minutos na primeira vez)...
call npx.cmd -y pnpm install --frozen-lockfile || goto erro

rem ---------- 4. Compilar ----------
echo.
echo  [4/5] Compilando...
call npx.cmd -y pnpm build || goto erro

rem ---------- 5. Instalar no Discord ----------
echo.
echo  [5/5] Fechando o Discord e instalando...
taskkill /IM Discord.exe /F >nul 2>nul
taskkill /IM DiscordPTB.exe /F >nul 2>nul
taskkill /IM DiscordCanary.exe /F >nul 2>nul
timeout /t 3 /nobreak >nul
set "ACHOU="
if exist "%LOCALAPPDATA%\Discord\Update.exe" (
    set "ACHOU=1"
    echo    - Discord normal
    call npx.cmd -y pnpm inject -branch stable || call node scripts\runInstaller.mjs -- -repair -branch stable || goto erro
)
if exist "%LOCALAPPDATA%\DiscordPTB\Update.exe" (
    set "ACHOU=1"
    echo    - Discord PTB
    call npx.cmd -y pnpm inject -branch ptb || call node scripts\runInstaller.mjs -- -repair -branch ptb || goto erro
)
if exist "%LOCALAPPDATA%\DiscordCanary\Update.exe" (
    set "ACHOU=1"
    echo    - Discord Canary
    call npx.cmd -y pnpm inject -branch canary || call node scripts\runInstaller.mjs -- -repair -branch canary || goto erro
)
if not defined ACHOU (
    echo  Nao achei o Discord, o PTB nem o Canary instalados neste PC.
    goto erro
)

if exist "%LOCALAPPDATA%\Discord\Update.exe" start "" "%LOCALAPPDATA%\Discord\Update.exe" --processStart Discord.exe
if exist "%LOCALAPPDATA%\DiscordPTB\Update.exe" start "" "%LOCALAPPDATA%\DiscordPTB\Update.exe" --processStart DiscordPTB.exe
if exist "%LOCALAPPDATA%\DiscordCanary\Update.exe" start "" "%LOCALAPPDATA%\DiscordCanary\Update.exe" --processStart DiscordCanary.exe

echo.
echo  =====================================================
echo     PRONTO!
echo  =====================================================
echo.
echo  O Discord vai abrir com o Painel do Mediador.
echo  No Discord, cole a sua key quando pedir.
echo.
echo  Para ATUALIZAR depois, rode o ATUALIZAR-PAINEL.bat.
echo  Para desinstalar: cd "%PASTA%"  e  npx.cmd -y pnpm uninject
echo.
pause
exit /b 0

:sem_winget
echo.
echo  Nao consegui instalar automaticamente (winget nao disponivel).
echo  Instale na mao e rode este arquivo de novo:
echo    Git:     https://git-scm.com/download/win
echo    Node.js: https://nodejs.org  (versao LTS)
echo.
pause
exit /b 1

:reabrir
echo.
echo  Git/Node foram instalados, mas o Windows precisa recarregar.
echo  FECHE esta janela e abra o INSTALAR-PAINEL.bat de novo.
echo.
pause
exit /b 1

:erro_key
echo.
echo  Nao deu para baixar. A key pode estar errada, vencida, ou sem internet.
echo  Confira a key e tente de novo.
echo.
pause
exit /b 1

:erro
echo.
echo  Deu erro em algum passo acima. Tire um print desta janela
echo  e mande para quem te passou o painel.
echo.
pause
exit /b 1
