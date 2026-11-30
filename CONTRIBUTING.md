# 贡献指南

## 环境

- Node.js **22.5+**（推荐 24；`node:sqlite` 需要 22.5 以上，缺失时自动退化为 JSON 存储）
- Windows 安装包还需要：Windows x64、.NET Framework 4.8 的 `csc.exe`（系统自带）、网络（下载 WebView2 SDK / NSIS）

```bash
npm install
npm start        # 服务端：WS 8899 / 后台 8090 / 市场 8091
npm run web      # 另开终端：界面 http://localhost:8099
```

## 提交前必须跑

```bash
npm test         # boundary + ESLint + 单元/安全 + 集成，CI 必跑
npm run smoke    # 需要先起 npm start / npm run web（浏览器预览用）
```

`npm run boundary` 会强制模块分层与公共入口（见 [docs/MODULES.md](docs/MODULES.md)），
新增模块必须先在 `tools/boundary.mjs` 登记规则；领域模块不读 `process.env`，配置集中在
`server/config.mjs` 并由组合根注入。

## 改动约定

- 新增设置项、协议字段、后台接口时补对应测试（单元或 `server/selftest.mjs` 集成）；
- 前端不做构建：`web/src` 直接以 ESM 运行，新增文件即可被加载；
- Windows 桌面壳（`desktop/`）只做进程/窗口/服务管理，不复制业务逻辑；
- 提交信息用 `feat:` / `fix:` / `docs:` / `ci:` / `chore:` 前缀，一次提交一件事。

## Windows 安装包

```powershell
npm run build:win        # dist\ghost-assistant-<version>-win-x64-setup.exe + .sha256
npm run build:win:stage  # 只组装安装目录，便于调试
npm run win:assets       # 重新生成图标与安装向导图
```

发布：GitHub Release 附 setup.exe 与 `.sha256`；`windows.yml` 工作流会在 CI 里做
「构建 → 静默安装 → 服务断言 → 静默卸载」的完整自检。

## 许可证

本项目自有代码以 **Apache-2.0** 授权，贡献即表示同意以同一许可证发布。
`vendor/astrbot/`（AGPL-3.0-or-later）、`android/third_party/cubism/` 与
`web/vendor/` 中的 Live2D 文件、`web/live2d/` 角色模型素材各有自己的许可证，
不要修改它们的许可证声明。完整归属见 [NOTICE](NOTICE)。
