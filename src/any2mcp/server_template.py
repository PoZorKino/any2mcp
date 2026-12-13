# /// script
# requires-python = ">=3.11"
# dependencies = ["frida>=17,<18", "mcp>=2.3,<3"]
# ///
import base64
import json
import os
import struct
import sys
import threading
import time
import zlib
from pathlib import Path

import frida

HERE = Path(__file__).resolve().parent


class TargetError(RuntimeError):
    pass


class MiniWebSocket:
    def __init__(self, url: str, timeout: float = 30):
        import socket
        from urllib.parse import urlparse

        u = urlparse(url)
        self.sock = socket.create_connection((u.hostname, u.port or 80), timeout=timeout)
        key = base64.b64encode(os.urandom(16)).decode()
        path = u.path + (("?" + u.query) if u.query else "")
        req = f"GET {path} HTTP/1.1\r\nHost: {u.hostname}:{u.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
        self.sock.sendall(req.encode())
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise TargetError("websocket handshake failed")
            head += chunk
        if b" 101 " not in head.split(b"\r\n", 1)[0]:
            raise TargetError("websocket handshake refused: " + head.split(b"\r\n", 1)[0].decode(errors="replace"))
        self.buf = head.split(b"\r\n\r\n", 1)[1]

    def send(self, text: str):
        data = text.encode()
        mask = os.urandom(4)
        n = len(data)
        if n < 126:
            header = struct.pack("!BB", 0x81, 0x80 | n)
        elif n < 65536:
            header = struct.pack("!BBH", 0x81, 0x80 | 126, n)
        else:
            header = struct.pack("!BBQ", 0x81, 0x80 | 127, n)
        self.sock.sendall(header + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def _read(self, n: int) -> bytes:
        while len(self.buf) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise TargetError("websocket closed")
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def recv(self) -> str:
        parts = []
        while True:
            b1, b2 = self._read(2)
            n = b2 & 0x7F
            if n == 126:
                n = struct.unpack("!H", self._read(2))[0]
            elif n == 127:
                n = struct.unpack("!Q", self._read(8))[0]
            if b2 & 0x80:
                mask = self._read(4)
                payload = bytes(b ^ mask[i % 4] for i, b in enumerate(self._read(n)))
            else:
                payload = self._read(n)
            op = b1 & 0x0F
            if op == 0x8:
                raise TargetError("websocket closed by the program")
            if op == 0x9:
                continue
            parts.append(payload)
            if b1 & 0x80:
                return b"".join(parts).decode("utf-8", "replace")

    def close(self):
        try:
            self.sock.close()
        except OSError:
            pass


class NodeInspector:
    def __init__(self, pid: int, log_path: Path | None):
        self.pid = pid
        self.log_path = log_path
        self.ws = None
        self.seq = 0
        self.log_offset = log_path.stat().st_size if log_path and log_path.exists() else 0

    def _ws_url(self, wait: float = 6.0) -> str:
        import re
        import signal
        import urllib.request

        deadline = time.time() + wait
        signalled = False
        while time.time() < deadline:
            if self.log_path and self.log_path.exists():
                with open(self.log_path, "rb") as f:
                    f.seek(self.log_offset)
                    fresh = f.read().decode(errors="replace")
                found = re.findall(r"Debugger listening on (ws://\S+)", fresh)
                if found:
                    return found[-1]
            for port in (9229,):
                try:
                    with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=0.5) as r:
                        for item in json.loads(r.read()):
                            if item.get("webSocketDebuggerUrl") and str(self.pid) in (item.get("title", "") + item.get("description", "")) or item.get("type") == "node":
                                return item["webSocketDebuggerUrl"]
                except OSError:
                    pass
            if not signalled:
                os.kill(self.pid, signal.SIGUSR1)
                signalled = True
            time.sleep(0.2)
        raise TargetError("node inspector did not open (is this node or electron with inspect disabled?)")

    def call(self, method: str, params: dict) -> dict:
        if self.ws is None:
            self.ws = MiniWebSocket(self._ws_url())
            self.call("Runtime.enable", {})
        self.seq += 1
        my = self.seq
        self.ws.send(json.dumps({"id": my, "method": method, "params": params}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == my:
                if "error" in msg:
                    raise TargetError(f"{method}: {msg['error'].get('message')}")
                return msg.get("result", {})

    def evaluate(self, code: str, args: dict | None = None):
        a = json.dumps(args or {})
        for expr in (f"(async (args) => ({code}\n))({a})", f"(async (args) => {{ {code}\n }})({a})"):
            res = self.call("Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True, "includeCommandLineAPI": True, "replMode": False})
            exc = res.get("exceptionDetails")
            if exc:
                text = (exc.get("exception") or {}).get("description") or exc.get("text", "error")
                if "SyntaxError" in text and expr.startswith("(async (args) => ("):
                    continue
                raise TargetError("node: " + text)
            return res.get("result", {}).get("value")
        return None

    def close(self):
        if self.ws:
            self.ws.close()
            self.ws = None


class Session:
    def __init__(self, target: dict, agent_source: str, log_path: Path | None = None, helper_dir: Path | None = None):
        self.target = target
        self.helper_dir = helper_dir or HERE
        self.agent_source = agent_source
        self.log_path = log_path
        self.device = None
        self.session = None
        self.script = None
        self.pid = None
        self.spawned = False
        self.node = None
        self.lock = threading.RLock()

    def _log(self, text: str):
        if not self.log_path:
            return
        with open(self.log_path, "a", encoding="utf-8", errors="replace") as f:
            f.write(text)

    def _on_output(self, pid, fd, data):
        if data:
            self._log(data.decode("utf-8", "replace"))

    def _on_message(self, message, data):
        if message.get("type") == "error":
            self._log("[agent error] " + message.get("stack", message.get("description", "")) + "\n")
        elif message.get("type") == "log":
            self._log("[agent] " + str(message.get("payload")) + "\n")

    def _find_running(self):
        want = self.target.get("attach")
        if want is None:
            return None
        if isinstance(want, int) or str(want).isdigit():
            return int(want)
        for p in self.device.enumerate_processes():
            if p.name == want:
                return p.pid
        return None

    def alive(self) -> bool:
        return self.session is not None and not self.session.is_detached

    def start(self):
        with self.lock:
            if self.alive():
                return
            self.device = frida.get_local_device()
            self.device.on("output", self._on_output)
            pid = self._find_running()
            if pid is not None:
                try:
                    self.session = self.device.attach(pid)
                except frida.PermissionDeniedError as e:
                    raise TargetError(
                        f"can't attach to pid {pid}: {e}. on linux run "
                        "`echo 0 | sudo tee /proc/sys/kernel/yama/ptrace_scope` or let any2mcp spawn the target"
                    ) from e
                self.pid = pid
                self.spawned = False
                self._load()
                return
            spawn = self.target.get("spawn")
            if not spawn:
                raise TargetError(f"{self.target.get('attach')} is not running and no spawn command is set")
            env = None
            if self.target.get("env"):
                env = {**os.environ, **self.target["env"]}
            spawn = [os.path.expanduser(spawn[0]), *spawn[1:]]
            cwd = os.path.expanduser(self.target["cwd"]) if self.target.get("cwd") else None
            self.pid = self.device.spawn(spawn, cwd=cwd, env=env, stdio="pipe")
            self.spawned = True
            self.session = self.device.attach(self.pid)
            self._load()
            self.device.resume(self.pid)
            wait = float(self.target.get("startup_wait", 0))
            if wait:
                time.sleep(wait)

    def _load(self):
        helper = str((self.helper_dir / "Any2Mcp.Helper.dll").resolve())
        self.script = self.session.create_script(self.agent_source.replace("__ANY2MCP_NET_HELPER__", helper.replace("\\", "\\\\")))
        self.script.on("message", self._on_message)
        self.script.load()

    def reload(self, agent_source: str):
        with self.lock:
            self.agent_source = agent_source
            if not self.alive():
                return
            try:
                self.script.unload()
            except frida.InvalidOperationError:
                pass
            self._load()

    def _rpc(self, fn, *args):
        self.start()
        try:
            return fn(*args)
        except frida.InvalidOperationError:
            self.session = None
            self.start()
            return fn(*args)

    def status(self) -> dict:
        running = self.alive()
        return {"running": running, "pid": self.pid if running else None, "spawned": self.spawned if running else None}

    def restart(self) -> dict:
        with self.lock:
            was = self.pid
            self.stop(kill=True)
            self.start()
            return {"restarted": True, "old_pid": was, "pid": self.pid, "spawned": self.spawned}

    def info(self):
        return self._rpc(lambda: self.script.exports_sync.info())

    def node_eval(self, code: str, args: dict | None = None):
        self.start()
        with self.lock:
            if self.node is None or self.node.pid != self.pid:
                self.node = NodeInspector(self.pid, self.log_path)
            try:
                return {"ok": True, "value": self.node.evaluate(code, args)}
            except TargetError as e:
                return {"ok": False, "error": str(e)}

    def call_tool(self, name: str, args: dict, tool: dict | None = None):
        if tool and tool.get("lang") == "node":
            return self.node_eval(tool["js"], args)
        return self._rpc(lambda: self.script.exports_sync.call_tool(name, args))

    def eval_js(self, src: str, args: dict | None = None):
        return self._rpc(lambda: self.script.exports_sync.eval_js(src, args or {}))

    def events(self, since: int = 0, limit: int = 100):
        return self._rpc(lambda: self.script.exports_sync.events(since, limit))

    def memscan(self, op: str, args: dict):
        return self._rpc(lambda: self.script.exports_sync.memscan(op, args))

    def catalog(self, kind: str, opts: dict):
        return self._rpc(lambda: self.script.exports_sync.catalog(kind, opts))

    def stop(self, kill: bool = False):
        with self.lock:
            if self.node:
                self.node.close()
                self.node = None
            if self.session and not self.session.is_detached:
                try:
                    self.session.detach()
                except frida.InvalidOperationError:
                    pass
            if kill and self.spawned and self.pid:
                try:
                    self.device.kill(self.pid)
                except frida.ProcessNotFoundError:
                    pass
            self.session = None


def png(width: int, height: int, rgb: bytes) -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    row = width * 3
    raw = b"".join(b"\x00" + rgb[y * row:(y + 1) * row] for y in range(height))
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b"")


def split_image(value):
    if isinstance(value, dict) and isinstance(value.get("$image"), dict):
        img = value["$image"]
        data = png(img["width"], img["height"], base64.b64decode(img["rgb"]))
        rest = {k: v for k, v in value.items() if k != "$image"}
        rest["image"] = {"width": img["width"], "height": img["height"], "source": img.get("source")}
        return data, rest
    return None, value


def input_schema(tool: dict) -> dict:
    return {
        "type": "object",
        "properties": tool.get("params", {}),
        "required": tool.get("required", []),
    }


def main():
    import anyio
    import mcp_types as types
    from mcp.server.lowlevel import Server
    from mcp.server.stdio import stdio_server

    target = json.loads((HERE / "target.json").read_text())
    tools = json.loads((HERE / "tools.json").read_text())
    agent = (HERE / "agent.js").read_text()
    if target.get("setup") and not any(t["name"] == "get_events" for t in tools):
        tools.append({
            "name": "get_events",
            "description": "things that happened in the program since the last check (hooks), newest last. pass the `last` you got back as since",
            "params": {"since": {"type": "integer"}, "limit": {"type": "integer"}},
            "readonly": True,
            "builtin": True,
        })
    builtins = {
        "target_status": {
            "name": "target_status",
            "description": "is the program running, its pid, and whether this server launched it",
            "params": {},
            "readonly": True,
            "builtin": True,
        },
        "target_restart": {
            "name": "target_restart",
            "description": "close the program if this server launched it and start it again (after a crash or a stuck state). tools keep working afterwards",
            "params": {},
            "readonly": False,
            "builtin": True,
        },
    }
    for name, spec in builtins.items():
        if not any(t["name"] == name for t in tools):
            tools.append(spec)
    by_name = {t["name"]: t for t in tools}
    session = Session(target, agent, HERE / "target.log")

    async def list_tools(ctx, params):
        return types.ListToolsResult(
            tools=[
                types.Tool(
                    name=t["name"],
                    description=t.get("description", ""),
                    input_schema=input_schema(t),
                    annotations=types.ToolAnnotations(read_only_hint=bool(t.get("readonly"))),
                )
                for t in tools
            ]
        )

    async def call_tool(ctx, params):
        if params.name not in by_name:
            raise ValueError(f"unknown tool {params.name}")
        args = params.arguments or {}
        try:
            if params.name == "target_status":
                res = {"ok": True, "value": session.status()}
            elif params.name == "target_restart":
                res = {"ok": True, "value": await anyio.to_thread.run_sync(session.restart)}
            elif by_name[params.name].get("builtin"):
                session.start()
                await anyio.to_thread.run_sync(session.eval_js, "1", {})
                res = {"ok": True, "value": await anyio.to_thread.run_sync(session.events, int(args.get("since", 0)), int(args.get("limit", 50)))}
            else:
                res = await anyio.to_thread.run_sync(session.call_tool, params.name, args, by_name[params.name])
        except Exception as e:
            res = {"ok": False, "error": f"{type(e).__name__}: {e}"}
        if res.get("ok"):
            image, value = split_image(res.get("value"))
            content = [types.TextContent(text=json.dumps(value, ensure_ascii=False, indent=1))]
            if image:
                content.insert(0, types.ImageContent(data=base64.b64encode(image).decode(), mime_type="image/png"))
            return types.CallToolResult(content=content)
        return types.CallToolResult(content=[types.TextContent(text=res.get("error", "failed"))], is_error=True)

    server = Server(target.get("name", "any2mcp-target"), on_list_tools=list_tools, on_call_tool=call_tool)

    async def run():
        async with stdio_server() as (r, w):
            await server.run(r, w, server.create_initialization_options())

    try:
        anyio.run(run)
    finally:
        session.stop(kill=bool(target.get("kill_on_exit")) or os.environ.get("ANY2MCP_KILL_ON_EXIT") == "1")


if __name__ == "__main__":
    sys.exit(main())
