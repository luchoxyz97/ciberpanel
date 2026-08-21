@echo off
REM ===========================================================================
REM  CIBERCP - disparador de la post-instalacion de la PLANTILLA.
REM
REM  Lo copia el pase `specialize` del autounattend a
REM  C:\Windows\Setup\Scripts\SetupComplete.cmd, y Windows lo ejecuta como
REM  SYSTEM al terminar el setup, antes de cualquier inicio de sesion.
REM
REM  Por que existe teniendo <FirstLogonCommands>: en la rama CLIENTE de Windows
REM  esos comandos NO son confiables. Comprobado el 2026-08-09 en win10ltsc: el
REM  log de OOBE registra `[Shell Unattend] LogonCommands: Set command '...'` y
REM  acto seguido `UserOOBEController::Exit()`, sin ejecutarlo nunca. El sistema
REM  llega al escritorio y setup.ps1 no corrio. Pasa con y sin
REM  SkipMachineOOBE/SkipUserOOBE, asi que no era eso.
REM
REM  Los dos caminos conviven: el que llegue primero hace el trabajo, y setup.ps1
REM  tiene un guardia de reentrada para no correr dos veces.
REM ===========================================================================
setlocal

for %%d in (D E F G H I) do (
  if exist %%d:\payload\CIBERCP_PAYLOAD (
    echo [cibercp] payload en %%d:\payload
    powershell.exe -ExecutionPolicy Bypass -NoProfile -File %%d:\payload\setup.ps1
    goto :fin
  )
)

echo [cibercp] PAYLOAD NO ENCONTRADO
REM Sin payload no hay nada que hacer y la imagen queda a medio armar: se deja la
REM VM encendida para poder diagnosticarla por la consola, igual que setup.ps1.
timeout /t 86400 /nobreak

:fin
endlocal
exit /b 0
