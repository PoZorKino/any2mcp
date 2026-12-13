import json
import os
from pathlib import Path
from typing import Any

import anyio
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.server.mcpserver.utilities.types import Image

from .server_template import Session, split_image
from .verify import verify_server
from .workspace import LANG_RUNNERS, Workspace

INSTRUCTIONS = """any2mcp turns a running program into an MCP server.
Loop: target -> info -> catalog/run_js to explore live state -> pump (for games) -> save_tool for each tool -> build -> verify.
run_js and tool bodies are JavaScript running inside the target through frida. Helpers:
N (native): N.sym(name, module?), N.rel(module, offset), N.read(addr|symbol, type, offset?), N.write(addr|symbol, type, value, offset?),
  N.struct(addr, {field: [type, offset]}), N.call(symbol, ret, [argTypes], [args], module?), N.chain(base, [offsets]); types: """ + "int uint s64 u64 float double bool u8 s8 u16 s16 pointer cstring cstringptr utf16" + """
M (mono/unity): M.cls("Ns.Class"), M.get(target, "fieldOrProperty"), M.set(target, name, value), M.call(target, "Method", ...args), M.new("Ns.Class", ...ctorArgs),
  M.list(arrayOrList), M.find(items, "ClassName"), M.first(items, "ClassName"), M.is(obj, "ClassName"), M.dump(obj, depth), M.str(obj).
  target = class name string, M.cls(...) or an object. structs come back as objects; set a struct with a plain {X:1,Y:2}.
snapshot(code) + diff() show which fields change when something happens, the fastest way to find the field you want.
G (graphics + input, OpenGL / SDL games): G.screenshot({maxWidth}) returns an image, G.hold(keys, frames) / G.tap(keys) press keys. Both need a pump on the render thread, pump(kind="auto").
emit(type, data) records an event the agent can read later with get_events. M.hook / N.hook run a callback when the program calls a method/function.
With a pump set, a snippet or tool can return a Promise: waitFrames(n) resolves after n game frames, onFrame(fn) runs fn every frame while it returns true.
P (python: Ren'Py, pygame, any app with CPython inside): P.run(pythonCode, args) runs python in the program's __main__ with the GIL held and returns the result as JSON.
  For python programs, save tools with lang="python": the body is python, `args` is a dict, use return or a bare expression.
Net (.NET 5+ / CoreCLR apps and games, through the app's own hostfxr): Net.get("Ns.Type", "StaticField"), Net.get(obj, "Field"), Net.set, Net.call(target, "Method", ...args),
  Net.new("Ns.Type", ...args), Net.list(collection), Net.find/first, Net.dump(obj, depth), Net.str, Net.types(query) to search types, Net.members("Ns.Type"). Reflection, private members work.
J (java / jvm games): J.cls("pkg.Class"), J.get(target, "field"), J.set(target, "field", value), J.call(target, "method", ...args), J.new("pkg.Class", ...args),
  J.list(collectionOrArray), J.find/first(items, "ClassName"), J.is, J.dump(obj, depth), J.str(obj). Uses reflection, private fields work. Inner classes are "pkg.Outer$Inner".
L (lua: LOVE, LuaJIT or Lua 5.x games): pump(kind="lua") hooks the game's lua_pcall, then L.run(luaCode, args) / run_lua run lua in the game's
  own lua_State between its calls and return the result as JSON. Save lua tools with lang="lua": `args` is a lua table.
A snippet can be an expression or a function body with return. Tool bodies get their input in `args`.
Games are not thread safe: before calling game code, set a pump on a per-frame method so calls run on the game thread."""

mcp = MCPServer("any2mcp", instructions=INSTRUCTIONS)
STATE: dict[str, Any] = {"ws": None, "session": None}


def ws() -> Workspace:
    if STATE["ws"] is None:
        raise ToolError("no target yet, call target first")
    return STATE["ws"]


def session() -> Session:
    if STATE["session"] is None:
        w = ws()
        from .workspace import NET_HELPER

        STATE["session"] = Session(w.target(), w.agent(), w.path / "target.log", helper_dir=NET_HELPER.parent)
    return STATE["session"]


def reload():
    if STATE["session"] is not None:
        STATE["session"].reload(ws().agent())


async def blocking(fn, *args):
    try:
        return await anyio.to_thread.run_sync(fn, *args)
    except ToolError:
        raise
    except Exception as e:
        raise ToolError(f"{type(e).__name__}: {e}") from e


def unwrap(res):
    if isinstance(res, dict) and "ok" in res:
        if res["ok"]:
            return res.get("value")
        raise ToolError(res.get("error"))
    return res


def default_root() -> Path:
    return Path(os.environ.get("ANY2MCP_HOME", Path.cwd() / "any2mcp-servers"))


@mcp.tool()
async def doctor() -> list[dict]:
    """Check the setup before starting: frida, uv, ptrace permissions, display. Each failing check has a fix."""
    from .doctor import run

    return await blocking(run)


@mcp.tool()
async def target(
    name: str,
    spawn: list[str] | None = None,
    cwd: str | None = None,
    attach: str | None = None,
    env: dict[str, str] | None = None,
    startup_wait: float = 0,
    workspace: str | None = None,
) -> dict:
    """Pick the program to turn into an MCP server and start it (or attach to it).
    name: short snake_case name for the generated server, like my_game.
    spawn: argv to launch it, like ["./MyGame.x86_64"]; cwd: its working dir.
    attach: process name or pid to attach to when it is already running (tried before spawn). Only set it on purpose:
    attaching by name picks the first process with that name.
    startup_wait: seconds to wait after spawning before talking to it.
    An existing workspace with this name is reopened and keeps its tools."""
    path = Path(workspace) if workspace else default_root() / name
    w = Workspace(path)
    t = w.target() if w.exists() else {}
    t.update({"name": name})
    for key, val in (("spawn", spawn), ("cwd", cwd), ("attach", attach), ("env", env)):
        if val is not None:
            t[key] = val
    if startup_wait:
        t["startup_wait"] = startup_wait
    if not t.get("spawn") and not t.get("attach"):
        raise ValueError("give spawn or attach")
    w.create(t)
    if STATE["session"] is not None:
        await blocking(STATE["session"].stop)
    STATE["ws"] = w
    STATE["session"] = None
    info = await blocking(lambda: session().info())
    return {"workspace": str(w.path), "target": t, "info": info, "tools": [x["name"] for x in w.tools()]}


@mcp.tool()
async def info() -> dict:
    """Process info: arch, main module, loaded modules, detected runtimes (mono, il2cpp, source-engine, lua, native), saved tools, pump state."""
    return await blocking(lambda: session().info())


@mcp.tool()
async def catalog(query: str = "", kind: str = "auto", module: str | None = None, limit: int = 60, refresh: bool = False) -> dict:
    """Search what the target contains. kind: mono (classes, fields, properties, methods of game assemblies),
    native (exports and symbols of a module, main module by default), or auto.
    query: space separated words that must all appear, like "player health" or "Player Die".
    The full mono catalog is cached in the workspace as catalog-mono.json."""
    s = session()
    if kind == "auto":
        rts = (await blocking(s.info))["runtimes"]
        kind = "mono" if "mono" in rts else "native"
    if kind == "native":
        rows = unwrap(await blocking(s.catalog, "native", {"query": query, "module": module, "limit": limit}))
        return {"kind": "native", "results": rows}
    cache = ws().path / "catalog-mono.json"
    if refresh or not cache.exists():
        data = unwrap(await blocking(s.catalog, "mono", {}))
        cache.write_text(json.dumps(data))
    data = json.loads(cache.read_text())
    words = [w.lower() for w in query.split()]
    out = []
    for img in data["catalog"]:
        for c in img["classes"]:
            head = c["name"] + (" : " + c["parent"] if c["parent"] else "")
            members = [("field", m) for m in c["fields"]] + [("prop", m) for m in c["props"]] + [("method", m) for m in c["methods"]]
            if all(w in head.lower() for w in words):
                out.append({"class": head, "image": img["image"], "members": len(members)})
            else:
                for kind_, m in members:
                    hay = (c["name"] + " " + m).lower()
                    if words and all(w in hay for w in words):
                        out.append({"class": c["name"], kind_: m})
            if len(out) >= limit:
                return {"kind": "mono", "results": out, "truncated": True}
    return {"kind": "mono", "results": out, "images": data["images"]}


@mcp.tool()
async def members(class_name: str) -> dict:
    """All fields, properties and methods of one mono class from the cached catalog."""
    cache = ws().path / "catalog-mono.json"
    if not cache.exists():
        await catalog(kind="mono", limit=1)
    data = json.loads(cache.read_text())
    for img in data["catalog"]:
        for c in img["classes"]:
            if c["name"] == class_name or c["name"].split(".")[-1] == class_name:
                return c
    raise ToolError(f"class {class_name} not in the catalog")


@mcp.tool()
async def scan(value: float, type: str = "int", module: str | None = None) -> dict:
    """Find where a value you can see in the program lives in memory, like a cheat engine first scan.
    type: int, uint, float, double, s64, u8, s16... module limits the scan to one module's data (stable addresses).
    Then change the value in the program and narrow it down with scan_next."""
    return unwrap(await blocking(session().memscan, "scan", {"value": value, "type": type, "module": module}))


@mcp.tool()
async def scan_next(value: float | None = None, test: str | None = None) -> dict:
    """Narrow the last scan: give the new value, or test = changed, unchanged, increased, decreased.
    Results in a module (stable: true) keep their offset across restarts, use N.rel(module, offset) in tools.
    Heap results move between runs: find the struct around them and a pointer to it before saving a tool."""
    t: Any = value if value is not None else test
    if t is None:
        raise ToolError("give value or test")
    return unwrap(await blocking(session().memscan, "next", {"test": t}))


@mcp.tool()
async def scan_pointers(address: str, max_offset: int = 1024, depth: int = 2, module: str | None = None) -> dict:
    """Find a stable way to reach a heap address (one with stable: false) after restarts: pointer chains that start
    at a fixed offset in a module (main module by default) and follow up to depth pointers, each landing at most max_offset
    bytes before the next step. Every returned chain was checked live. Put its `use` expression in a tool."""
    return unwrap(await blocking(session().memscan, "pointers", {"address": address, "maxOffset": max_offset, "depth": depth, "module": module}))


@mcp.tool()
async def scan_results(limit: int = 50) -> dict:
    """Current scan candidates with their live values and where they live."""
    return unwrap(await blocking(session().memscan, "results", {"limit": limit}))


@mcp.tool()
async def run_js(code: str, args: dict | None = None) -> str:
    """Run a JavaScript snippet inside the target and return its value as JSON. Uses the pump when one is set."""
    return json.dumps(unwrap(await blocking(session().eval_js, code, args or {})), ensure_ascii=False, indent=1)


@mcp.tool()
async def run_py(code: str, args: dict | None = None) -> str:
    """Run python inside a program that embeds CPython (Ren'Py, pygame games, python apps). Expression or body with return.
    Globals persist in __main__, so imports and helper functions stay around between calls."""
    return json.dumps(unwrap(await blocking(session().eval_js, "P.run(args.code, args.args)", {"code": code, "args": args or {}})), ensure_ascii=False, indent=1)


STANDARD_TOOLS = {
    "screenshot": {
        "name": "screenshot",
        "description": "what the game shows right now, as an image",
        "params": {"max_width": {"type": "integer", "description": "pixels, default 640"}},
        "readonly": True,
        "example": {},
        "js": "return G.screenshot({maxWidth: args.max_width || 640})",
    },
    "press_keys": {
        "name": "press_keys",
        "description": "hold keys for some frames, then let go. keys like left, right, up, down, space, return, escape, a-z, 0-9, shift, ctrl",
        "params": {"keys": {"type": "array", "items": {"type": "string"}}, "frames": {"type": "integer", "description": "60 = about 1 second, default 6"}},
        "required": ["keys"],
        "readonly": False,
        "js": "return G.hold(args.keys, args.frames || 6)",
    },
}


@mcp.tool()
async def screenshot(max_width: int = 640) -> list:
    """See what the program shows right now (OpenGL games). Needs a pump on the render thread: pump(kind="auto")."""
    res = unwrap(await blocking(session().eval_js, "G.screenshot({maxWidth: args.w})", {"w": max_width}))
    data, rest = split_image(res)
    return [Image(data=data, format="png"), json.dumps(rest)]


@mcp.tool()
async def press(keys: list[str], frames: int = 6) -> dict:
    """Hold keys in an SDL game for some frames (60 = about a second), then release. Works for games that read
    SDL keyboard state or SDL key events. Needs a pump: pump(kind="auto")."""
    return unwrap(await blocking(session().eval_js, "G.hold(args.keys, args.frames)", {"keys": keys, "frames": frames}))


@mcp.tool()
async def add_standard_tools(screenshot: bool = True, keys: bool = True) -> dict:
    """Save the generic screenshot and press_keys tools into the generated server, for games where you can't
    (or don't need to) read internal state. Combine them with your own state tools."""
    w = ws()
    for name, on in (("screenshot", screenshot), ("press_keys", keys)):
        if on:
            w.upsert_tool(dict(STANDARD_TOOLS[name]))
    await blocking(reload)
    return {"tools": [t["name"] for t in w.tools()]}


SNAPSHOTS: dict[str, dict] = {}


def deep_diff(a, b, path="", out=None, limit=150):
    out = [] if out is None else out
    if len(out) >= limit:
        return out
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b), key=str):
            p = f"{path}.{k}" if path else str(k)
            if k not in a:
                out.append({"path": p, "added": b[k]})
            elif k not in b:
                out.append({"path": p, "removed": a[k]})
            else:
                deep_diff(a[k], b[k], p, out, limit)
    elif isinstance(a, list) and isinstance(b, list):
        for i in range(max(len(a), len(b))):
            p = f"{path}[{i}]"
            if i >= len(a):
                out.append({"path": p, "added": b[i]})
            elif i >= len(b):
                out.append({"path": p, "removed": a[i]})
            else:
                deep_diff(a[i], b[i], p, out, limit)
    elif a != b:
        entry = {"path": path or "(value)", "before": a, "after": b}
        if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool):
            entry["delta"] = round(b - a, 6)
        out.append(entry)
    return out


async def run_snippet(code: str, lang: str, args: dict | None):
    if lang == "node":
        return unwrap(await blocking(session().node_eval, code, args or {}))
    if lang in LANG_RUNNERS:
        return unwrap(await blocking(session().eval_js, f"{LANG_RUNNERS[lang]}(args.code, args.args)", {"code": code, "args": args or {}}))
    if lang != "js":
        raise ToolError(f"unknown lang {lang}, use js or one of {', '.join(LANG_RUNNERS)}")
    return unwrap(await blocking(session().eval_js, code, args or {}))


@mcp.tool()
async def snapshot(code: str, name: str = "default", lang: str = "js", args: dict | None = None) -> dict:
    """Remember the result of a snippet so diff can show what changed later. Good snippets: M.dump(player, 1),
    N.dwords(address, 64) or N.floats(address, 64) for a raw memory block, vars(game.player) with lang=python.
    Then do something in the program (press a key, call a tool, let time pass) and call diff with the same name."""
    value = await run_snippet(code, lang, args)
    SNAPSHOTS[name] = {"code": code, "lang": lang, "args": args or {}, "value": value}
    return {"saved": name, "size": len(json.dumps(value))}


@mcp.tool()
async def diff(name: str = "default", keep: bool = False) -> dict:
    """Run the snapshot's snippet again and list every field that changed (path, before, after, delta).
    The new result becomes the snapshot unless keep is true, so repeated diffs show step by step changes."""
    snap = SNAPSHOTS.get(name)
    if not snap:
        raise ToolError(f"no snapshot named {name}")
    value = await run_snippet(snap["code"], snap["lang"], snap["args"])
    changes = deep_diff(snap["value"], value)
    if not keep:
        snap["value"] = value
    return {"name": name, "changed": len(changes), "changes": changes}


@mcp.tool()
async def run_code(lang: str, code: str, args: dict | None = None) -> str:
    """Run code in the program's own language: python, lua, tcl, perl, scheme (guile), bash, zsh, vim (vimscript), node, or js.
    node runs in the program's main JS context through node's built-in inspector (SIGUSR1), require works there.
    Interpreters that sit in an event loop need pump(kind="idle") first, lua games need pump(kind="lua").
    Tools in these languages: save_tool(..., lang=same name). `args` is available in each language
    (tcl: array args(key), shells: $arg_key, vim: g:args, scheme: alist args)."""
    return json.dumps(await run_snippet(code, lang, args), ensure_ascii=False, indent=1)


@mcp.tool()
async def run_lua(code: str, args: dict | None = None) -> str:
    """Run lua inside a game that embeds Lua or LuaJIT (LOVE games and many others). Expression or body with return.
    Needs pump(kind="lua") first so any2mcp can grab the game's lua_State."""
    return json.dumps(unwrap(await blocking(session().eval_js, "L.run(args.code, args.args)", {"code": code, "args": args or {}})), ensure_ascii=False, indent=1)


@mcp.tool()
async def pump(kind: str, class_name: str | None = None, method: str | None = None, symbol: str | None = None, module: str | None = None, address: str | None = None, symbols: list[str] | None = None) -> dict:
    """Run every tool call on the target's own main thread, inside a function it calls every frame.
    kind=mono: class_name + method, like Microsoft.Xna.Framework.Game + Tick. kind=native: symbol (+module). kind=address: address.
    kind=auto: the first present/swap call that exists (SDL_GL_SwapWindow, glXSwapBuffers, eglSwapBuffers, vkQueuePresentKHR...), works for most rendered games; symbols overrides the list.
    kind=lua: the game's lua_pcall, for lua games; it also captures the lua_State run_lua needs.
    kind=idle: the main thread's event loop wait (poll, epoll, select, sleep), capped at 50ms, for interpreters and apps
    that sit in an event loop (tcl, perl, guile, zsh, vim, neovim...).
    kind=bash: bash's execute_command, the spot where bash runs the next command, safe for running bash code.
    kind=off removes it."""
    w = ws()
    t = w.target()
    if kind == "off":
        t.pop("pump", None)
    elif kind == "mono":
        t["pump"] = {"kind": "mono", "class": class_name, "method": method}
    elif kind == "native":
        t["pump"] = {"kind": "native", "symbol": symbol, "module": module}
    elif kind == "address":
        t["pump"] = {"kind": "address", "address": address}
    elif kind == "lua":
        t["pump"] = {"kind": "lua"}
    elif kind == "idle":
        t["pump"] = {"kind": "idle"}
    elif kind == "bash":
        t["pump"] = {"kind": "native", "symbol": "execute_command"}
    elif kind == "auto":
        t["pump"] = {"kind": "auto", **({"symbols": symbols} if symbols else {})}
    else:
        raise ValueError("kind is mono, native, address or off")
    w.save_target(t)
    s = session()
    s.target = t
    await blocking(reload)
    probe = await blocking(s.eval_js, "1", {})
    return {"pump": t.get("pump"), "probe": probe}


@mcp.tool()
async def setup(js: str | None = None) -> dict:
    """JavaScript that runs once inside the program before the first tool call (on the game thread when a pump is set).
    Use it for hooks that record events: M.hook("Ns.Player", "Die", (self, args) => emit("death", {hp: M.get(self, "Health")})),
    N.hook("symbol", function (args) { emit("damage", {amount: args[0].toInt32()}) }).
    The generated server then gets a get_events tool. js=null clears it."""
    w = ws()
    t = w.target()
    if js:
        t["setup"] = js
    else:
        t.pop("setup", None)
    w.save_target(t)
    s = session()
    s.target = t
    await blocking(reload)
    probe = await blocking(s.eval_js, "1", {})
    return {"setup": bool(js), "probe": probe}


@mcp.tool()
async def events(since: int = 0, limit: int = 50) -> dict:
    """Events recorded by emit() in setup hooks or tools, newest last."""
    return await blocking(session().events, since, limit)


@mcp.tool()
async def save_tool(
    name: str,
    description: str,
    js: str,
    params: dict | None = None,
    required: list[str] | None = None,
    readonly: bool = False,
    example: dict | None = None,
    test: bool = True,
    lang: str = "js",
) -> dict:
    """Save a tool into the generated server. js is the body, with the call input in `args`.
    params is a JSON schema properties object, like {"x": {"type": "number"}}.
    readonly marks tools that only read state; verify calls those with example.
    When test is true and example is given, the tool runs once right away and its result comes back.
    lang = python, lua, tcl, perl, scheme, bash, zsh or vim makes js a body in that language instead."""
    w = ws()
    tool = {"name": name, "description": description, "params": params or {}, "required": required or [], "readonly": readonly, "js": js}
    if lang in LANG_RUNNERS or lang == "node":
        tool["lang"] = lang
    elif lang != "js":
        raise ToolError(f"unknown lang {lang}")
    if example is not None:
        tool["example"] = example
    w.upsert_tool(tool)
    await blocking(reload)
    out: dict[str, Any] = {"saved": name, "tools": [t["name"] for t in w.tools()]}
    if test and example is not None:
        out["test"] = await blocking(session().call_tool, name, example, tool)
    return out


@mcp.tool()
async def list_tools() -> list[dict]:
    """Tools saved so far."""
    return ws().tools()


@mcp.tool()
async def delete_tool(name: str) -> dict:
    """Remove a saved tool."""
    removed = ws().delete_tool(name)
    await blocking(reload)
    return {"removed": removed}


@mcp.tool()
async def build() -> dict:
    """Write the standalone server (server.py, agent.js, target.json, tools.json, README.md) into the workspace."""
    w = ws()
    server = w.build()
    return {"server": str(server), "add": w.add_command(), "tools": len(w.tools())}


@mcp.tool()
async def verify_setup(steps: list[dict]) -> dict:
    """Tool calls verify makes before checking, for programs that start in a menu.
    Each step is {"tool": name, "args": {...}, "wait": seconds}, like [{"tool": "start_chapter", "args": {"chapter": 1}, "wait": 6}]."""
    w = ws()
    t = w.target()
    t["verify_setup"] = steps
    w.save_target(t)
    return {"verify_setup": steps}


@mcp.tool()
async def verify(call_all: bool = False) -> dict:
    """Build, then start the generated server over stdio like a real client would: list tools, check schemas,
    call every readonly tool with its example (call_all also runs the others).
    Detaches first so the server can attach; a target any2mcp spawned is closed, the server spawns its own."""
    w = ws()
    w.build()
    if STATE["session"] is not None:
        await blocking(STATE["session"].stop, True)
        STATE["session"] = None
    return await verify_server(w.path, call_all=call_all)


@mcp.tool()
async def log(lines: int = 40) -> str:
    """Last lines of the target's stdout/stderr and agent errors."""
    p = ws().path / "target.log"
    if not p.exists():
        return ""
    return "\n".join(p.read_text(errors="replace").splitlines()[-lines:])


@mcp.tool()
async def stop(kill: bool = False) -> dict:
    """Detach from the target. kill also ends it if any2mcp spawned it."""
    if STATE["session"] is not None:
        await blocking(STATE["session"].stop, kill)
        STATE["session"] = None
    return {"stopped": True}


def main():
    mcp.run()
