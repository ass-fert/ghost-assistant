"""幽灵 · 进程内 AstrBot 宿主（Android + Chaquopy）。

这是「宿主」的 Python 侧实现，只做三件事：

1. 在 Chaquopy 的解释器里按 AstrBot 自己的启动序列把核心跑起来（不起子进程）；
2. 暴露 start / stop / status / logs / chat 五个方法给 Kotlin 桥（api.py）；
3. 显式关闭知识库（config.py），其余配置交给 AstrBot 自己。

契约由 JS 侧 server/astrbot/host/inprocess-host.mjs 定义，两边字段必须一致。
"""

from .api import chat, logs, start, status, stop

__all__ = ["start", "stop", "status", "logs", "chat"]
