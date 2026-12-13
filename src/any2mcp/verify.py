import json
import os
import shutil
import sys
from pathlib import Path

import anyio
from mcp.client.session import ClientSession
from mcp.client.stdio import StdioServerParameters, stdio_client

SAMPLES = {"string": "test", "number": 1, "integer": 1, "boolean": False, "array": [], "object": {}}


def sample_args(tool) -> dict:
    schema = tool.input_schema or {}
    props = schema.get("properties", {})
    return {k: SAMPLES.get(props[k].get("type"), None) for k in schema.get("required", [])}


def server_command(path: Path) -> tuple[str, list[str]]:
    if os.environ.get("ANY2MCP_VERIFY_PYTHON"):
        return os.environ["ANY2MCP_VERIFY_PYTHON"], [str(path / "server.py")]
    uv = shutil.which("uv")
    if uv:
        return uv, ["run", "--script", str(path / "server.py")]
    return sys.executable, [str(path / "server.py")]


async def verify_server(path: Path, call_all: bool = False, timeout: float = 60) -> dict:
    path = Path(path).resolve()
    saved = {t["name"]: t for t in json.loads((path / "tools.json").read_text())}
    setup = json.loads((path / "target.json").read_text()).get("verify_setup", [])
    cmd, args = server_command(path)
    report: dict = {"server": str(path / "server.py"), "tools": [], "problems": []}
    errlog = open(path / "verify.log", "w")
    try:
        async with stdio_client(StdioServerParameters(command=cmd, args=args, cwd=str(path), env={**os.environ, "ANY2MCP_KILL_ON_EXIT": "1"}), errlog=errlog) as (r, w):
            async with ClientSession(r, w, read_timeout_seconds=timeout) as s:
                await s.initialize()
                listed = (await s.list_tools()).tools
                names = {t.name for t in listed}
                for step in setup:
                    res = await s.call_tool(step["tool"], step.get("args", {}))
                    text = "".join(getattr(c, "text", "") for c in res.content)
                    report.setdefault("setup", []).append({"tool": step["tool"], "error": res.is_error, "result": text[:200]})
                    if res.is_error:
                        report["problems"].append(f"setup {step['tool']}: {text[:200]}")
                    await anyio.sleep(float(step.get("wait", 0)))
                for missing in sorted(set(saved) - names):
                    report["problems"].append(f"{missing} is saved but not listed")
                for t in listed:
                    entry = {"name": t.name}
                    if (t.input_schema or {}).get("type") != "object":
                        report["problems"].append(f"{t.name}: input schema root is not an object")
                    spec = saved.get(t.name, {})
                    hinted = bool(t.annotations and t.annotations.read_only_hint)
                    should_call = spec.get("readonly") or hinted or call_all
                    if not should_call:
                        entry["status"] = "skipped (not readonly)"
                        report["tools"].append(entry)
                        continue
                    call_args = spec.get("example", sample_args(t))
                    try:
                        res = await s.call_tool(t.name, call_args)
                        text = "".join(getattr(c, "text", "") for c in res.content)
                        entry["status"] = "error" if res.is_error else "ok"
                        entry["result"] = text[:400]
                        if res.is_error:
                            report["problems"].append(f"{t.name}: {text[:200]}")
                    except Exception as e:
                        entry["status"] = "error"
                        entry["result"] = f"{type(e).__name__}: {e}"
                        report["problems"].append(f"{t.name}: {e}")
                    report["tools"].append(entry)
    except Exception as e:
        report["problems"].append(f"server failed: {type(e).__name__}: {e}")
    finally:
        errlog.close()
    log = (path / "verify.log").read_text(errors="replace").strip()
    if log and report["problems"]:
        report["server_stderr"] = log[-1500:]
    report["ok"] = not report["problems"]
    return report
