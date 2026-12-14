"""Ohmydesk 插件 sidecar SDK（宿主内置的 embeddable Python 3.12 运行时）。

协议：插件进程的 stdin/stdout 是宿主和插件之间的私有通道，
      每帧 = 4 字节小端长度前缀 + UTF-8 JSON（JSON-RPC 2.0 子集）。

插件只需要：

    import sys, pathlib
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent / "vendor"))
    from sidecar_rt import serve

    def scan(ctx, params):
        return {"devices": [...]}

    serve({"battery.scan": scan})

约定：
- stdout 被宿主独占，print 一律重定向到 stderr；
- handlers 是同步函数，长任务自己在插件侧拆分（宿主有超时会强杀进程）；
- 异常会以 JSON-RPC error 返回宿主，traceback 写 stderr 进宿主日志。
"""

from __future__ import annotations

import json
import os
import struct
import sys
import time
import traceback

MAX_FRAME = 8 * 1024 * 1024

_IN = sys.stdin.buffer
_OUT = sys.stdout.buffer
# 协议通道独占 stdout；插件里的 print 全部转到 stderr。
sys.stdout = sys.stderr


def log(*args) -> None:
    print("[sidecar]", *args, file=sys.stderr, flush=True)


class Context:
    """宿主通过 init 注入的运行上下文。"""

    def __init__(self) -> None:
        self.plugin_id = ""
        self.data_dir = ""
        self.tmp_dir = ""
        self.trust = "user"
        self.params: dict = {}

    def __repr__(self) -> str:  # pragma: no cover - 调试用
        return f"<Context plugin={self.plugin_id} trust={self.trust}>"


def _read_exact(size: int):
    buf = bytearray()
    while len(buf) < size:
        chunk = _IN.read(size - len(buf))
        if not chunk:
            return None
        buf.extend(chunk)
    return bytes(buf)


def _read_message():
    header = _read_exact(4)
    if header is None:
        return None
    (length,) = struct.unpack("<I", header)
    if length <= 0 or length > MAX_FRAME:
        raise ValueError(f"invalid frame length: {length}")
    payload = _read_exact(length)
    if payload is None:
        return None
    return json.loads(payload.decode("utf-8"))


def _write_message(message: dict) -> None:
    payload = json.dumps(message, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(payload) > MAX_FRAME:
        raise ValueError("response frame too large")
    _OUT.write(struct.pack("<I", len(payload)))
    _OUT.write(payload)
    _OUT.flush()


def _error(message_id, code: int, text: str) -> None:
    _write_message({
        "jsonrpc": "2.0",
        "id": message_id,
        "error": {"code": code, "message": text},
    })


def serve(handlers: dict, on_shutdown=None) -> None:
    """进入协议循环，直到宿主关闭管道或发 shutdown。"""
    ctx = Context()
    log(f"started pid={os.getpid()} python={sys.version.split()[0]} isolated={bool(sys.flags.isolated)}")

    while True:
        try:
            message = _read_message()
        except Exception as exc:  # 协议损坏：直接退出，由宿主重启
            log(f"read failed: {exc}")
            traceback.print_exc(file=sys.stderr)
            break
        if message is None:
            log("stdin closed")
            break

        message_id = message.get("id")
        method = str(message.get("method") or "")
        params = message.get("params") or {}

        if method == "init":
            ctx.plugin_id = str(params.get("pluginId") or "")
            ctx.data_dir = str(params.get("dataDir") or "")
            ctx.tmp_dir = str(params.get("tmpDir") or "")
            ctx.trust = str(params.get("trust") or "user")
            ctx.params = params
            if ctx.data_dir:
                os.makedirs(ctx.data_dir, exist_ok=True)
            if ctx.tmp_dir:
                os.makedirs(ctx.tmp_dir, exist_ok=True)
            _write_message({
                "jsonrpc": "2.0",
                "id": message_id,
                "result": {
                    "ok": True,
                    "pluginId": ctx.plugin_id,
                    "python": sys.version.split()[0],
                    "pid": os.getpid(),
                    "isolated": bool(sys.flags.isolated),
                    "cwd": os.getcwd(),
                },
            })
            continue

        if method == "shutdown":
            _write_message({"jsonrpc": "2.0", "id": message_id, "result": {"ok": True}})
            break

        handler = handlers.get(method)
        if handler is None:
            _error(message_id, -32601, f"unknown method: {method}")
            continue

        started = time.perf_counter()
        try:
            result = handler(ctx, params)
            _write_message({"jsonrpc": "2.0", "id": message_id, "result": result})
        except Exception as exc:
            traceback.print_exc(file=sys.stderr)
            _error(message_id, -32000, f"{type(exc).__name__}: {exc}")
        finally:
            log(f"{method} {int((time.perf_counter() - started) * 1000)}ms")

    if on_shutdown is not None:
        try:
            on_shutdown(ctx)
        except Exception:
            traceback.print_exc(file=sys.stderr)
    log("exit")