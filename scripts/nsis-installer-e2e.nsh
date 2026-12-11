; Test-only NSIS launcher for the packaged update drill. The production
; installer is reused unchanged; this file is selected only by the target
; package build so normal releases never contain the drill hook.
!include "${BUILD_RESOURCES_DIR}\installer-common.nsh"

!macro customInstall
  !insertmacro nwEnsureInstallRuntimeAccess
  ${if} ${isUpdated}
    ReadEnvStr $R9 "NW_E2E_INSTALLER_USER_DATA_DIR"
    ${if} $R9 != ""
      StrCpy $R8 "$TEMP\NewWorld-e2e-launch.cmd"
      FileOpen $R7 "$R8" w
      FileWrite $R7 "@echo off$\r$\n"
      FileWrite $R7 'set "NW_E2E=1"$\r$\n'
      FileWrite $R7 'set "NW_SKIP_UPDATE_CHECK=1"$\r$\n'
      FileWrite $R7 'set "NW_SKIP_SPLASH=1"$\r$\n'
      FileWrite $R7 'set "NW_SKIP_UPDATE_DIALOG=1"$\r$\n'
      FileWrite $R7 'start "" "$appExe" --updated --user-data-dir="$R9"$\r$\n'
      FileWrite $R7 'del /f /q "%~f0" >nul 2>&1$\r$\n'
      FileClose $R7
      StrCpy $launchLink "$R8"
    ${endif}
  ${endif}
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    !insertmacro nwScheduleUninstallCleanup
  ${endif}
!macroend
