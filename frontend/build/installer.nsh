; GrocerEase POS — NSIS hooks for electron-builder (installer/README.md, phase D).
;
; The program folder carries the whole shop server in resources\server\ (backend, Node, PostgreSQL, WinSW,
; VC++ runtime, setup\setup.mjs). The setup script does the real work; these hooks only call it.
;
;   install / update      after the files are copied   → setup.mjs install   (database, services, migrations)
;   update (old version)  before old files are removed → stop both services  (they lock node.exe, postgres.exe)
;   uninstall             before files are removed     → setup.mjs uninstall (+ --delete-data if the owner says so)
;
; Data lives in %ProgramData%\GrocerEase and is kept unless the owner ticks "delete".

!macro grocereaseShowSetupError
  ReadEnvStr $R8 ProgramData
  StrCpy $R9 "The shop server could not be set up."
  ClearErrors
  FileOpen $R7 "$R8\GrocerEase\logs\setup-error.txt" r
  ${IfNot} ${Errors}
    FileRead $R7 $R9
    FileClose $R7
  ${EndIf}
  MessageBox MB_OK|MB_ICONSTOP "GrocerEase POS — setup failed:$\r$\n$\r$\n$R9$\r$\nFull log: $R8\GrocerEase\logs\setup.log$\r$\n$\r$\nFix the problem and run this installer again — your data is safe." /SD IDOK
!macroend

; ── After the files are copied (first install and every update) ──
!macro customInstall
  DetailPrint "Setting up the shop server (database, services) — this can take a minute…"
  nsExec::ExecToLog '"$INSTDIR\resources\server\node\node.exe" "$INSTDIR\resources\server\setup\setup.mjs" install --plain'
  Pop $0
  ${If} $0 != 0
    DetailPrint "Shop server setup failed (exit code $0)"
    !insertmacro grocereaseShowSetupError
    SetErrorLevel 1
    Abort "The shop server could not be set up."
  ${EndIf}
  DetailPrint "Shop server ready."
!macroend

; ── Uninstall — and the old version's uninstall during an update ──
; Runs BEFORE the program files are deleted (customUnInstall would run after, when setup.mjs is gone).
; The file removal below is electron-builder's default (uninstaller.nsh), unchanged.
!macro customRemoveFiles
  ${If} ${isUpdated}
    ; An update: the new installer sets everything up again. Only stop the services so the files can be replaced.
    DetailPrint "Stopping the shop server for the update…"
    nsExec::ExecToLog '"$SYSDIR\net.exe" stop GrocerEaseAPI'
    Pop $0
    nsExec::ExecToLog '"$SYSDIR\net.exe" stop GrocerEaseDatabase'
    Pop $0
  ${Else}
    StrCpy $R6 ""
    ${IfNot} ${Silent}
      ReadEnvStr $R8 ProgramData
      MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also DELETE all shop data on this PC?$\r$\n$\r$\nSales, customers, credit, stock, users and backups in$\r$\n$R8\GrocerEase$\r$\n$\r$\nChoose No (recommended) to keep them — installing GrocerEase POS again continues with them." IDNO grocereaseKeepData
      MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "Are you sure? Deleted shop data cannot be recovered (unless you have a backup copy elsewhere)." IDNO grocereaseKeepData
      StrCpy $R6 "--delete-data"
      grocereaseKeepData:
    ${EndIf}
    DetailPrint "Removing the shop server services…"
    nsExec::ExecToLog '"$INSTDIR\resources\server\node\node.exe" "$INSTDIR\resources\server\setup\setup.mjs" uninstall --plain $R6'
    Pop $0
    ${If} $0 != 0
      ; Make sure no service points at deleted files.
      nsExec::ExecToLog '"$SYSDIR\net.exe" stop GrocerEaseAPI'
      Pop $1
      nsExec::ExecToLog '"$SYSDIR\sc.exe" delete GrocerEaseAPI'
      Pop $1
      nsExec::ExecToLog '"$SYSDIR\net.exe" stop GrocerEaseDatabase'
      Pop $1
      nsExec::ExecToLog '"$SYSDIR\sc.exe" delete GrocerEaseDatabase'
      Pop $1
    ${EndIf}
  ${EndIf}

  ; ---- electron-builder's default file removal ----
  ${if} ${isUpdated}
    CreateDirectory "$PLUGINSDIR\old-install"
    Push ""
    Call un.atomicRMDir
    Pop $R0
    ${if} $R0 != 0
      DetailPrint "File is busy, aborting: $R0"
      Push ""
      Call un.restoreFiles
      Pop $R0
      Abort `Can't rename "$INSTDIR" to "$PLUGINSDIR\old-install".`
    ${endif}
  ${endif}
  RMDir /r $INSTDIR
!macroend
