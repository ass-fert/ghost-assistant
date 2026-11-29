"""启动参数与状态常量：与 JS 宿主契约一一对应。"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

STATUS_STOPPED = "stopped"
STATUS_STARTING = "starting"
STATUS_RUNNING = "running"
STATUS_ERROR = "error"
STATUSES = (STATUS_STOPPED, STATUS_STARTING, STATUS_RUNNING, STATUS_ERROR)


class ContractError(ValueError):
    """启动参数不合法。"""


@dataclass(frozen=True)
class StartOptions:
    root_dir: str
    port: int = 6185
    base_url: str = ""
    data_dir: str = ""
    knowledge_base: bool = False
    config: dict[str, Any] | None = None

    @property
    def effective_base_url(self) -> str:
        return self.base_url or f"http://127.0.0.1:{self.port}"


def _as_dict(payload: Any) -> dict[str, Any]:
    if payload is None:
        return {}
    if isinstance(payload, dict):
        return payload
    if isinstance(payload, (str, bytes)):
        text = payload.decode("utf-8") if isinstance(payload, bytes) else payload
        text = text.strip()
        if not text:
            return {}
        try:
            value = json.loads(text)
        except json.JSONDecodeError as exc:
            raise ContractError(f"启动参数不是合法 JSON：{exc}") from exc
        if not isinstance(value, dict):
            raise ContractError("启动参数必须是 JSON 对象")
        return value
    raise ContractError("启动参数必须是对象或 JSON 字符串")


def parse_start_options(payload: Any) -> StartOptions:
    """把 Kotlin/JS 传来的参数解析成 StartOptions。

    rootDir 必填；port 越界直接拒绝；knowledgeBase 只接受 False（M2 明确不跑知识库）。
    """
    data = _as_dict(payload)
    root_dir = str(data.get("rootDir") or data.get("root_dir") or "").strip()
    if not root_dir:
        raise ContractError("rootDir 不能为空")

    raw_port = data.get("port", 6185)
    try:
        port = int(raw_port)
    except (TypeError, ValueError) as exc:
        raise ContractError(f"port 不是整数：{raw_port}") from exc
    if not 1 <= port <= 65535:
        raise ContractError(f"port 超出范围：{port}")

    knowledge_base = bool(data.get("knowledgeBase", data.get("knowledge_base", False)))
    if knowledge_base:
        raise ContractError("进程内宿主不支持知识库（knowledgeBase 必须为 false）")

    config = data.get("config")
    if config is not None and not isinstance(config, dict):
        raise ContractError("config 必须是对象")

    return StartOptions(
        root_dir=root_dir,
        port=port,
        base_url=str(data.get("baseUrl") or ""),
        data_dir=str(data.get("dataDir") or ""),
        knowledge_base=False,
        config=config,
    )
