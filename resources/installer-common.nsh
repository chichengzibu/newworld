; Shared by the production installer and the isolated update drill.
; Chromium refuses to start when the install directory contains an
; AppContainer-specific ACE but omits ALL APPLICATION PACKAGES. Parent folders
; can carry such ACEs after sandboxed tooling has run, so the app directory must
; always remain readable by packaged processes.
!include "FileFunc.nsh"

!macro nwAbortInstall MESSAGE
  ${If} ${Silent}
    DetailPrint "${MESSAGE}"
    SetErrorLevel 2
  ${Else}
    MessageBox MB_OK|MB_ICONSTOP "${MESSAGE}"
  ${EndIf}
  Quit
!macroend

; The NSIS template extracts the app archive under %TEMP% before copying it to
; $INSTDIR. A full install therefore needs both the temporary extraction tree
; and the final install tree. If the temporary drive fills up, the third-party
; 7z plugin can leave a truncated app.asar yet still let the installer continue.
!macro nwCheckDiskSpace PATH LABEL ID
  ClearErrors
  ${DriveSpace} "${PATH}" "/D=F /S=M" $R1
  ${IfNot} ${Errors}
    IntCmp $R1 900 nw_disk_space_${ID}_ok nw_disk_space_${ID}_low nw_disk_space_${ID}_ok
    nw_disk_space_${ID}_low:
      !insertmacro nwAbortInstall "New World needs at least 900 MB free on ${LABEL}. Free some disk space and run the installer again."
    nw_disk_space_${ID}_ok:
  ${EndIf}
!macroend

!macro customInit
  !insertmacro nwCheckDiskSpace "$TEMP" "the temporary drive" TEMP
  !insertmacro nwCheckDiskSpace "$INSTDIR" "the installation drive" INSTDIR
!macroend

; Validate the complete extraction before copying any file into $INSTDIR.
; Checking the last archive entries catches both missing files and a truncated
; app.asar caused by an exhausted temporary volume.
!macro customFiles_x64
  IfFileExists "$PLUGINSDIR\7z-out\New World.exe" 0 nw_extract_incomplete
  IfFileExists "$PLUGINSDIR\7z-out\resources\app.asar" 0 nw_extract_incomplete
  IfFileExists "$PLUGINSDIR\7z-out\snapshot_blob.bin" 0 nw_extract_incomplete
  IfFileExists "$PLUGINSDIR\7z-out\v8_context_snapshot.bin" 0 nw_extract_incomplete
  IfFileExists "$PLUGINSDIR\7z-out\resources.pak" 0 nw_extract_incomplete
  IfFileExists "$PLUGINSDIR\7z-out\resources\resources\win-job-runner.exe" 0 nw_extract_incomplete
  IfFileExists "$PLUGINSDIR\7z-out\vulkan-1.dll" 0 nw_extract_incomplete
  Goto nw_extract_complete

  nw_extract_incomplete:
    !insertmacro nwAbortInstall "New World could not be fully extracted. Free at least 900 MB on the temporary drive, restart Windows if needed, and run the installer again."

  nw_extract_complete:
!macroend

!macro nwEnsureInstallRuntimeAccess
  IfFileExists "$INSTDIR\New World.exe" 0 nw_install_incomplete
  IfFileExists "$INSTDIR\resources\app.asar" 0 nw_install_incomplete
  IfFileExists "$INSTDIR\snapshot_blob.bin" 0 nw_install_incomplete
  IfFileExists "$INSTDIR\v8_context_snapshot.bin" 0 nw_install_incomplete
  IfFileExists "$INSTDIR\resources.pak" 0 nw_install_incomplete
  IfFileExists "$INSTDIR\resources\resources\win-job-runner.exe" 0 nw_install_incomplete
  IfFileExists "$INSTDIR\vulkan-1.dll" 0 nw_install_incomplete
  Goto nw_install_runtime_ready

  nw_install_incomplete:
    !insertmacro nwAbortInstall "New World installation is incomplete. The application files could not be copied. Free disk space and run the installer again."

  nw_install_runtime_ready:
  Delete "$TEMP\NewWorld-install-acl.log"
  ExecWait '"$SYSDIR\icacls.exe" "$INSTDIR" /grant "*S-1-15-2-1:(OI)(CI)(RX)" /T /C /Q' $0
  IntCmp $0 0 nw_install_acl_ready
  FileOpen $1 "$TEMP\NewWorld-install-acl.log" w
  FileWrite $1 "installDir=$INSTDIR$\r$\n"
  FileWrite $1 "icaclsExit=$0$\r$\n"
  FileClose $1
  Abort "New World could not grant the packaged runtime read access to $INSTDIR"
  nw_install_acl_ready:
!macroend

; NSIS cannot delete the uninstaller executable while it is running. Launch a
; hidden, bounded cleanup helper for both production and update-drill packages.
!macro nwScheduleUninstallCleanup
  ; Remove only New World AppContainer profiles and ACLs recorded by the
  ; helper. User data and documents are deliberately left untouched.
  IfFileExists "$INSTDIR\resources\win-job-runner.exe" 0 nw_appcontainer_cleanup_done
  ExecWait '"$INSTDIR\resources\win-job-runner.exe" --purge-app-containers' $0
  nw_appcontainer_cleanup_done:

  FileOpen $0 "$TEMP\NewWorld-uninstall.cmd" w
  FileWrite $0 "@echo off$\r$\n"
  FileWrite $0 "setlocal$\r$\n"
  FileWrite $0 'cd /d "%TEMP%"$\r$\n'
  FileWrite $0 'set "NW_INSTDIR=%~1"$\r$\n'
  FileWrite $0 "set /a attempts=0$\r$\n"
  FileWrite $0 ":retry$\r$\n"
  FileWrite $0 'del /f /q "%NW_INSTDIR%\${UNINSTALL_FILENAME}" >nul 2>&1$\r$\n'
  FileWrite $0 'if not exist "%NW_INSTDIR%\${UNINSTALL_FILENAME}" goto cleanup$\r$\n'
  FileWrite $0 "set /a attempts+=1$\r$\n"
  FileWrite $0 "if %attempts% GEQ 30 exit /b 1$\r$\n"
  FileWrite $0 "ping 127.0.0.1 -n 2 >nul$\r$\n"
  FileWrite $0 "goto retry$\r$\n"
  FileWrite $0 ":cleanup$\r$\n"
  FileWrite $0 'rmdir /s /q "%NW_INSTDIR%" >nul 2>&1$\r$\n'
  FileWrite $0 'if not exist "%NW_INSTDIR%" goto selfdelete$\r$\n'
  FileWrite $0 "set /a cleanupAttempts+=1$\r$\n"
  FileWrite $0 "if %cleanupAttempts% GEQ 30 exit /b 1$\r$\n"
  FileWrite $0 "ping 127.0.0.1 -n 2 >nul$\r$\n"
  FileWrite $0 "goto cleanup$\r$\n"
  FileWrite $0 ":selfdelete$\r$\n"
  FileWrite $0 'del /f /q "%~f0" >nul 2>&1$\r$\n'
  FileWrite $0 "exit /b 0$\r$\n"
  FileClose $0
  ExecShell "open" "$TEMP\NewWorld-uninstall.cmd" '"$INSTDIR"' SW_HIDE
!macroend
