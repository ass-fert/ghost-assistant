# Windows 桌面版（exe 安装包 + 本机服务）

把「幽灵 · AI 管家」装到 Windows 电脑上：安装包自带 Node 运行时、本地服务与界面，
并且默认把服务注册成 **Windows 服务**——开机即运行、不需要用户登录，平板随时能连；
托盘程序只是可选的界面客户端。界面里的连接显示为「内置服务」，零配置、不暴露令牌。

- 产物：`dist/ghost-assistant-<version>-win-x64-setup.exe`（约 32 MB，安装后约 130 MB）
- 下载：[Releases · Windows 0.5.0](https://github.com/ass-fert/ghost-assistant/releases/tag/v0.5.0-win)（含 SHA-256）
- 系统：Windows 10 1809+ / Windows 11，x64
- 运行时依赖：**WebView2 Runtime**（Win11 与较新的 Win10 自带；缺失时自动退回 Edge 应用窗口）。
  不需要安装 Node.js；只有用 AstrBot 时才需要 Python 3.12+ 与网络。

![Windows 桌面版](screenshots/25-windows-desktop.png)

## 1. 两种运行形态

| | Windows 服务（默认） | 独立运行（便携） |
| --- | --- | --- |
| 谁托管 Node | `GhostAssistantService.exe`，LocalSystem，开机自启 | 托盘程序自己拉起子进程 |
| 是否需要登录 | 不需要（开机就在跑） | 需要用户登录并启动程序 |
| 数据目录 | `%PROGRAMDATA%\GhostAssistant` | `%LOCALAPPDATA%\GhostAssistant` |
| 托盘退出 | 服务继续运行，只关界面 | 服务停止 |
| 适用 | 家里那台常开的电脑 | 临时试用 / 绿色部署 |

安装器的「作为 Windows 服务常驻」组件默认勾选；取消勾选就是独立运行形态。
托盘程序启动时会自动识别：装了服务就连服务，没装就自己起，不需要用户选。

## 2. 安装

双击 `ghost-assistant-0.5.0-win-x64-setup.exe`，按向导安装：

| 页面 | 说明 |
| --- | --- |
| 组件 | **程序文件**（必需）、桌面快捷方式、登录后自动启动托盘、**防火墙放行**、**Windows 服务常驻** |
| 目录 | 默认 `C:\Program Files\GhostAssistant`；需要管理员权限 |
| 完成 | 勾选「立即启动」会以普通权限打开界面（启动器提权，启动应用时交给 explorer，应用本身不带管理员权限） |

安装器会：停掉旧服务/旧托盘 → 复制文件 → 注册并启动 `GhostAssistant` 服务（AUTO_START、
服务崩溃按 5s/10s/30s 重启、Node 进程由看门狗每 30 秒检查并自动拉起）→ 添加防火墙规则 → 写卸载信息。

静默安装 / 卸载（CI、批量部署用）：

```bat
ghost-assistant-0.5.0-win-x64-setup.exe /S
"C:\Program Files\GhostAssistant\uninstall.exe" /S
```

静默安装同样会注册并启动服务；静默卸载会停止并删除服务，但不会删除用户数据（见第 6 节）。

服务管理：

```powershell
sc.exe query GhostAssistant        # 状态（RUNNING / STOPPED）
sc.exe qc GhostAssistant           # binPath / 启动类型 / 运行账户
Get-Service GhostAssistant | Restart-Service   # 需要管理员
```

## 3. 首次启动

1. 服务首次启动时生成随机令牌与后台密码，写入 `%PROGRAMDATA%\GhostAssistant\desktop.cfg`
   （SYSTEM 写、本机用户可读——托盘要用它连服务）；
2. 服务端以 `GHOST_ENV=production` 运行：只接受强随机 `TOKEN` / `ADMIN_PASSWORD`，日志不打印令牌；
3. 托盘打开 `http://127.0.0.1:8099/`，页面由服务端注入「本机 ws 地址 + 令牌」，
   前端据此把连接判定为 **内置服务**（设置 → 连接里显示「内置服务 / 已托管」），**不需要填地址或令牌**；
4. 关掉窗口不会退出托盘；退出托盘也不会停服务（服务模式下菜单写的是「退出界面（服务继续运行）」）。

![设置 · 内置服务](screenshots/26-windows-builtin-service.png)

## 4. 托盘菜单

| 菜单项 | 作用 |
| --- | --- |
| 打开界面 | 重新显示主窗口（等同于双击托盘图标） |
| 打开管理后台 | 浏览器打开 `http://127.0.0.1:8090/admin`（局域网内用本机 IP 亦可） |
| 复制后台密码 | 复制服务配置里的管理员密码，供后台登录 / 平板配对 |
| 复制接入令牌 | 复制平板手动连接时要填的 `token` |
| 平板连接：`ws://<IP>:8899/ws` | 点击复制，粘到平板「设置 → 连接 → 服务器地址」 |
| 打开数据目录 | 服务模式下是 `%PROGRAMDATA%\GhostAssistant` |
| 查看日志 | 打开当天服务端日志（含服务启动日志） |
| 重启系统服务 / 打开服务管理器 | 只有服务模式有；重启需要管理员，权限不足时会提示 |
| 退出 | 服务模式：只关界面；独立模式：连服务进程一起停 |

## 5. 平板连接这台电脑

1. 平板与电脑在同一局域网，Windows 网络位置设为「专用网络」更省事（安装器已放行防火墙）；
2. 托盘菜单点「平板连接：`ws://192.168.x.x:8899/ws`」复制地址；
3. 平板「设置 → 连接」：服务器地址填上面的 `ws://…/ws`，令牌填托盘「复制接入令牌」得到的值
   （同一份令牌也写在 `%PROGRAMDATA%\GhostAssistant\desktop.cfg` 的 `token=`）；
4. 更推荐：浏览器打开 `http://<电脑IP>:8090/admin` → 后台密码登录 →「配对」页生成 6 位一次性码，
   平板「设置 → 连接 → 设备配对」输入，换取这台平板专属令牌（可单独撤销）。

端口固定为 `8899`（WebSocket）/ `8090`（后台）/ `8091`（市场）/ `8099`（界面）。被别的程序占用时
启动器/服务会自动顺延端口并写回配置，托盘里显示的地址随之更新。

## 6. 数据与目录

```
C:\Program Files\GhostAssistant\          安装目录（只读；卸载时整体删除）
  GhostAssistant.exe                      托盘 + WebView2 界面客户端
  GhostAssistantService.exe               Windows 服务宿主（托管下面的 node）
  node\node.exe                           内置 Node 24 运行时（不依赖系统 Node）
  app\server\desktop.mjs                  桌面入口：界面 + WS/后台/市场，注入「内置服务」连接
  app\web\…                               界面资源（与平板同一套 ESM）
  app\vendor\astrbot\…                    AstrBot 4.29.4 内嵌源码（AGPL）
  app\market\…                            市场样例包 + 撤销列表

%PROGRAMDATA%\GhostAssistant\             服务数据（机器级；卸载默认保留）
  desktop.cfg                             令牌、后台密码、端口
  data\ghost.db                           SQLite（Node 24 自带 node:sqlite）
  data\plugins\、data\models\              插件与导入模型
  astrbot\                                AstrBot venv / 配置（首次「安装依赖」后生成）
  market\                                 市场签名密钥与索引
  logs\desktop-YYYYMMDD.log               服务端日志

%LOCALAPPDATA%\GhostAssistant\            当前用户的界面缓存（独立模式时也是数据目录）
  logs\launcher.log                       托盘程序自己的日志
  WebView2\                               界面缓存（localStorage 等）
```

服务模式下界面数据在 `%PROGRAMDATA%\GhostAssistant`；独立模式回落到 `%LOCALAPPDATA%\GhostAssistant`。
卸载默认都不删；卸载向导（非静默）会询问是否一并删除。删掉 `desktop.cfg` 会重新生成令牌/密码/端口，
平板需要重新配对。

## 7. 构建安装包

前置：

- Windows x64，Node.js 22.5+（推荐 24，用于内置运行时）；
- 网络：首次构建会下载 WebView2 SDK（NuGet，固定版本 + SHA-256）与 NSIS 便携版（SourceForge，固定哈希）；
- .NET Framework 4.8 的 `csc.exe`（系统自带）与 PowerShell 5.1（仅重新生成图标/品牌图时需要）。

```bat
npm run build:win                  :: 产物 dist\ghost-assistant-<version>-win-x64-setup.exe + .sha256
npm run build:win -- --version 0.5.1 --out dist\custom.exe
npm run build:win:stage            :: 只组装 build\win\payload，方便直接跑 --check 调试
npm run win:assets                 :: 从 web\assets\icon-512.png 重新生成 ico / 欢迎图 / 页眉图
```

构建脚本做四件事（`tools/build-win.mjs`）：

1. 准备工具：WebView2 SDK、NSIS 解到 `build/win/cache`（缓存在，二次构建很快）；
2. 组装 payload：内置 `node.exe` + `server/`（排除运行时 `data/`）+ `web/` + `vendor/` + 市场样例；
3. 用 `csc.exe` 编译两个 C# 程序：托盘界面 `GhostAssistant.exe` 与服务宿主 `GhostAssistantService.exe`
   （C# 5 语法，免装 Visual Studio）；
4. 用 `makensis` 生成安装包（`desktop/installer.nsi`，LZMA 压缩、卸载器、快捷方式、防火墙规则、服务注册）。

离线/内网构建可以先把工具放好，再用环境变量跳过下载：

```powershell
$env:GHOST_WEBVIEW2_DIR = 'D:\sdk\Microsoft.Web.WebView2.1.0.2903.40'  # 含 lib\net462 与 runtimes\win-x64\native
$env:NSIS_HOME = 'C:\Program Files (x86)\NSIS'
$env:GHOST_NODE_EXE = 'C:\Program Files\nodejs\node.exe'
npm run build:win
```

## 8. 本机验证（发布前跑一遍）

```powershell
# 1) 服务是否装好并在跑
sc.exe query GhostAssistant
Get-Service GhostAssistant | Select-Object Status, StartType

# 2) 服务模式自检：只验证服务就绪（不会另起一套）
Start-Process 'C:\Program Files\GhostAssistant\GhostAssistant.exe' -ArgumentList '--check' -Wait -PassThru

# 3) 内置服务是否真的生效
#    打开界面 → 设置 → 连接：应为「内置服务」+「已托管」，状态「已连接」
#    浏览器开发者工具 Network → WS 应看到 ws://127.0.0.1:8899/ws?token=…

# 4) 托盘退出不影响服务
& 'C:\Program Files\GhostAssistant\GhostAssistant.exe' --quit
sc.exe query GhostAssistant                 # 仍应是 RUNNING
Invoke-WebRequest http://127.0.0.1:8090/health   # 仍应 200

# 5) 关窗隐藏、单实例、卸载
#    点窗口 × → 托盘图标还在、8099 仍 200；再次双击快捷方式 → 窗口被叫回；
#    卸载后 sc.exe query 应报「服务不存在」
```

`--check`（自检）/ `--quit`（请托盘退出）/ `--tray`（只驻留托盘，自启用）是启动器的三个隐藏参数；
`GhostAssistantService.exe` 在命令行下直接运行也会做一次「起服务 → 等就绪 → 退出」的控制台自检。

## 9. 安全与已知限制

- **提权边界**：安装/卸载需要管理员（Program Files、HKLM、服务、防火墙）；应用与托盘 `asInvoker`，
  完成页通过 explorer 启动，不带管理员权限；
- **服务账户**：Windows 服务以 `LocalSystem` 运行（这是免密自启的代价），因此 AstrBot 也以 SYSTEM 身份运行；
  服务数据在 `%PROGRAMDATA%`，本机用户可读（托盘需要读令牌），不要在这台机器上放不可信的本地账户；
- **服务控制**：默认只有管理员能启停服务；托盘里的「重启系统服务」在普通用户下会失败并提示，
  需要管理员时用「打开服务管理器」或 `sc start GhostAssistant`；
- **防火墙规则**：为 `node.exe` 加入站放行（Domain/Private/Public 全部），不需要局域网接入时可取消组件；
  卸载时删除；
- **端口顺延**：默认 8899/8090/8091/8099，占用时自动加一，直到找到空闲端口（写回配置）；
- **WebView2**：依赖系统运行时；缺失时退回 Edge `--app` 窗口，功能一致但窗口/图标是 Edge 的；
- **AstrBot**：源码随包，Python 依赖仍需 Python 3.12+ 与网络（后台「安装依赖」）；
- **仅 x64**：ARM64 Windows 需靠 x64 仿真运行；
- **无自动更新**：升级=直接覆盖安装（安装器会先停旧服务/旧托盘再替换文件，数据保留）。
