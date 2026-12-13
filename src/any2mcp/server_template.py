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


class Session:
    def __init__(self, target: dict, agent_source: str, log_path: Path | None = None):
        self.target = target
        self.agent_source = agent_source
        self.log_path = log_path
        self.device = None
        self.session = None
        self.script = None
        self.pid = None
        self.spawned = False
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
        self.script = self.session.create_script(self.agent_source)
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

    def call_tool(self, name: str, args: dict):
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
                res = await anyio.to_thread.run_sync(session.call_tool, params.name, args)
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
