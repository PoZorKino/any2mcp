import asyncio
import os
import re
import shutil
import sys
from pathlib import Path

import pytest

from conftest import EXAMPLES, explore




def last_int(text: str, key: str) -> int:
    return int(re.findall(rf"{key}=(\d+)", text)[-1])


@pytest.mark.anyio
async def test_native_symbols(native_toys, explore_home):
    async with explore(explore_home) as ex:
        info = await ex.call("target", name="toy", spawn=[str(native_toys / "toy")], cwd=str(native_toys))
        assert "native" in info["info"]["runtimes"]
        names = [r["name"] for r in (await ex.call("catalog", kind="native", query="dam"))["results"]]
        assert "damage" in names
        player = await ex.call("run_js", code='N.struct("player", {hp: ["int", 0], name: ["cstring", 16]})')
        assert player == {"hp": 100, "name": "hero"}
        await ex.call("pump", kind="native", symbol="tick")
        await ex.call("save_tool", name="get_hp", description="hp", readonly=True, example={}, js='return N.read("player", "int")')
        res = await ex.call("save_tool", name="damage", description="hurt", params={"amount": {"type": "integer"}}, required=["amount"],
                            js='N.call("damage", "void", ["int"], [args.amount]); return N.read("player", "int")', example={"amount": 7})
        assert res["test"] == {"ok": True, "value": 93}
        report = await ex.call("verify")
        assert report["ok"], report


@pytest.mark.anyio
async def test_scan_and_pointer_chain(native_toys, explore_home):
    async with explore(explore_home) as ex:
        await ex.call("target", name="heap", spawn=[str(native_toys / "heaptoy")], cwd=str(native_toys))
        await asyncio.sleep(2.2)
        ammo = last_int(await ex.call("log", lines=3), "ammo")
        found = await ex.call("scan", value=ammo, type="int")
        assert found["found"] > 0
        left = found["found"]
        for _ in range(3):
            if left <= 2:
                break
            await asyncio.sleep(2.1)
            left = (await ex.call("scan_next", test="decreased"))["left"]
        results = (await ex.call("scan_results", limit=5))["results"]
        heap = [r for r in results if not r["stable"]]
        assert heap
        chains = await ex.call("scan_pointers", address=heap[0]["address"])
        assert chains["found"] > 0
        use = chains["chains"][0]["use"]
        await ex.call("save_tool", name="get_ammo", description="ammo", readonly=True, example={}, js=f'return N.read({use}, "int")')
        report = await ex.call("verify")
        assert report["ok"], report
        value = int(report["tools"][0]["result"])
        assert 0 <= value <= 99


@pytest.mark.anyio
async def test_hooks_and_events(native_toys, explore_home):
    async with explore(explore_home) as ex:
        await ex.call("target", name="hooks", spawn=[str(native_toys / "toy")], cwd=str(native_toys))
        await ex.call("pump", kind="auto", symbols=["SDL_GL_SwapWindow", "tick"])
        await ex.call("setup", js='let n = 0; N.hook("tick", null, function () { if (++n % 10 === 0) emit("tick", {n}); })')
        await asyncio.sleep(1.5)
        ev = await ex.call("events")
        assert ev["last"] >= 1
        assert ev["events"][0]["type"] == "tick"
        info = await ex.call("info")
        assert info["pump_spec"]["symbol"] == "tick"


@pytest.mark.anyio
async def test_python(explore_home):
    py = os.environ.get("ANY2MCP_TEST_PYTHON") or ("/usr/bin/python3" if os.path.exists("/usr/bin/python3") else shutil.which("python3"))
    toy = EXAMPLES / "python-toy"
    async with explore(explore_home) as ex:
        info = await ex.call("target", name="pytoy", spawn=[py, str(toy / "toy.py")], cwd=str(toy), startup_wait=1)
        if "python" not in info["info"]["runtimes"]:
            pytest.skip("this python does not export the C API")
        stats = await ex.call("run_py", code="vars(game.player)")
        assert stats["hp"] == 100
        await ex.call("save_tool", name="give_item", description="add item", params={"item": {"type": "string"}}, required=["item"], lang="python",
                      js="game.player.inventory.append(args['item'])\nreturn game.player.inventory", example={"item": "potion"})
        await ex.call("save_tool", name="get_player", description="stats", readonly=True, example={}, lang="python", js="vars(game.player)")
        report = await ex.call("verify")
        assert report["ok"], report


def mono_command():
    exe = EXAMPLES / "mono-toy" / "out" / "MonoToy.exe"
    if not exe.exists():
        return None
    kick = os.environ.get("ANY2MCP_TEST_MONO_KICKSTART")
    if kick:
        return [kick], str(Path(kick).parent)
    mono = shutil.which("mono")
    if mono:
        return [mono, str(exe)], str(exe.parent)
    return None


@pytest.mark.anyio
async def test_mono(explore_home):
    cmd = mono_command()
    if not cmd:
        pytest.skip("build examples/mono-toy and install mono (or set ANY2MCP_TEST_MONO_KICKSTART)")
    argv, cwd = cmd
    who = 'M.first(M.get(M.get("Toy.World", "Current"), "Entities"), "Player")'
    async with explore(explore_home) as ex:
        info = await ex.call("target", name="monotoy", spawn=argv, cwd=cwd, startup_wait=2)
        assert "mono" in info["info"]["runtimes"]
        await ex.call("pump", kind="mono", class_name="Toy.World", method="Tick")
        p = await ex.call("run_js", code=f"const p = {who}; M.call(p, 'Hurt', 15); M.set(p, 'Position', {{X: 42, Y: 7}}); M.set(p, 'Dashes', 3); return M.dump(p, 0)")
        assert p["Health"] == 85 and p["Dashes"] == 3 and p["Position"]["Y"] == 7
        await ex.call("setup", js='M.hook("Toy.Player", "Update", (self) => emit("update", {x: M.get(self, "Position").X}))')
        await asyncio.sleep(1)
        assert (await ex.call("events"))["last"] > 0
        await ex.call("save_tool", name="get_player", description="player", readonly=True, example={}, js=f"return M.dump({who}, 0)")
        report = await ex.call("verify")
        assert report["ok"], report


@pytest.mark.anyio
async def test_screenshot_and_keys(gl_toy, explore_home):
    import base64
    import struct
    import zlib

    async with explore(explore_home) as ex:
        await ex.call("target", name="gltoy", spawn=[str(gl_toy / "gltoy")], cwd=str(gl_toy), startup_wait=1)
        await ex.call("pump", kind="auto")
        await ex.call("screenshot")
        assert ex.images, "no image returned"
        raw = base64.b64decode(ex.images[0].data)
        assert raw[:8] == b"\x89PNG\r\n\x1a\n"
        w, h = struct.unpack(">II", raw[16:24])
        assert (w, h) == (320, 240)
        idat = raw[raw.index(b"IDAT") + 4:raw.index(b"IEND") - 8]
        pixels = zlib.decompress(idat)
        assert len(set(pixels)) > 3, "screenshot looks blank"
        await ex.call("press", keys=["right"], frames=40)
        await ex.call("press", keys=["right", "up"], frames=20)
        assert "coin!" in await ex.call("log", lines=10)
        await ex.call("add_standard_tools")
        report = await ex.call("verify")
        assert report["ok"], report


@pytest.mark.anyio
async def test_snapshot_diff(native_toys, explore_home):
    async with explore(explore_home) as ex:
        await ex.call("target", name="diff", spawn=[str(native_toys / "toy")], cwd=str(native_toys))
        await ex.call("snapshot", code='N.struct("player", {hp: ["int", 0], coins: ["int", 4], x: ["float", 8], name: ["cstring", 16]})')
        await asyncio.sleep(2.2)
        d = await ex.call("diff")
        paths = {c["path"] for c in d["changes"]}
        assert "x" in paths and "coins" in paths
        assert "hp" not in paths and "name" not in paths
        x = [c for c in d["changes"] if c["path"] == "x"][0]
        assert x["delta"] > 0
        mem = await ex.call("snapshot", name="raw", code='N.dwords("player", 8)')
        assert mem["saved"] == "raw"


def test_doctor_cli():
    import subprocess

    exe = shutil.which("any2mcp") or str(Path(sys.executable).parent / "any2mcp")
    res = subprocess.run([exe, "doctor"], capture_output=True, text=True)
    assert "frida" in res.stdout
    assert res.returncode == 0, res.stdout


@pytest.mark.anyio
async def test_lua(lua_host, explore_home):
    host, src = lua_host
    async with explore(explore_home) as ex:
        info = await ex.call("target", name="luatoy", spawn=[str(host), str(src / "game.lua")], cwd=str(src))
        assert "lua" in info["info"]["runtimes"]
        await ex.call("pump", kind="lua")
        player = await ex.call("run_lua", code="game.player")
        assert player["name"] == "knight" and player["inventory"] == ["sword", "shield"]
        out = await ex.call("run_lua", code="game.player.hp = 70\nreturn {healed = heal(5), echo = args.s}", args={"s": 'a "q" é'})
        assert out == {"healed": 75, "echo": 'a "q" é'}
        await ex.call("save_tool", name="get_player", description="player", readonly=True, example={}, lang="lua", js="game.player")
        report = await ex.call("verify")
        assert report["ok"], report


@pytest.mark.anyio
async def test_generated_server_restart(native_toys, explore_home):
    from mcp.client.session import ClientSession
    from mcp.client.stdio import StdioServerParameters, stdio_client
    import json as _json

    async with explore(explore_home) as ex:
        info = await ex.call("target", name="restart", spawn=[str(native_toys / "toy")], cwd=str(native_toys))
        await ex.call("save_tool", name="get_hp", description="hp", readonly=True, js='return N.read("player", "int")')
        built = await ex.call("build")
        await ex.call("stop", kill=True)
    server = Path(built["server"])
    uv = shutil.which("uv")
    params = StdioServerParameters(command=uv, args=["run", "--script", str(server)], cwd=str(server.parent), env={**os.environ, "ANY2MCP_KILL_ON_EXIT": "1"})
    async with stdio_client(params) as (r, w):
        async with ClientSession(r, w, read_timeout_seconds=120) as s:
            await s.initialize()
            names = {t.name for t in (await s.list_tools()).tools}
            assert {"get_hp", "target_status", "target_restart"} <= names

            async def call(name, args=None):
                res = await s.call_tool(name, args or {})
                assert not res.is_error, res.content
                return _json.loads(res.content[0].text)

            assert await call("get_hp") == 100
            st = await call("target_status")
            assert st["running"] and st["spawned"]
            first = st["pid"]
            rs = await call("target_restart")
            assert rs["pid"] != first
            assert await call("get_hp") == 100
            await call("target_restart")


@pytest.mark.anyio
async def test_jvm(java_toy, explore_home):
    java, classes = java_toy
    who = 'J.first(J.get(J.get("Game", "INSTANCE"), "entities"), "Player")'
    async with explore(explore_home) as ex:
        info = await ex.call("target", name="javatoy", spawn=[java, "-cp", str(classes), "Game"], cwd=str(classes), startup_wait=1.5)
        assert "jvm" in info["info"]["runtimes"]
        types = await ex.call("run_js", code='J.list(J.get(J.get("Game", "INSTANCE"), "entities")).map(e => e.type)')
        assert types == ["Game$Player", "Game$Zombie"]
        out = await ex.call("run_js", code=f'const p = {who}; J.call(p, "hurt", 7.5); J.set(p, "flying", true); return {{hp: J.get(p, "health"), healed: J.call(p, "heal", 3), flying: J.get(p, "flying"), inv: J.dump(p, 1).inventory}}')
        assert out == {"hp": 12, "healed": 15, "flying": True, "inv": ["pickaxe"]}
        z = await ex.call("run_js", code='J.dump(J.call(J.get("Game", "INSTANCE"), "spawn", "zombie", 5.5, 70), 1)')
        assert z["pos"] == {"$type": "Game$Vec", "x": 5.5, "y": 70}
        await ex.call("save_tool", name="get_player", description="player", readonly=True, example={}, js=f"return J.dump({who}, 1)")
        report = await ex.call("verify")
        assert report["ok"], report


SCRIPT = EXAMPLES / "script-toys"
SCRIPT_CASES = {
    "tcl": (["tclsh", str(SCRIPT / "game.tcl")], "tcl", "idle", "set player(name)", "wizard"),
    "perl": (["perl", str(SCRIPT / "game.pl")], "perl", "idle", "$main::player{name}", "rogue"),
    "scheme": (["guile", "--no-auto-compile", str(SCRIPT / "game.scm")], "scheme", "idle", "(player-ref 'name)", "monk"),
    "bash": (["bash", str(SCRIPT / "game.sh")], "bash", "bash", "echo -n $player_name", {"output": "bard", "status": 0}),
    "zsh": (["zsh", str(SCRIPT / "game.zsh")], "zsh", "idle", "echo -n $player_name", {"output": "bard", "status": 0}),
    "vim": (["vim", "-N", "-u", "NONE", "-i", "NONE", "--not-a-term", "-S", str(SCRIPT / "game.vim")], "vim", "idle", "g:game.player.name", "cleric"),
    "neovim": (["nvim", "--headless", "-u", "NONE", "-i", "NONE", "-c", "luafile " + str(SCRIPT / "game.lua")], "lua", "idle", "game.player.name", "druid"),
}


@pytest.mark.anyio
@pytest.mark.parametrize("name", list(SCRIPT_CASES))
async def test_script_runtime(name, explore_home):
    argv, lang, pump, probe, want = SCRIPT_CASES[name]
    exe = shutil.which(argv[0])
    if not exe:
        pytest.skip(f"{argv[0]} not installed")
    skip = None
    async with explore(explore_home) as ex:
        info = await ex.call("target", name="s_" + name, spawn=[exe, *argv[1:]], cwd=str(SCRIPT), startup_wait=1)
        detected = info["info"]["runtimes"]
        if name not in detected and not (name == "neovim" and "lua" in detected):
            skip = f"this {argv[0]} build does not export what any2mcp needs (detected: {detected})"
        else:
            await run_script_case(ex, lang, pump, probe, want)
    if skip:
        pytest.skip(skip)


async def run_script_case(ex, lang, pump, probe, want):
    await ex.call("pump", kind=pump)
    assert await ex.call("run_code", lang=lang, code=probe) == want
    await ex.call("save_tool", name="probe", description="probe", readonly=True, example={}, lang=lang, js=probe)
    report = await ex.call("verify")
    assert report["ok"], report


@pytest.mark.anyio
async def test_node(explore_home):
    node = shutil.which("node")
    if not node:
        pytest.skip("node not installed")
    toy = EXAMPLES / "node-toy"
    async with explore(explore_home) as ex:
        await ex.call("target", name="nodetoy", spawn=[node, "--inspect-port=0", str(toy / "game.js")], cwd=str(toy), startup_wait=0.5)
        assert (await ex.call("run_code", lang="node", code="game.player.name")) == "ranger"
        out = await ex.call("run_code", lang="node", code="game.player.arrows -= 3; return {arrows: game.player.arrows, who: args.who, os: require('os').platform()}", args={"who": "hé"})
        assert out["arrows"] == 17 and out["who"] == "hé" and out["os"]
        await ex.call("save_tool", name="get_player", description="player", readonly=True, example={}, lang="node", js="game.player")
        report = await ex.call("verify")
        assert report["ok"], report


@pytest.mark.anyio
async def test_dotnet(dotnet_toy, explore_home):
    dotnet, dll = dotnet_toy
    farmer = 'Net.first(Net.get(Net.get("NetToy.Game", "Instance"), "entities"), "Farmer")'
    async with explore(explore_home) as ex:
        info = await ex.call("target", name="nettoy", spawn=[dotnet, str(dll)], cwd=str(dll.parent), startup_wait=2)
        assert "dotnet" in info["info"]["runtimes"]
        d = await ex.call("run_js", code=f"const f = {farmer}; Net.call(f, 'Spend', 120); Net.set(f, 'Position', {{X: 42, Y: 7}}); return Net.dump(f, 1)")
        assert d["Money"] == 380 and d["Position"] == {"X": 42, "Y": 7} and d["Items"] == ["hoe", "watering can"]
        await ex.call("save_tool", name="get_farmer", description="farmer", readonly=True, example={}, js=f"return Net.dump({farmer}, 1)")
        report = await ex.call("verify")
        assert report["ok"], report
