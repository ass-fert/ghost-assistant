"""进程内 AstrBot 宿主的纯逻辑单测（不启动 AstrBot，桌面 Python 即可跑）。

运行：
    python -m unittest discover -s android/app/src/main/python/tests -v
"""

from __future__ import annotations

import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from ghost_astrbot import api  # noqa: E402
from ghost_astrbot.chat import ChatAggregate, reduce_event, reduce_stream  # noqa: E402
from ghost_astrbot.config import apply_dashboard_settings, disable_knowledge_base, provider_patch  # noqa: E402
from ghost_astrbot.contract import ContractError, parse_start_options  # noqa: E402


class ContractTest(unittest.TestCase):
    def test_defaults_and_knowledge_base_off(self) -> None:
        options = parse_start_options('{"rootDir": "/data/astrbot", "port": 6185}')
        self.assertEqual(options.root_dir, "/data/astrbot")
        self.assertEqual(options.port, 6185)
        self.assertFalse(options.knowledge_base)
        self.assertEqual(options.effective_base_url, "http://127.0.0.1:6185")

    def test_knowledge_base_cannot_be_enabled(self) -> None:
        with self.assertRaises(ContractError):
            parse_start_options({"rootDir": "/x", "knowledgeBase": True})

    def test_bad_inputs(self) -> None:
        with self.assertRaises(ContractError):
            parse_start_options({"port": 6185})
        with self.assertRaises(ContractError):
            parse_start_options({"rootDir": "/x", "port": 70000})
        with self.assertRaises(ContractError):
            parse_start_options("not json")


class ConfigTest(unittest.TestCase):
    def test_disable_knowledge_base_clears_bindings_without_mutating(self) -> None:
        original = {
            "personas": [
                {"name": "默认", "kb_names": ["手册", "FAQ"]},
                {"name": "空", "kb_names": []},
                "坏数据",
            ],
            "default_kb_collection": "旧集合",
        }
        trimmed, cleared = disable_knowledge_base(original)
        self.assertEqual(cleared, 3)
        self.assertEqual(trimmed["personas"][0]["kb_names"], [])
        self.assertEqual(trimmed["default_kb_collection"], "")
        # 入参保持不变
        self.assertEqual(original["personas"][0]["kb_names"], ["手册", "FAQ"])

    def test_provider_patch_requires_base_url(self) -> None:
        self.assertIsNone(provider_patch(base_url="", api_key="k", model="m"))
        patch = provider_patch(base_url="http://127.0.0.1:8080/v1/", api_key="k", model="m")
        self.assertEqual(patch["id"], "ghost-openai")
        self.assertEqual(patch["api_base"], "http://127.0.0.1:8080/v1")
        self.assertEqual(patch["key"], ["k"])

    def test_dashboard_binding_is_localhost_and_pure(self) -> None:
        original = {"dashboard": {"host": "0.0.0.0", "port": 7000}}
        bound = apply_dashboard_settings(original, port=6185)
        self.assertEqual(bound["dashboard"], {"host": "127.0.0.1", "port": 6185})
        self.assertEqual(original["dashboard"]["host"], "0.0.0.0")

        created = apply_dashboard_settings({}, port=6185)
        self.assertEqual(created["dashboard"]["host"], "127.0.0.1")


class ChatAggregateTest(unittest.TestCase):
    def test_complete_wins_over_stream(self) -> None:
        state = ChatAggregate()
        reduce_event(state, {"type": "session_id", "session_id": "s1"})
        reduce_event(state, {"type": "plain", "data": "你", "streaming": True})
        reduce_event(state, {"type": "plain", "data": "好", "streaming": True})
        reduce_event(state, {"type": "complete", "data": "你好呀"})
        self.assertEqual(state.text(), "你好呀")
        self.assertEqual(state.session_id, "s1")

    def test_stream_only_and_error(self) -> None:
        state = reduce_stream(
            [
                'data: {"type":"plain","data":"流","streaming":true}',
                'data: {"type":"plain","data":"式","streaming":true}',
            ]
        )
        self.assertEqual(state.text(), "流式")
        broken = reduce_stream(['data: {"type":"error","data":"模型不可用"}'])
        self.assertEqual(broken.error, "模型不可用")

    def test_final_plain_and_run_snapshot(self) -> None:
        final = reduce_stream(['data: {"type":"plain","data":"整段","streaming":false}'])
        self.assertEqual(final.text(), "整段")
        snapshot = reduce_stream(
            ['data: {"type":"run_snapshot","data":{"content":[{"type":"plain","text":"快照"}],"session_id":"s2"}}']
        )
        self.assertEqual(snapshot.text(), "快照")
        self.assertEqual(snapshot.session_id, "s2")


class ChatServiceDiscoveryTest(unittest.TestCase):
    """`_find_chat_service` 的探测逻辑：AstrBot 版本差异都收敛在这一个函数里。"""

    def _loader(self):
        class Services:
            def __init__(self):
                self.chat = object()

        class State:
            def __init__(self):
                self.services = Services()

        class AsgiApp:
            def __init__(self):
                self.state = State()

        class DashboardServer:
            def __init__(self):
                self.asgi_app = AsgiApp()

        class Loader:
            def __init__(self):
                self.dashboard_server = DashboardServer()

        return Loader()

    def test_finds_chat_two_levels_down(self) -> None:
        from ghost_astrbot.lifecycle import _find_chat_service

        loader = self._loader()
        self.assertIsNotNone(_find_chat_service(loader))
        self.assertIs(_find_chat_service(loader), loader.dashboard_server.asgi_app.state.services.chat)

    def test_respects_depth_limit_and_none(self) -> None:
        from ghost_astrbot.lifecycle import _find_chat_service

        self.assertIsNone(_find_chat_service(self._loader(), depth=0))
        self.assertIsNone(_find_chat_service(None))

    def test_survives_cycles(self) -> None:
        from ghost_astrbot.lifecycle import _find_chat_service

        class Cyclic:
            pass

        node = Cyclic()
        node.app = node
        node.asgi_app = node
        self.assertIsNone(_find_chat_service(node))


class ApiTest(unittest.TestCase):
    def test_bad_options_return_error_json(self) -> None:
        payload = json.loads(api.start("{}"))
        self.assertEqual(payload["code"], "ASTRBOT_BAD_OPTIONS")

    def test_empty_chat_is_rejected(self) -> None:
        payload = json.loads(api.chat('{"text":"   "}'))
        self.assertEqual(payload["code"], "ASTRBOT_EMPTY")

    def test_status_is_json(self) -> None:
        payload = json.loads(api.status())
        self.assertIn(payload["status"], ("stopped", "starting", "running", "error"))
        self.assertIn("lastError", payload)


class BootstrapTest(unittest.TestCase):
    """rootDir = filesDir/astrbot 的目录骨架与配置裁剪（不需要 AstrBot）。"""

    def _root_with_config(self, directory: str) -> "os.PathLike[str]":
        from ghost_astrbot.bootstrap import ensure_root

        root = ensure_root(os.path.join(directory, "astrbot"))
        config_path = root / "data" / "cmd_config.json"
        config_path.write_text(
            json.dumps(
                {
                    "personas": [{"name": "默认", "kb_names": ["手册"]}],
                    "default_kb_collection": "旧集合",
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        return root

    def test_ensure_root_creates_skeleton(self) -> None:
        import tempfile
        from ghost_astrbot.bootstrap import ensure_root

        with tempfile.TemporaryDirectory() as directory:
            root = ensure_root(os.path.join(directory, "astrbot"))
            self.assertTrue((root / ".astrbot").exists())
            for sub in ("data", "data/config", "data/plugins", "data/temp"):
                self.assertTrue((root / sub).is_dir(), sub)

    def test_prepare_root_disables_knowledge_base_and_keeps_config(self) -> None:
        import tempfile
        from ghost_astrbot.bootstrap import prepare_root, read_config

        with tempfile.TemporaryDirectory() as directory:
            root = self._root_with_config(directory)
            prepared, cleared = prepare_root(root)
            self.assertEqual(prepared, root)
            self.assertEqual(cleared, 2)
            config = read_config(root / "data" / "cmd_config.json")
            self.assertEqual(config["personas"][0]["kb_names"], [])
            self.assertEqual(config["default_kb_collection"], "")
            self.assertEqual(config["dashboard"], {"host": "127.0.0.1", "port": 6185})
            # 再跑一次应为幂等
            _, again = prepare_root(root)
            self.assertEqual(again, 0)


if __name__ == "__main__":
    unittest.main()
