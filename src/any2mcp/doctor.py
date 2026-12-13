import os
import platform
import shutil
import sys
from pathlib import Path


SOFT = ("ptrace_scope", "display")


def check(name: str, ok: bool, detail: str, fix: str = "") -> dict:
    return {"check": name, "ok": ok, "level": "ok" if ok else ("warn" if name in SOFT else "fail"), "detail": detail, "fix": fix if not ok else ""}


def run() -> list[dict]:
    out = []
    try:
        import frida

        out.append(check("frida", True, frida.__version__))
    except Exception as e:
        out.append(check("frida", False, str(e), "uv sync, or pip install frida"))
    try:
        import mcp

        out.append(check("mcp sdk", True, getattr(mcp, "__version__", "installed")))
    except Exception as e:
        out.append(check("mcp sdk", False, str(e), "uv sync"))
    uv = shutil.which("uv")
    out.append(check("uv", bool(uv), uv or "not found", "generated servers run with `uv run --script`, install uv: https://docs.astral.sh/uv/"))
    if platform.system() == "Linux":
        scope_file = Path("/proc/sys/kernel/yama/ptrace_scope")
        scope = scope_file.read_text().strip() if scope_file.exists() else "0"
        out.append(check(
            "ptrace_scope",
            scope == "0",
            f"{scope} ({'attach to running programs works' if scope == '0' else 'only programs any2mcp spawns can be attached'})",
            "spawn targets with target(spawn=[...]), or allow attach: echo 0 | sudo tee /proc/sys/kernel/yama/ptrace_scope",
        ))
        display = os.environ.get("WAYLAND_DISPLAY") or os.environ.get("DISPLAY")
        out.append(check("display", bool(display), display or "none", "games need a display to start, run under xvfb-run on headless boxes"))
    try:
        import frida

        dev = frida.get_local_device()
        count = len(dev.enumerate_processes())
        out.append(check("frida local device", True, f"{count} processes visible"))
    except Exception as e:
        out.append(check("frida local device", False, str(e), "frida can't talk to this system"))
    out.append(check("python", sys.version_info >= (3, 11), sys.version.split()[0], "python 3.11 or newer"))
    return out


def report() -> tuple[str, bool]:
    rows = run()
    lines = []
    for r in rows:
        mark = {"ok": "ok  ", "warn": "warn", "fail": "FAIL"}[r["level"]]
        lines.append(f"{mark} {r['check']}: {r['detail']}")
        if r["fix"]:
            lines.append(f"     fix: {r['fix']}")
    return "\n".join(lines), all(r["level"] != "fail" for r in rows)
