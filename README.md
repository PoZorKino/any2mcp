# any2mcp

point it at a running game or program, get an MCP server for it.

no api, no source, no mod loader. any2mcp attaches to the process with [frida](https://frida.re), your agent pokes around inside it live, saves the useful bits as tools, and you get a standalone MCP server with tools made for that program:

```
get_player        -> {"Health": 85, "Dashes": 3, "Position": {"X": 42, "Y": 7}}
list_entities     -> [{"type": "Toy.Enemy", "name": "enemy1", ...}]
hurt_player(5)    -> 80
teleport(10, 2)   -> {"x": 10, "y": 2}
```

the frida mcps that exist give every program the same fixed tools (`hook_function`, `read_memory`). any2mcp gives each program its own tools.

## how it works

1. you add the any2mcp skill + MCP to claude code (or any agent)
2. you say "make an mcp for this game"
3. the agent attaches, finds the runtime (mono, native, ...), searches classes and symbols, reads live values
4. every working snippet gets saved as a tool, tested on the spot
5. `verify` starts the generated server like a real client would and calls every read-only tool
6. you get one folder: `server.py`, `agent.js`, `tools.json`, and a `claude mcp add ...` line

the generated server is self-contained. it doesn't need any2mcp, just `uv`.

## install

not on pypi yet, so from a clone:

```bash
git clone https://github.com/PoZorKino/any2mcp && cd any2mcp && uv sync
```

```bash
claude mcp add any2mcp -- uv run --directory "$PWD" any2mcp explore
```

```bash
cp -r skills/any2mcp ~/.claude/skills/
```

then ask: *"use any2mcp to make an mcp server for ./MyGame, spawn it from its folder"*

## what works

| target | status |
| --- | --- |
| native binaries (exports, symbols, raw offsets) | works |
| native without symbols (memory scan, like cheat engine) | works |
| mono: Unity mono builds, XNA / FNA / MonoGame, MonoKickstart games | works |
| python: Ren'Py, pygame, anything with CPython inside | works |
| il2cpp Unity | detected, helpers planned |
| Source engine, Unreal, JVM, Lua | detected, helpers planned |

game code runs on the game's own thread: you pick a per-frame method as the "pump" and every tool call gets queued into it. reading values from another thread is fine, calling game code from one isn't.

## try it without a game

toy targets are in `examples/`:

```bash
examples/native-toy/build.sh
uv run any2mcp explore
```

`native-toy` is a C loop with a player struct (build it with `-s` to try the scanner). `mono-toy` is a C# game loop, build it with `dotnet build -c Release -o out` and run it on any mono runtime. `python-toy` is a python game loop, spawn it with `python3 toy.py`.

## no symbols? scan for it

stripped binary, no exports? do what you'd do with cheat engine: look at a number on screen, scan for it, let it change, scan again.

```
scan(value=3, type="int", module="game")   -> 41 candidates
scan_next(test="increased")                -> 1 left: game+0x4044, stable: true
save_tool("get_coins", js='return N.read(N.rel("game", 0x4044), "int")')
```

values inside the module keep their offset across restarts. heap values don't, the skill tells the agent to find the struct and a pointer to it first.

## the runtime helpers

tools are small JS snippets that run inside the target. two helpers do the boring parts:

```js
// mono
const p = M.first(M.get(M.get("Toy.World", "Current"), "Entities"), "Player")
M.call(p, "Hurt", 5)
M.set(p, "Position", {X: 10, Y: 2})
return M.dump(p, 0)

// native
N.call("damage", "void", ["int"], [args.amount])
return N.struct("player", {hp: ["int", 0], x: ["float", 8], y: ["float", 12]})
```

python programs get tools written in python, running inside the program with the GIL held:

```python
p = game.player
p.inventory.append(args["item"])
return {"hp": p.hp, "inventory": p.inventory}
```

with a pump set, tools can also wait for game frames (`waitFrames(n)`, `onFrame(fn)`), so you can build "hold right for 20 frames, then report" style tools.

## rules

single-player and your own stuff only. no online games, nothing with anti-cheat, no cheating against other people. the skill tells the agent the same.

## cli

```bash
any2mcp explore              # the MCP server your agent talks to
any2mcp build <workspace>    # write server.py + agent.js
any2mcp verify <workspace>   # run the built server like a client, call read-only tools
any2mcp agent <workspace>    # print the frida agent
```

## license

MIT
