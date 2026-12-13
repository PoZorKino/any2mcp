import json
import os
import shutil
import subprocess
import sys
from contextlib import asynccontextmanager
from pathlib import Path

import pytest
from mcp.client.session import ClientSession
from mcp.client.stdio import StdioServerParameters, stdio_client

ROOT = Path(__file__).resolve().parent.parent
EXAMPLES = ROOT / "examples"


@pytest.fixture
def anyio_backend():
    return "asyncio"


class Explore:
    def __init__(self, session: ClientSession):
        self.session = session
        self.images = []

    async def call(self, tool: str, **args):
        res = await self.session.call_tool(tool, args)
        self.images = [c for c in res.content if getattr(c, "type", "") == "image"]
        text = "".join(getattr(c, "text", "") for c in res.content)
        if res.is_error:
            raise AssertionError(f"{tool} failed: {text}")
        try:
            return json.loads(text)
        except json.JSONDecodeError:
            return text


@asynccontextmanager
async def explore(home: Path):
    exe = shutil.which("any2mcp") or str(Path(sys.executable).parent / "any2mcp")
    params = StdioServerParameters(command=exe, args=["explore"], env={**os.environ, "ANY2MCP_HOME": str(home)})
    async with stdio_client(params) as (r, w):
        async with ClientSession(r, w, read_timeout_seconds=180) as s:
            await s.initialize()
            ex = Explore(s)
            try:
                yield ex
            finally:
                try:
                    await ex.call("stop", kill=True)
                except Exception:
                    pass


@pytest.fixture
def explore_home(tmp_path):
    return tmp_path / "servers"


@pytest.fixture(scope="session")
def native_toys(tmp_path_factory):
    if not shutil.which("gcc"):
        pytest.skip("gcc not installed")
    out = tmp_path_factory.mktemp("native")
    src = EXAMPLES / "native-toy"
    subprocess.run(["gcc", "-O0", "-g", "-rdynamic", "-no-pie", "-o", str(out / "toy"), str(src / "toy.c")], check=True)
    subprocess.run(["gcc", "-O0", "-s", "-o", str(out / "heaptoy"), str(src / "heaptoy.c")], check=True)
    return out


@pytest.fixture(scope="session")
def gl_toy(tmp_path_factory):
    if not (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
        pytest.skip("no display")
    if not shutil.which("gcc") or not Path("/usr/include/SDL2/SDL.h").exists():
        pytest.skip("needs gcc and SDL2 headers")
    out = tmp_path_factory.mktemp("gl")
    subprocess.run(["gcc", "-O1", "-s", "-o", str(out / "gltoy"), str(EXAMPLES / "gl-toy" / "gltoy.c"), "-lSDL2", "-lGL"], check=True)
    return out


@pytest.fixture(scope="session")
def lua_host(tmp_path_factory):
    if not shutil.which("gcc"):
        pytest.skip("gcc not installed")
    out = tmp_path_factory.mktemp("lua")
    src = EXAMPLES / "lua-toy"
    for flags in (["-I/usr/include/luajit-2.1", "-lluajit-5.1"], ["-I/usr/include/lua5.4", "-llua5.4"], ["-llua"]):
        res = subprocess.run(["gcc", "-O1", "-o", str(out / "host"), str(src / "host.c"), *flags], capture_output=True)
        if res.returncode == 0:
            return out / "host", src
    pytest.skip("no lua or luajit headers")


@pytest.fixture(scope="session")
def java_toy(tmp_path_factory):
    home = os.environ.get("JAVA_HOME")
    candidates = [os.environ.get("ANY2MCP_TEST_JAVA"), home and str(Path(home) / "bin" / "java"), shutil.which("java"), str(Path.home() / ".local/share/jdk-21/bin/java")]
    java = next((c for c in candidates if c and Path(c).exists()), None)
    if not java:
        pytest.skip("no java")
    javac = Path(java).with_name("javac")
    if not javac.exists():
        pytest.skip("no javac next to java")
    out = tmp_path_factory.mktemp("java")
    subprocess.run([str(javac), "-d", str(out), str(EXAMPLES / "java-toy" / "Game.java")], check=True)
    return java, out


@pytest.fixture(scope="session")
def dotnet_toy(tmp_path_factory):
    dotnet = shutil.which("dotnet")
    if not dotnet:
        pytest.skip("dotnet not installed")
    out = tmp_path_factory.mktemp("dotnet")
    res = subprocess.run([dotnet, "build", str(EXAMPLES / "dotnet-toy"), "-c", "Release", "-o", str(out)], capture_output=True, text=True)
    if res.returncode != 0:
        pytest.skip("dotnet build failed: " + res.stdout[-300:])
    return dotnet, out / "NetToy.dll"
