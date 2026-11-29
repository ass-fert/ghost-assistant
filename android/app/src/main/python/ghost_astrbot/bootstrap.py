"""应用私有目录里的 AstrBot 根：首次启动补齐目录与默认配置。

对应 `astrbot init`（vendor/astrbot/astrbot/cli/commands/cmd_init.py）：
`.astrbot` 标记 + `data/{config,plugins,temp}` + `data/cmd_config.json`。
差别：不调用 click、不读命令行；rootDir 由 JS 宿主传入——Android 上是
`context.filesDir/astrbot`，不是仓库里的 `server/data/astrbot`。

`prepare_root()` 是 API 侧的唯一切入点，其余函数保持纯 IO，方便在桌面单测。
"""

from __future__ import annotations

import json
import os
from pathlib import Path

from .config import apply_dashboard_settings, disable_knowledge_base

MARKER = ".astrbot"
SUBDIRS = ("data", "data/config", "data/plugins", "data/temp")


def ensure_root(root_dir: str | os.PathLike[str]) -> Path:
    """创建 AstrBot 根目录骨架（幂等）。"""
    root = Path(root_dir)
    root.mkdir(parents=True, exist_ok=True)
    (root / MARKER).touch(exist_ok=True)
    for sub in SUBDIRS:
        (root / sub).mkdir(parents=True, exist_ok=True)
    return root


def ensure_config(root: Path) -> Path:
    """确保 data/cmd_config.json 存在；缺失时交给 AstrBot 的配置类生成默认值。"""
    config_path = root / "data" / "cmd_config.json"
    if config_path.exists():
        return config_path
    # 延迟 import：桌面单测不需要 AstrBot 也能测。
    from astrbot.core.config.astrbot_config import AstrBotConfig

    AstrBotConfig(config_path=str(config_path))
    return config_path


def read_config(config_path: Path) -> dict:
    text = config_path.read_text(encoding="utf-8-sig")
    data = json.loads(text) if text.strip() else {}
    return data if isinstance(data, dict) else {}


def write_config(config_path: Path, data: dict) -> None:
    """原子写：先写临时文件再 replace，避免启动中断留下半个 JSON。"""
    tmp = config_path.with_suffix(config_path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, config_path)


def disable_knowledge_base_in_file(config_path: Path) -> int:
    """把配置文件里的知识库绑定清空；返回清理条数。"""
    data = read_config(config_path)
    trimmed, cleared = disable_knowledge_base(data)
    if cleared:
        write_config(config_path, trimmed)
    return cleared


def bind_dashboard_to_localhost(config_path: Path, port: int = 6185) -> None:
    """把 dashboard.host 固定成 127.0.0.1（移动端不应暴露 6185）。"""
    data = read_config(config_path)
    bound = apply_dashboard_settings(data, host="127.0.0.1", port=port)
    if bound != data:
        write_config(config_path, bound)


def prepare_root(root_dir: str | os.PathLike[str], *, port: int = 6185) -> tuple[Path, int]:
    """一次完成：目录骨架 + 默认配置 + 关知识库 + Dashboard 只监听本机。"""
    root = ensure_root(root_dir)
    config_path = ensure_config(root)
    cleared = disable_knowledge_base_in_file(config_path)
    bind_dashboard_to_localhost(config_path, port=port)
    return root, cleared
