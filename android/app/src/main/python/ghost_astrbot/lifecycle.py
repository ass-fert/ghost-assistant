"""生命周期：在 Chaquopy 的解释器里起一个专用事件循环线程跑 AstrBot 核心。

与 `astrbot run`（vendor/astrbot/astrbot/cli/commands/cmd_run.py）保持同一启动序列：
    LogBroker + db_helper → InitialLoader → await loader.start()

区别只有两点：
    - 不调用 asyncio.run（主线程属于 Android，不能被独占）；
    - 不读命令行参数，端口/根目录由 JS 宿主传进来。

本文件不认识 Kotlin，也不认识 JS；api.py 才是出口。
"""

from __future__ import annotations

import asyncio
import io
import os
import threading
import time
import traceback
from collections import deque
from typing import Any, Callable

from .bootstrap import prepare_root
from .chat import DirectChatUnavailable, chat_via_service
from .contract import (
    STATUS_ERROR,
    STATUS_RUNNING,
    STATUS_STARTING,
    STATUS_STOPPED,
    StartOptions,
)

MAX_LOG_LINES = 400


async def _port_open(host: str, port: int, timeout: float = 1.0) -> bool:
    """就绪探测：Dashboard 端口能建立 TCP 连接即视为已监听。"""
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_connection(host, port), timeout=timeout)
        writer.close()
        try:
            await writer.wait_closed()
        except Exception:  # noqa: BLE001
            pass
        del reader
        return True
    except Exception:  # noqa: BLE001
        return False

#: ChatService 探测时向下走的属性（AstrBot 各版本可能用不同命名）。
_CHAT_SERVICE_PATHS = ("dashboard_server", "dashboard", "asgi_app", "app", "core_lifecycle")


def _find_chat_service(root: Any, depth: int = 2) -> Any:
    """在 loader/APP 的属性图里找 `state.services.chat`，深度有限、避免环。

    AstrBot 4.29 的路径是：
        InitialLoader.dashboard_server → AstrBotDashboard.asgi_app
        → FastAPI.state.services → .chat
    """
    seen: set[int] = set()

    def walk(node: Any, remaining: int) -> Any:
        if node is None or remaining < 0 or id(node) in seen:
            return None
        seen.add(id(node))
        services = getattr(getattr(node, "state", None), "services", None)
        chat = getattr(services, "chat", None)
        if chat is not None:
            return chat
        for attr in _CHAT_SERVICE_PATHS:
            found = walk(getattr(node, attr, None), remaining - 1)
            if found is not None:
                return found
        return None

    return walk(root, depth)


class _Runtime:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._thread: threading.Thread | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._stop_event: asyncio.Event | None = None
        self._loader: Any = None
        self._boot_task: asyncio.Task | None = None
        self._status = STATUS_STOPPED
        self._last_error = ""
        self._started_at: int | None = None
        self._ready_at: int | None = None
        self._logs: deque[dict[str, Any]] = deque(maxlen=MAX_LOG_LINES)
        self._options: StartOptions | None = None
        self._resolver: Callable[[Any], Any] | None = None

    # ------------------------------------------------------------------ 日志
    def log(self, message: str, level: str = "info") -> None:
        line = {"ts": int(time.time() * 1000), "level": level, "message": str(message)[:2000]}
        with self._lock:
            self._logs.append(line)

    def _attach_astrbot_logs(self) -> None:
        """把 AstrBot 的 loguru 输出接到我们的环形缓冲，`op=logs` 才能看到真实启动错误。"""
        try:
            from loguru import logger as loguru_logger  # type: ignore[import-not-found]

            def sink(message) -> None:
                text = str(message).strip()
                if text:
                    level = "warn" if ("WARN" in text or "ERROR" in text) else "info"
                    if "ERROR" in text or "CRITICAL" in text:
                        level = "error"
                    self.log(text, level)

            loguru_logger.add(sink, level="INFO", format="{message}")
        except Exception as exc:  # noqa: BLE001 - 日志桥失败不影响启动
            self.log(f"接入 AstrBot 日志失败：{exc}", "warn")

    def log_lines(self, limit: int = 120) -> list[dict[str, Any]]:
        with self._lock:
            return list(self._logs)[-max(1, int(limit)):]

    # ------------------------------------------------------------------ 状态
    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return {
                "status": self._status,
                "pid": os.getpid(),
                "startedAt": self._started_at,
                "readyAt": self._ready_at,
                "lastError": self._last_error,
            }

    def _set(self, status: str, *, error: str = "") -> None:
        with self._lock:
            self._status = status
            if error:
                self._last_error = error

    # ------------------------------------------------------------ ChatService
    def set_chat_service_resolver(self, resolver: Callable[[Any], Any] | None) -> None:
        """AstrBot 版本差异只影响「怎么找到 ChatService」，集中成这一个可替换点。"""
        self._resolver = resolver

    def chat_service(self) -> Any:
        loader = self._loader
        if loader is None:
            raise DirectChatUnavailable("AstrBot 尚未启动")
        if self._resolver is not None:
            service = self._resolver(loader)
            if service is not None:
                return service

        # AstrBot 4.29：InitialLoader.dashboard_server → .asgi_app.state.services.chat。
        # 属性名在版本间会变，所以做一次有深度上限的递归探测，而不是写死路径。
        service = _find_chat_service(loader)
        if service is not None:
            return service

        # 兜底：Dashboard 模块里的全局 APP（server.py 的 `global APP`）。
        try:
            from astrbot.dashboard import server as dashboard_server  # type: ignore[import-not-found]

            service = _find_chat_service(getattr(dashboard_server, "APP", None))
            if service is not None:
                return service
        except Exception:  # noqa: BLE001 - 兜底失败就走统一报错
            pass

        raise DirectChatUnavailable(
            "找不到 ChatService：请在 lifecycle.set_chat_service_resolver 里按当前 AstrBot 版本适配",
        )

    def run_coroutine(self, coro, timeout: float):
        loop = self._loop
        if loop is None:
            raise DirectChatUnavailable("AstrBot 事件循环未就绪")
        future = asyncio.run_coroutine_threadsafe(coro, loop)
        return future.result(timeout)

    async def chat(self, *, text: str, username: str, session_id: str, timeout_seconds: float = 120.0) -> dict[str, str]:
        service = self.chat_service()
        return await chat_via_service(
            service,
            text=text,
            username=username,
            session_id=session_id,
            timeout_seconds=timeout_seconds,
        )

    # ---------------------------------------------------------------- 启停
    def start(self, options: StartOptions) -> dict[str, Any]:
        with self._lock:
            if self._status in (STATUS_STARTING, STATUS_RUNNING):
                return self.snapshot()
            self._options = options
            self._status = STATUS_STARTING
            self._last_error = ""
            self._started_at = int(time.time() * 1000)
            self._ready_at = None
        self.log("启动进程内 AstrBot（Chaquopy）")
        self._thread = threading.Thread(target=self._thread_main, args=(options,), name="ghost-astrbot", daemon=True)
        self._thread.start()
        return self.snapshot()

    def stop(self) -> dict[str, Any]:
        loop = self._loop
        stop_event = self._stop_event
        if loop is not None and stop_event is not None:
            loop.call_soon_threadsafe(stop_event.set)
        thread = self._thread
        if thread is not None and thread.is_alive():
            thread.join(timeout=15)
        with self._lock:
            self._status = STATUS_STOPPED
            self._ready_at = None
            self._loader = None
        self.log("进程内 AstrBot 已停止")
        return self.snapshot()

    def _thread_main(self, options: StartOptions) -> None:
        loop = asyncio.new_event_loop()
        self._loop = loop
        asyncio.set_event_loop(loop)
        try:
            loop.run_until_complete(self._boot(options))
        except Exception:  # noqa: BLE001 - 顶层必须兜住，否则线程静默死掉
            text = traceback.format_exc()
            self.log(text, "error")
            self._set(STATUS_ERROR, error=text.strip().splitlines()[-1] or "启动失败")
        finally:
            try:
                loop.run_until_complete(loop.shutdown_asyncgens())
            except Exception:  # noqa: BLE001
                pass
            loop.close()
            self._loop = None

    async def _boot(self, options: StartOptions) -> None:
        os.environ["ASTRBOT_ROOT"] = options.root_dir
        os.environ["DASHBOARD_PORT"] = str(options.port)
        os.environ.setdefault("ASTRBOT_CLI", "1")
        import sys

        if options.root_dir not in sys.path:
            sys.path.insert(0, options.root_dir)

        # 延迟 import：import 失败也走异常路径，能给出可读的 lastError。
        from astrbot.core import LogBroker, LogManager, db_helper, logger
        from astrbot.core.initial_loader import InitialLoader

        # 应用私有目录里的根：首次启动补齐 .astrbot / data / cmd_config.json，并关知识库。
        try:
            _, cleared = prepare_root(options.root_dir, port=options.port)
            if cleared:
                self.log(f"已关闭知识库（清理 {cleared} 条绑定）")
        except Exception as exc:  # noqa: BLE001
            self.log(f"初始化 AstrBot 根目录失败：{exc}", "error")
            raise

        self._log_broker = LogBroker()
        LogManager.set_queue_handler(logger, self._log_broker)
        self._attach_astrbot_logs()
        self._stop_event = asyncio.Event()

        self._loader = InitialLoader(db_helper, self._log_broker)
        # InitialLoader.start() 在 dashboard 模式下会一直 await（WebUI 常驻），
        # 不能直接 await，否则永远到不了「就绪」。放到后台任务，用
        # 「dashboard_server 出现 + 端口可连」判定就绪（AstrBot 4.29 实测）。
        self._boot_task = asyncio.create_task(self._loader.start(), name="astrbot-boot")
        if not await self._wait_ready(options):
            raise RuntimeError("AstrBot 在限定时间内未就绪（详见 logs）")

        with self._lock:
            self._status = STATUS_RUNNING
            self._ready_at = int(time.time() * 1000)
        self.log(f"进程内 AstrBot 就绪（{options.effective_base_url}）")

        # 保活：直到 stop() 置位。
        await self._stop_event.wait()
        await self._shutdown()

    async def _wait_ready(self, options: StartOptions, timeout_seconds: float = 120.0) -> bool:
        deadline = time.time() + timeout_seconds
        while time.time() < deadline:
            task = self._boot_task
            if task is not None and task.done():
                # 提前返回：要么抛异常，要么「初始化失败后 return」。
                exc = task.exception()
                if exc is not None:
                    raise exc
                if getattr(self._loader, "dashboard_server", None) is None:
                    return False
            if getattr(self._loader, "dashboard_server", None) is not None and await _port_open(
                "127.0.0.1", options.port
            ):
                return True
            await asyncio.sleep(0.4)
        return False

    async def _shutdown(self) -> None:
        task = self._boot_task
        if task is not None and not task.done():
            task.cancel()
            try:
                await task
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass


RUNTIME = _Runtime()


def runtime() -> _Runtime:
    return RUNTIME
