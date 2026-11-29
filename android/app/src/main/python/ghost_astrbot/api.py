"""Chaquopy 出口：给 Kotlin 桥暴露五个 JSON-in / JSON-out 方法。

为什么返回字符串而不是 dict：Chaquopy 对 Java/Kotlin 与 Python 之间的对象转换
限制较多（dict 会变成 PyObject，取字段很别扭），统一走 JSON 字符串最稳，
JS 宿主契约本来就是 JSON 形状，两边不用二次翻译。

线程模型：start/stop/status/logs 都是同步返回；chat 会阻塞在
run_coroutine_threadsafe().result() 上，调用方必须在后台线程调用（Java 桥里保证）。
"""

from __future__ import annotations

import json
from typing import Any

from .contract import STATUS_ERROR, parse_start_options
from .lifecycle import runtime

DEFAULT_CHAT_TIMEOUT_SECONDS = 120.0


def _dumps(payload: Any) -> str:
    return json.dumps(payload, ensure_ascii=False)


def _error(message: str, code: str = "ASTRBOT_INPROCESS_ERROR") -> str:
    return _dumps({"error": message, "code": code, "status": STATUS_ERROR, "lastError": message})


def start(payload: Any = "") -> str:
    """启动进程内 AstrBot；返回状态快照 JSON。"""
    try:
        options = parse_start_options(payload)
    except Exception as exc:  # noqa: BLE001
        return _error(str(exc), "ASTRBOT_BAD_OPTIONS")
    try:
        return _dumps(runtime().start(options))
    except Exception as exc:  # noqa: BLE001
        return _error(str(exc), "ASTRBOT_START_FAILED")


def stop() -> str:
    try:
        return _dumps(runtime().stop())
    except Exception as exc:  # noqa: BLE001
        return _error(str(exc), "ASTRBOT_STOP_FAILED")


def status() -> str:
    return _dumps(runtime().snapshot())


def probe() -> str:
    """原生轮子冒烟检查：Rust 模块 + pydantic/pydantic-core 能否在真机导入并工作。

    不参与正式流程；`-PghostProbe=on` 构建时用 AstrBotCheckReceiver 的
    `--es op probe` 触发，用来证明「Rust → Android wheel → Chaquopy → 真机导入」链路成立。
    """
    result: dict[str, Any] = {}
    try:
        import ghost_probe  # type: ignore[import-not-found]

        result["rust"] = str(ghost_probe.hello())
    except Exception as exc:  # noqa: BLE001
        result["rust_error"] = f"{type(exc).__name__}: {exc}"

    try:
        import pydantic_core  # type: ignore[import-not-found]

        result["pydantic_core"] = str(getattr(pydantic_core, "__version__", "unknown"))
    except Exception as exc:  # noqa: BLE001
        result["pydantic_core_error"] = f"{type(exc).__name__}: {exc}"

    try:
        import pydantic  # type: ignore[import-not-found]

        class ProbeModel(pydantic.BaseModel):
            x: int

        result["pydantic"] = str(pydantic.VERSION)
        result["validated"] = ProbeModel(x=1).x
    except Exception as exc:  # noqa: BLE001
        result["pydantic_error"] = f"{type(exc).__name__}: {exc}"

    result["ok"] = "pydantic" in result and "validated" in result
    return _dumps(result)


def logs(limit: int = 120) -> str:
    try:
        return _dumps(runtime().log_lines(int(limit)))
    except Exception as exc:  # noqa: BLE001
        return _error(str(exc), "ASTRBOT_LOGS_FAILED")


def chat(payload: Any) -> str:
    """一轮对话；返回 {text, sessionId, error}。"""
    try:
        data = json.loads(payload) if isinstance(payload, (str, bytes)) else dict(payload or {})
    except Exception as exc:  # noqa: BLE001
        return _error(f"对话参数不是合法 JSON：{exc}", "ASTRBOT_BAD_CHAT")

    text = str(data.get("text") or "").strip()
    if not text:
        return _error("对话文本不能为空", "ASTRBOT_EMPTY")
    username = str(data.get("username") or "ghost")
    session_id = str(data.get("sessionId") or data.get("session_id") or "ghost-main")
    timeout = float(data.get("timeoutMs") or DEFAULT_CHAT_TIMEOUT_SECONDS * 1000) / 1000.0

    try:
        result = runtime().run_coroutine(
            runtime().chat(text=text, username=username, session_id=session_id, timeout_seconds=timeout),
            timeout + 5.0,
        )
        return _dumps(result)
    except Exception as exc:  # noqa: BLE001
        return _error(str(exc), "ASTRBOT_CHAT_FAILED")
