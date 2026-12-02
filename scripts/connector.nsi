Unicode True
!include "MUI2.nsh"
!include "LogicLib.nsh"
Name "Fribench Codex Connector"
OutFile "Fribench-Codex-Connector-x64.exe"
!ifndef VERSION
!define VERSION "0.6.0-fribench.1"
!endif
!ifndef NUMERIC_VERSION
!define NUMERIC_VERSION "0.6.0.5"
!endif
InstallDir "$LOCALAPPDATA\Fribench\CodexConnector\versions\${VERSION}"
RequestExecutionLevel user
SetCompressor /SOLID lzma
BrandingText "Fribench"
SetFont "Microsoft YaHei UI" 9
VIProductVersion "${NUMERIC_VERSION}"
VIAddVersionKey /LANG=2052 "ProductName" "Fribench Codex Connector"
VIAddVersionKey /LANG=2052 "FileDescription" "Fribench Codex Connector 安装程序"
VIAddVersionKey /LANG=2052 "CompanyName" "Fribench"
VIAddVersionKey /LANG=2052 "LegalCopyright" "Fribench contributors"
VIAddVersionKey /LANG=2052 "FileVersion" "${VERSION}"
!define MUI_ICON "assets\connector.ico"
!define MUI_WELCOMEFINISHPAGE_BITMAP "assets\welcome.bmp"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "连接这台电脑"
!define MUI_WELCOMEPAGE_TEXT "从手机访问这台电脑上的编程会话。$\r$\n$\r$\n使用 Codex 时，请打开并登录 Codex Desktop。使用 OpenCode 或 Claude Code 时，请在本机安装对应工具，并按账号已开放的功能接入。$\r$\n$\r$\n登录 Windows 后自动连接。更新保留已有设备身份。"
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_HEADER_TEXT "正在安装 Connector"
!define MUI_PAGE_HEADER_SUBTEXT "安装文件准备完成后，才会安全切换正在运行的版本。"
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "安装完成"
!define MUI_FINISHPAGE_TEXT "打开客户端，点击「登录 Fribench」，在系统浏览器确认这台电脑。$\r$\n$\r$\n已绑定的电脑会沿用原有授权。"
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "打开 Fribench Codex Connector"
!define MUI_FINISHPAGE_RUN_FUNCTION OpenConnector
!insertmacro MUI_PAGE_FINISH
!define MUI_UNCONFIRMPAGE_TEXT_TOP "卸载将移除 Connector 和登录时自启动。你的设备身份、项目和编程工具会话会保留。"
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
Var StageDirectory
Var InstallerMutex

!macro OwnInstallerMutex
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\Fribench-Codex-Installer-Package") p .r0 ?e'
  Pop $1
  StrCpy $InstallerMutex $0
  ${If} $1 == 183
    IfSilent +2
    MessageBox MB_OK|MB_ICONINFORMATION "另一安装程序正在运行，请先完成它。"
    SetErrorLevel 1
    Abort
  ${EndIf}
!macroend
Function .onInit
  !insertmacro OwnInstallerMutex
FunctionEnd
Function un.onInit
  !insertmacro OwnInstallerMutex
  StrCpy $INSTDIR "$LOCALAPPDATA\Fribench\CodexConnector"
FunctionEnd

Function OpenConnector
  Exec '"$SYSDIR\wscript.exe" "$LOCALAPPDATA\Fribench\CodexConnector\settings.vbs"'
FunctionEnd

Function .onGUIEnd
  ${If} $StageDirectory != ""
    RMDir /r "$StageDirectory"
  ${EndIf}
  System::Call 'kernel32::CloseHandle(p $InstallerMutex)'
FunctionEnd

Function .onInstFailed
  ${If} $StageDirectory != ""
    RMDir /r "$StageDirectory"
  ${EndIf}
FunctionEnd

Section
  CreateDirectory "$LOCALAPPDATA\Fribench\CodexConnector\staging"
  GetTempFileName $StageDirectory "$LOCALAPPDATA\Fribench\CodexConnector\staging"
  Delete "$StageDirectory"
  CreateDirectory "$StageDirectory"
  SetOutPath "$StageDirectory\payload"
  File /r "package\*.*"
  ; Release the payload working directory before PowerShell moves it into place.
  SetOutPath "$TEMP"
  DetailPrint "安全切换版本并保留设备设置…"
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$StageDirectory\payload\scripts\install-owner-connector.ps1"'
  Pop $0
  Pop $1
  ${If} $0 != 0
    IfSilent +2
    MessageBox MB_OK|MB_ICONSTOP "安装未完成。$\r$\n$\r$\n$1"
    SetErrorLevel 1
    Abort
  ${EndIf}
  RMDir /r "$StageDirectory"
  StrCpy $StageDirectory ""
  SetRegView 64
  ClearErrors
  WriteUninstaller "$LOCALAPPDATA\Fribench\CodexConnector\uninstall.exe"
  IfErrors registration_failed
  !define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\FribenchCodexConnector"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "Fribench Codex Connector"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "Fribench"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\connector.ico"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$LOCALAPPDATA\Fribench\CodexConnector\uninstall.exe"'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
  IfErrors registration_failed
  Goto registration_done
registration_failed:
  IfSilent +2
  MessageBox MB_OK|MB_ICONEXCLAMATION "Connector 文件已安装，但 Windows 卸载入口注册失败。请重新运行安装包以修复。"
  SetErrorLevel 1
  Abort
registration_done:
SectionEnd

Section "Uninstall"
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "package\scripts\uninstall-owner-connector.ps1"
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$PLUGINSDIR\uninstall-owner-connector.ps1"'
  Pop $0
  Pop $1
  ${If} $0 != 0
    IfSilent +2
    MessageBox MB_OK|MB_ICONINFORMATION "$1"
    SetErrorLevel 1
    Abort
  ${EndIf}
  SetRegView 64
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
