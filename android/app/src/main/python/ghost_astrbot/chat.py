"""进程内对话：把 AstrBot 自己的 ChatService.build_chat_stream 当成函数调用。

为什么不用 HTTP：进程内宿主的价值就是没有端口、没有 Key、没有一次本地回环；
ChatService 的签名（vendor/astrbot/astrbot/dashboard/services/chat_service.py:1278）
是 `build_chat_stream(username, post_data) -> AsyncIterator[str]`，返回 SSE 文本，
所以这里做两件事：

1. `reduce_event` / `reduce_stream`：纯函数聚合 SSE，与 JS 客户端
   （server/astrbot/client.mjs 的 reduceChatEvent）保持同一套优先级；
2. `chat_via_service`：调用 ChatService 并聚合成 {text, sessionId}。

纯函数不 import AstrBot，可以在桌面用 unittest 直接跑。
"""

from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Iterable


class DirectChatUnavailable(RuntimeError):
    """宿主拿不到 ChatService（AstrBot 版本差异或未启动完成）。"""


@dataclass
class ChatAggregate:
    stream: str = ""
    final: str = ""
    complete: str = ""
    snapshot: str = ""
    session_id: str = ""
    error: str = ""
    seen: list[str] = field(default_factory=list)

    def text(self) -> str:
        return (self.complete or self.final or self.snapshot or self.stream).strip()


def _content_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        parts: list[str] = []
        for part in value:
            if isinstance(part, str):
                parts.append(part)
            elif isinstance(part, dict):
                if part.get("type") in ("plain", "text"):
                    parts.append(str(part.get("text") or ""))
        return "".join(parts)
    if isinstance(value, dict):
        return _content_text(value.get("content") or value.get("text"))
    return ""


def reduce_event(state: ChatAggregate, payload: dict[str, Any]) -> ChatAggregate:
    """聚合一条事件；规则与 JS 端 reduceChatEvent 一致。"""
    if not isinstance(payload, dict):
        return state
    kind = str(payload.get("type") or "")
    state.seen.append(kind)

    if kind == "error":
        state.error = str(payload.get("data") or payload.get("message") or "AstrBot 对话失败")
        return state

    if kind == "plain":
        data = payload.get("data")
        text = data if isinstance(data, str) else _content_text(data)
        if text:
            if payload.get("streaming") is False:
                state.final = text
            else:
                state.stream += text
        return state

    if kind == "complete":
        data = payload.get("data")
        text = data if isinstance(data, str) else _content_text(data)
        if text:
            state.complete = text
        return state

    if kind == "run_snapshot" and isinstance(payload.get("data"), dict):
        snap = payload["data"]
        text = _content_text(snap.get("content"))
        if text:
            state.snapshot = text
        if snap.get("session_id"):
            state.session_id = str(snap["session_id"])
        return state

    if kind == "session_id" and payload.get("session_id"):
        state.session_id = str(payload["session_id"])
    return state


def _payload_of(line: str) -> dict[str, Any] | None:
    text = line.strip()
    if not text:
        return None
    if text.startswith("data:"):
        text = text[len("data:"):].strip()
    if not text or text == "[DONE]":
        return None
    try:
        value = json.loads(text)
    except json.JSONDecodeError:
        return None
    return value if isinstance(value, dict) else None


def reduce_stream(lines: Iterable[str], state: ChatAggregate | None = None) -> ChatAggregate:
    result = state or ChatAggregate()
    for line in lines:
        payload = _payload_of(str(line))
        if payload is not None:
            reduce_event(result, payload)
    return result


async def chat_via_service(
    service: Any,
    *,
    text: str,
    username: str,
    session_id: str,
    timeout_seconds: float = 120.0,
) -> dict[str, str]:
    """直接调用 ChatService；不经过 HTTP，也不产生 API Key。"""
    build = getattr(service, "build_chat_stream", None)
    if build is None:
        raise DirectChatUnavailable("ChatService 缺少 build_chat_stream（AstrBot 版本不匹配）")

    payload = {
        "message": [{"type": "plain", "text": str(text or "")}],
        "session_id": str(session_id or ""),
    }
    aggregate = ChatAggregate(session_id=str(session_id or ""))

    async def consume() -> None:
        stream: AsyncIterator[str] = await build(username, payload)
        async for chunk in stream:
            reduce_stream(str(chunk).splitlines(), aggregate)

    try:
        await asyncio.wait_for(consume(), timeout=max(5.0, float(timeout_seconds)))
    except asyncio.TimeoutError as exc:  # pragma: no cover - 需要真实服务
        raise DirectChatUnavailable("AstrBot 直连对话超时") from exc

    if aggregate.error:
        return {"text": "", "sessionId": aggregate.session_id, "error": aggregate.error}
    return {"text": aggregate.text(), "sessionId": aggregate.session_id, "error": ""}
