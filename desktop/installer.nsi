; 幽灵 · AI 管家 Windows 安装器（NSIS 3 / Unicode）
;
; 由 tools/build-win.mjs 调用，通过 /D 传入：
;   APP_VERSION   版本号（来自 package.json）
;   PAYLOAD_DIR   已打包好的安装目录（GhostAssistant.exe + node\ + app\ ...）
;   OUTFILE       输出 setup.exe 路径
;
; 设计取舍：
;   - 安装到 Program Files，卸载信息写入 HKLM（需要管理员权限）；
;   - 数据/令牌/登录态在 %LOCALAPPDATA%\GhostAssistant，卸载默认保留；
;   - 防火墙规则只放行内置 node.exe 的入站，供同一局域网的平板连接。

Unicode true
SetCompressor /SOLID lzma
SetCompressorDictSize 64
XPStyle on
CRCCheck on
RequestExecutionLevel admin

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"
!include "FileFunc.nsh"

!ifndef APP_VERSION
  !define APP_VERSION "0.0.0"
!endif
!ifndef PAYLOAD_DIR
  !error "PAYLOAD_DIR 未定义（应由 tools/build-win.mjs 传入）"
!endif
!ifndef OUTFILE
  !define OUTFILE "ghost-assistant-setup.exe"
!endif
; 品牌图目录：构建脚本会显式传入；手工用 makensis 直接编译时回落到脚本同级 assets
!ifndef ASSETS
  !define ASSETS "${__FILEDIR__}\assets"
!endif

!define APP_NAME "幽灵 · AI 管家"
!define APP_ID "GhostAssistant"
!define APP_EXE "GhostAssistant.exe"
!define SERVICE_EXE "GhostAssistantService.exe"
!define SERVICE_NAME "GhostAssistant"
!define APP_PUBLISHER "Ghost Assistant"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}"
!define RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define FIREWALL_RULE "GhostAssistant"

Name "${APP_NAME} ${APP_VERSION}"
Caption "${APP_NAME} ${APP_VERSION} 安装程序"
BrandingText "${APP_NAME} ${APP_VERSION} · Windows x64"
OutFile "${OUTFILE}"
InstallDir "$PROGRAMFILES64\${APP_ID}"
InstallDirRegKey HKLM "${UNINST_KEY}" "InstallLocation"
VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey "ProductName" "${APP_NAME}"
VIAddVersionKey "FileDescription" "${APP_NAME} 安装程序"
VIAddVersionKey "FileVersion" "${APP_VERSION}"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"
VIAddVersionKey "LegalCopyright" "Copyright © ${APP_PUBLISHER}"

!define MUI_ABORTWARNING
!define MUI_ICON "${ASSETS}\ghost.ico"
!define MUI_UNICON "${ASSETS}\ghost.ico"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_BITMAP "${ASSETS}\header.bmp"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${ASSETS}\welcome.bmp"
!define MUI_WELCOMEPAGE_TITLE "安装 ${APP_NAME}"
!define MUI_WELCOMEPAGE_TEXT "这个安装包会把「幽灵 · AI 管家」装到你的 Windows 电脑上：$\r$\n$\r$\n  · 内置 Node 运行时与本地服务，不需要另外装 Node$\r$\n  · 界面在本机窗口里打开，数据与令牌放在用户目录$\r$\n  · 同一局域网的平板可以连接到这台电脑$\r$\n$\r$\n首次启动会自动生成访问令牌与后台密码，托盘菜单里可随时查看。"
!define MUI_DIRECTORYPAGE_TEXT_TOP "选择安装位置。程序文件会放在这里；对话记录、AstrBot 配置与令牌在用户目录（%LOCALAPPDATA%\GhostAssistant），卸载时默认保留。"
!define MUI_FINISHPAGE_TITLE "${APP_NAME} 安装完成"
!define MUI_FINISHPAGE_TEXT "本机服务会随程序启动。关掉窗口不会退出，服务继续在托盘里运行，平板仍然连着。$\r$\n$\r$\n托盘图标右键可以打开管理后台、复制平板连接地址、查看日志或退出。"
!define MUI_FINISHPAGE_RUN_TEXT "立即启动 ${APP_NAME}"
; 真正执行的是 LaunchApp（走 explorer，保持普通权限）；RUN 只用于让 MUI 显示勾选框
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_FUNCTION "LaunchApp"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"

LangString DESC_SEC_MAIN ${LANG_SIMPCHINESE} "程序本体、内置 Node 运行时与本地服务（必需）。"
LangString DESC_SEC_DESKTOP ${LANG_SIMPCHINESE} "在桌面放一个「${APP_NAME}」快捷方式。"
LangString DESC_SEC_AUTOSTART ${LANG_SIMPCHINESE} "登录 Windows 后自动在托盘启动界面，平板随时能连。"
LangString DESC_SEC_FIREWALL ${LANG_SIMPCHINESE} "为内置 node.exe 添加入站放行规则，平板才能访问 8899 / 8090 / 8091 端口。"
LangString DESC_SEC_SERVICE ${LANG_SIMPCHINESE} "把本机服务注册为 Windows 服务：开机即运行、不依赖用户登录，平板随时能连；托盘程序只作为可选的界面客户端。"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "本安装包只支持 64 位 Windows 10 / 11。"
    Abort
  ${EndIf}
FunctionEnd

; 安装器是提权进程，直接 Exec 会把应用也拉成管理员。
; 交给已经在以普通权限运行的 explorer.exe 去启动，应用保持 asInvoker。
Function LaunchApp
  Exec '"$WINDIR\explorer.exe" "$INSTDIR\${APP_EXE}"'
FunctionEnd

Section "程序文件（必需）" SEC_MAIN
  SectionIn RO
  SetRegView 64
  SetOutPath "$INSTDIR"
  SetOverwrite on

  ; 覆盖安装：先让旧的服务/托盘退出，避免 node.exe、WebView2 DLL 被占用
  nsExec::ExecToLog 'sc.exe stop ${SERVICE_NAME}'
  Sleep 2500
  ${If} ${FileExists} "$INSTDIR\${APP_EXE}"
    DetailPrint "正在关闭已运行的 ${APP_NAME}…"
    ExecWait '"$INSTDIR\${APP_EXE}" --quit'
    Sleep 1200
  ${EndIf}
  ; 其它目录（用户自选安装位置）里的旧实例也可能占着端口，一并结束
  nsExec::ExecToLog 'taskkill /IM ${APP_EXE} /F'
  Sleep 800

  File /r "${PAYLOAD_DIR}\*.*"

  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; 安装清单：出问题时一眼能看出装的是哪个版本
  FileOpen $0 "$INSTDIR\install-info.txt" w
  FileWrite $0 "name=${APP_NAME}$\r$\n"
  FileWrite $0 "version=${APP_VERSION}$\r$\n"
  FileWrite $0 "arch=x64$\r$\n"
  FileWrite $0 "installed=$INSTDIR$\r$\n"
  FileWrite $0 "data=$LOCALAPPDATA\GhostAssistant$\r$\n"
  FileClose $0

  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKLM "${UNINST_KEY}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE},0"
  WriteRegStr HKLM "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINST_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKLM "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoRepair" 1
  WriteRegDWORD HKLM "${UNINST_KEY}" "EstimatedSize" "$0"

  ; 开始菜单：程序 + 卸载入口
  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortCut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortCut "$SMPROGRAMS\${APP_NAME}\卸载 ${APP_NAME}.lnk" "$INSTDIR\uninstall.exe" "" "$INSTDIR\uninstall.exe" 0
SectionEnd

Section "桌面快捷方式" SEC_DESKTOP
  CreateShortCut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
SectionEnd

Section "登录后自动启动（托盘）" SEC_AUTOSTART
  WriteRegStr HKCU "${RUN_KEY}" "${APP_ID}" '"$INSTDIR\${APP_EXE}" --tray'
SectionEnd

Section "防火墙放行（平板连接）" SEC_FIREWALL
  DetailPrint "添加 Windows 防火墙规则…"
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="${FIREWALL_RULE}"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="${FIREWALL_RULE}" dir=in action=allow program="$INSTDIR\node\node.exe" enable=yes profile=any description="${APP_NAME}：平板与局域网后台接入"'
  Pop $0
SectionEnd

Section "作为 Windows 服务常驻（推荐）" SEC_SERVICE
  SetRegView 64
  DetailPrint "注册 Windows 服务 ${SERVICE_NAME}…"

  ; 覆盖安装：先停旧服务、删旧定义，保证 binPath 与安装目录一致
  nsExec::ExecToLog 'sc.exe stop ${SERVICE_NAME}'
  Sleep 1500
  nsExec::ExecToLog 'sc.exe delete ${SERVICE_NAME}'
  Sleep 1200

  ; 注意 binPath 需要把带空格的路径连同引号一起写进注册表：命令行里就是 "\"C:\...\exe\""
  nsExec::ExecToLog 'sc.exe create ${SERVICE_NAME} binPath= "\"$INSTDIR\${SERVICE_EXE}\"" start= auto obj= LocalSystem DisplayName= "${APP_NAME}"'
  nsExec::ExecToLog 'sc.exe description ${SERVICE_NAME} "${APP_NAME} 本机服务：平板 WebSocket 8899 / 后台 8090 / 市场 8091 / 界面 8099"'
  ; 崩溃后自动重启（5s / 10s / 30s），避免家里断电恢复后服务不见了
  nsExec::ExecToLog 'sc.exe failure ${SERVICE_NAME} reset= 86400 actions= restart/5000/restart/10000/restart/30000'
  nsExec::ExecToLog 'sc.exe start ${SERVICE_NAME}'
  Sleep 2500
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_MAIN} $(DESC_SEC_MAIN)
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_DESKTOP} $(DESC_SEC_DESKTOP)
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_AUTOSTART} $(DESC_SEC_AUTOSTART)
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_FIREWALL} $(DESC_SEC_FIREWALL)
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_SERVICE} $(DESC_SEC_SERVICE)
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Function un.onInit
FunctionEnd

Section "Uninstall"
  SetRegView 64
  ; 卸载页确认后才动应用：先停系统服务（它托管 node），再请托盘退出
  nsExec::ExecToLog 'sc.exe stop ${SERVICE_NAME}'
  Sleep 2500
  ${If} ${FileExists} "$INSTDIR\${APP_EXE}"
    ExecWait '"$INSTDIR\${APP_EXE}" --quit'
    Sleep 1500
  ${EndIf}
  nsExec::ExecToLog 'taskkill /IM ${APP_EXE} /F'
  ; $$ 是 NSIS 里的字面 $；这里交给 PowerShell 的 $_ 用
  nsExec::ExecToLog 'powershell -NoProfile -NonInteractive -Command "Get-Process node -ErrorAction SilentlyContinue | Where-Object { $$_.Path -like \"$INSTDIR*\" } | Stop-Process -Force"'
  nsExec::ExecToLog 'sc.exe delete ${SERVICE_NAME}'
  Sleep 1200
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="${FIREWALL_RULE}"'

  DeleteRegValue HKCU "${RUN_KEY}" "${APP_ID}"
  DeleteRegKey HKLM "${UNINST_KEY}"

  Delete "$DESKTOP\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\卸载 ${APP_NAME}.lnk"
  RMDir "$SMPROGRAMS\${APP_NAME}"

  ; 程序目录整体删掉（包括 node.exe、WebView2 运行时 DLL 与网页资源）
  RMDir /r "$INSTDIR"

  ${IfNot} ${Silent}
    MessageBox MB_YESNO|MB_ICONQUESTION "是否同时删除本机数据？$\r$\n$\r$\n包括：对话记录、AstrBot 配置与虚拟环境、桌面令牌、WebView 缓存（用户目录 + 系统服务目录）。$\r$\n选择「否」会保留，重新安装后可以继续使用。" IDNO keepData
    RMDir /r "$LOCALAPPDATA\GhostAssistant"
    RMDir /r "$COMMONPROGRAMDATA\GhostAssistant"
    keepData:
  ${EndIf}
SectionEnd
