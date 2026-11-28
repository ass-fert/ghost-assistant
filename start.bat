@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [setup] 未找到 Node.js，请安装 22.5+（推荐 24）。
  pause
  exit /b 1
)

if not exist "node_modules\ws" (
  echo [setup] 首次运行需要安装依赖：npm install
  pause
  exit /b 1
)

echo [1/2] 启动本地静态服务 (8099)...
start "ghost-web" cmd /c "node server\serve.mjs web"

echo [2/2] 启动服务端：WS 桥(8899) / 后台(8090) / 市场(8091)...
start "ghost-server" cmd /c "node server\start.mjs"

timeout /t 3 >nul

echo 打开平板界面...
start "" "http://127.0.0.1:8099"
echo 后台 http://127.0.0.1:8090/admin  （默认密码 ghost-admin）
echo.
echo 关闭两个命令行窗口即可停止服务。
