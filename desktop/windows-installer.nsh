!include "WinVer.nsh"

!macro customInit
  ${IfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "Ri needs 64-bit Windows 10 version 1809 or newer. Check your Windows version in Settings, System, About."
    Abort
  ${EndIf}
  ReadRegStr $R0 HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion" "CurrentBuildNumber"
  ${If} $R0 < 17763
    MessageBox MB_OK|MB_ICONSTOP "Ri needs Windows 10 version 1809 or newer. Update Windows before installing Ri."
    Abort
  ${EndIf}
!macroend

; Ri as one of the browsers Windows offers. Only the person can pick it, in Settings, Apps, Default apps
; (desktop/default-browser.ts opens that page). Per user, as the app is.
; https://learn.microsoft.com/windows/win32/shell/default-programs
!macro customInstall
  WriteRegStr HKCU "Software\Classes\RiURL" "" "Ri link"
  WriteRegStr HKCU "Software\Classes\RiURL" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\RiURL\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr HKCU "Software\Classes\RiURL\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Ri" "" "Ri"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Ri\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Ri\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Ri\Capabilities" "ApplicationName" "Ri"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Ri\Capabilities" "ApplicationDescription" "Your agents, and a browser to use beside them"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Ri\Capabilities" "ApplicationIcon" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Ri\Capabilities\StartMenu" "StartMenuInternet" "Ri"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Ri\Capabilities\URLAssociations" "http" "RiURL"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Ri\Capabilities\URLAssociations" "https" "RiURL"
  WriteRegStr HKCU "Software\RegisteredApplications" "Ri" "Software\Clients\StartMenuInternet\Ri\Capabilities"
  ; SHCNE_ASSOCCHANGED, so Settings lists it without signing out.
  System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
!macroend

; An update uninstalls the old version first. Leaving these alone then keeps the person's choice.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\RegisteredApplications" "Ri"
    DeleteRegKey HKCU "Software\Clients\StartMenuInternet\Ri"
    DeleteRegKey HKCU "Software\Classes\RiURL"
  ${endIf}
!macroend
