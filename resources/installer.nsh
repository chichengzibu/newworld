!include "${BUILD_RESOURCES_DIR}\installer-common.nsh"

!macro customInstall
  !insertmacro nwEnsureInstallRuntimeAccess
!macroend

; NSIS cannot delete the uninstaller executable while it is running.
; Launch a hidden, bounded cleanup helper only for a real uninstall.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    !insertmacro nwScheduleUninstallCleanup
  ${endif}
!macroend
