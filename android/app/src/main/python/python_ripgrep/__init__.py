"""Android 平台 shim：`python-ripgrep` 的占位包（真实包只有平台二进制，无 Android 轮子）。

为什么需要它：AstrBot 的 `core.computer.booters.local` 在模块导入时就 `import python_ripgrep`，
而 python-ripgrep 0.0.8 依赖平台预编译的 `rg` 可执行文件。M2 范围是「进程内对话」，
computer use 默认关闭，所以这里给出一个**显式失败**的占位实现：
导入链能继续，真正调用搜索时立刻抛 RipgrepUnavailable，不静默返回错误结果。

做成包而不是单文件，是因为导入系统与部分库会访问 `__path__`；
单文件模块缺这个属性会让它们走异常分支。

将来要支持文件搜索：交叉编译 `rg` 为 Android 可执行文件随 APK 分发，
再把本包替换成真实实现。
"""

__version__ = "0.0.0-android-shim"

_MESSAGE = (
    "python-ripgrep 在 Android 上不可用（rg 二进制未随 APK 分发）；"
    "文件搜索 / computer use 相关能力在移动端未启用。"
)


class RipgrepUnavailable(RuntimeError):
    """调用方应把该异常当作「功能未启用」，而不是搜索失败。"""


def search(*_args, **_kwargs):
    """与 python_ripgrep.search 同名，显式失败。"""
    raise RipgrepUnavailable(_MESSAGE)


def is_available():
    """给调用方一个无异常的探测入口。"""
    return False
