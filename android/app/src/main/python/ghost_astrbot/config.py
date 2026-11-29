"""配置裁剪：进程内只跑对话链路，知识库显式关闭。

为什么单独一层：AstrBot 的配置是嵌套 dict（personas / provider / 平台），
「关知识库」要改的是 persona 的 kb_names 与默认集合；把它写成纯函数，
既能在启动前裁剪，也能在单元测试里直接验证，不需要真的起 AstrBot。
"""

from __future__ import annotations

import copy
from typing import Any


def disable_knowledge_base(config: dict[str, Any]) -> tuple[dict[str, Any], int]:
    """清空所有 persona 的知识库绑定，返回 (新配置, 清理的条目数)。

    不原地修改入参，避免调用方以为配置没被改过。
    """
    if not isinstance(config, dict):
        return {}, 0
    next_config = copy.deepcopy(config)
    cleared = 0

    for persona in next_config.get("personas") or []:
        if not isinstance(persona, dict):
            continue
        if persona.get("kb_names"):
            cleared += len(persona["kb_names"])
            persona["kb_names"] = []

    defaults = next_config.get("default_persona")
    if isinstance(defaults, dict) and defaults.get("kb_names"):
        cleared += len(defaults["kb_names"])
        defaults["kb_names"] = []

    # 顶层兼容字段（旧版本叫 default_kb_collection）。
    if next_config.get("default_kb_collection"):
        next_config["default_kb_collection"] = ""
        cleared += 1
    if next_config.get("kb_names"):
        cleared += len(next_config["kb_names"])
        next_config["kb_names"] = []

    return next_config, cleared


def apply_dashboard_settings(
    config: dict[str, Any],
    *,
    host: str = "127.0.0.1",
    port: int = 6185,
) -> dict[str, Any]:
    """把 Dashboard 绑定收回到本机：移动端不应该让 6185 暴露到局域网。

    AstrBot 默认 `dashboard.host` 是 0.0.0.0；进程内运行时由我们显式覆盖，
    与桌面侧 `applyDashboardBinding`（server/astrbot/astrbot-config.mjs）保持同一策略。
    """
    if not isinstance(config, dict):
        return {}
    next_config = copy.deepcopy(config)
    dashboard = next_config.get("dashboard")
    if not isinstance(dashboard, dict):
        dashboard = {}
        next_config["dashboard"] = dashboard
    dashboard["host"] = host
    dashboard["port"] = int(port)
    return next_config


def provider_patch(*, base_url: str, api_key: str, model: str) -> dict[str, Any] | None:
    """把幽灵的 LLM 配置转成 AstrBot 的 provider 条目（OpenAI 兼容）。

    空地址返回 None：表示不覆盖，保持 AstrBot 面板里的配置。
    """
    base_url = str(base_url or "").strip()
    if not base_url:
        return None
    return {
        "id": "ghost-openai",
        "type": "openai_chat_completion",
        "provider": "openai",
        "name": "幽灵内置模型",
        "enable": True,
        "api_base": base_url.rstrip("/"),
        "key": [str(api_key or "")],
        "model": str(model or "gpt-4o-mini"),
    }
