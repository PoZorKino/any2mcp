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
| mono: Unity mono builds, XNA / FNA / MonoGame, MonoKickstart games | works |
| il2cpp Unity | detected, helpers planned |
| Source engine, Unreal, JVM, Lua | detected, helpers planned |

game code runs on the game's own thread: you pick a per-frame method as the "pump" and every tool call gets queued into it. reading values from another thread is fine, calling game code from one isn't.

## try it without a game

two toy targets are in `examples/`:

```bash
examples/native-toy/build.sh
uv run any2mcp explore
```

`native-toy` is a C loop with a player struct. `mono-toy` is a C# game loop, build it with `dotnet build -c Release -o out` and run it on any mono runtime.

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
