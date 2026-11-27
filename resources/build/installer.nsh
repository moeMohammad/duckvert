; Included by electron-builder's NSIS script (electron-builder.yml, nsis.include).
; The app writes its right-click entry for the current user; remove it with the app.
!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\*\shell\Duckvert"
!macroend
