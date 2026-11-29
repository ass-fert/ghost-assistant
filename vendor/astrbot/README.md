# 内嵌 AstrBot 源码（第三方）

本目录是 **AstrBot 4.29.4** 的上游 Python 源码副本，用于让「幽灵 · AI 管家」在仓库内
直接携带 AstrBot，而不是在首次运行时从 PyPI 安装 `astrbot` 包。

- 上游：<https://github.com/AstrBotDevs/AstrBot>
- PyPI：`astrbot==4.29.4`
- 许可证：**AGPL-3.0-or-later**，全文见 [LICENSE](LICENSE)
- 来源：`astrbot-4.29.4-py3-none-any.whl`
- 内容：`astrbot/` Python 包（含 Dashboard 静态资源 `astrbot/dashboard/dist`）、
  `requirements.txt`（从 wheel 的 `Requires-Dist` 生成）、`METADATA`、`VERSION`、`SOURCE.json`

## 边界

- 这是**第三方源码**，不属于 `web/src` / `server` 的模块边界矩阵，不要在这里写业务代码；
- 唯一集成点是 [../../server/astrbot/](../../server/astrbot/)：Node 侧负责配置、venv 依赖、
  进程监管与 OpenAPI 对话；Python 侧始终通过 `PYTHONPATH=vendor/astrbot` 从本目录加载；
- 依赖不内嵌，仍由 `server/data/astrbot/venv` 按 `requirements.txt` 安装；这样跨平台
  （Windows / Linux / macOS）都能用预编译 wheel。

## 升级

1. 下载目标版本的 wheel；
2. 替换 `astrbot/`、`METADATA`、`LICENSE`；
3. 从新 `METADATA` 的 `Requires-Dist` 重新生成 `requirements.txt`；
4. 更新 `VERSION` 与 `SOURCE.json`；
5. `npm test` 后，在后台重新安装/重启 AstrBot 验证。

> AGPL-3.0-or-later 是强 copyleft 许可证。把本目录随产品分发时，必须同时满足其源码提供、
> 许可证与修改声明等义务；正式分发前请让法务确认。
