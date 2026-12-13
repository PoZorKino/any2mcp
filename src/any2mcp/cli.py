import argparse
import json
import sys
from pathlib import Path

import anyio


def main():
    p = argparse.ArgumentParser(prog="any2mcp", description="turn a running program into an MCP server")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("explore", help="run the any2mcp MCP server (add this one to your agent)")
    sub.add_parser("doctor", help="check frida, uv, ptrace and display setup")
    b = sub.add_parser("build", help="write server.py + agent.js into a workspace")
    b.add_argument("workspace")
    v = sub.add_parser("verify", help="start a built server like a client would and call its readonly tools")
    v.add_argument("workspace")
    v.add_argument("--all", action="store_true", help="also call tools that are not readonly")
    a = sub.add_parser("agent", help="print the frida agent for a workspace")
    a.add_argument("workspace")
    args = p.parse_args()

    if args.cmd == "explore":
        from .explore import main as explore_main

        explore_main()
        return 0

    if args.cmd == "doctor":
        from .doctor import report

        text, ok = report()
        print(text)
        return 0 if ok else 1

    from .workspace import Workspace

    w = Workspace(Path(args.workspace))
    if not w.exists():
        print(f"no target.json in {w.path}", file=sys.stderr)
        return 1
    if args.cmd == "build":
        server = w.build()
        print(server)
        print(w.add_command())
        return 0
    if args.cmd == "agent":
        sys.stdout.write(w.agent())
        return 0
    if args.cmd == "verify":
        from .verify import verify_server

        w.build()
        report = anyio.run(lambda: verify_server(w.path, call_all=args.all))
        print(json.dumps(report, indent=2, ensure_ascii=False))
        return 0 if report["ok"] else 1
    return 1


if __name__ == "__main__":
    sys.exit(main())
