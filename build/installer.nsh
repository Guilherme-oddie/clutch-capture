; Keep the current-user installation directory stable across versions.
; electron-builder otherwise uses the npm package name for one-click installs.
!undef APP_FILENAME
!define APP_FILENAME "ClutchCapture"

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.clutchcapture.desktop"
  ${endIf}
!macroend
