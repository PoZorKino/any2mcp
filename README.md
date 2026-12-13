# any2mcp

[![test](https://github.com/PoZorKino/any2mcp/actions/workflows/test.yml/badge.svg)](https://github.com/PoZorKino/any2mcp/actions/workflows/test.yml)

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

the generated server is self-contained. it doesn't need any2mcp, just `uv`. every server also gets `target_status` and `target_restart`, so an agent can bring the game back after it crashes it.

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

check the setup:

```bash
uv run any2mcp doctor
```

then ask: *"use any2mcp to make an mcp server for ./MyGame, spawn it from its folder"*

## what works

| target | status |
| --- | --- |
| native binaries (exports, symbols, raw offsets) | works |
| native without symbols (memory scan, like cheat engine) | works |
| mono: Unity mono builds, XNA / FNA / MonoGame, MonoKickstart games | works |
| python: Ren'Py, pygame, anything with CPython inside | works |
| lua: LÖVE, LuaJIT and Lua 5.x games | works |
| java / jvm games (JNI + reflection, private fields too) | works |
| OpenGL + SDL games: screenshots and keyboard input, no reversing | works |
| Vulkan / DirectX screenshots | not yet |
| .NET 5+ / CoreCLR apps and games (through the app's own hostfxr) | works |
| node.js (through its built-in inspector) | works, electron untested |
| tcl, perl, guile scheme | works |
| bash, zsh | works |
| vim (vimscript), neovim (lua + vimscript) | works |
| il2cpp Unity | detected, helpers planned |
| Source engine, Unreal | detected, helpers planned |

game code runs on the game's own thread: you pick a per-frame method as the "pump" and every tool call gets queued into it. reading values from another thread is fine, calling game code from one isn't.

## try it without a game

toy targets are in `examples/`:

```bash
examples/native-toy/build.sh
uv run any2mcp explore
```

`native-toy` is a C loop with a player struct (build it with `-s` to try the scanner). `mono-toy` is a C# game loop, build it with `dotnet build -c Release -o out` and run it on any mono runtime. `python-toy` is a python game loop, spawn it with `python3 toy.py`. `lua-toy` is a C host running a lua game script every frame like LÖVE does, build it with `gcc -o host host.c -I/usr/include/luajit-2.1 -lluajit-5.1`. `dotnet-toy` is a .NET 8 game loop (`dotnet build -c Release -o out`, spawn `dotnet out/NetToy.dll`). `node-toy` is a node game loop (spawn `node --inspect-port=0 game.js`). `script-toys` has tiny games for tcl, perl, guile, bash, zsh, vim and neovim. `java-toy` is a java game loop, `javac -d out Game.java` then spawn `java -cp out Game`. `gl-toy` is a tiny SDL2 + OpenGL game (arrows move, collect coins), build it with `gcc -o gltoy gltoy.c -lSDL2 -lGL`.

## no symbols? scan for it

stripped binary, no exports? do what you'd do with cheat engine: look at a number on screen, scan for it, let it change, scan again.

```
scan(value=3, type="int", module="game")   -> 41 candidates
scan_next(test="increased")                -> 1 left: game+0x4044, stable: true
save_tool("get_coins", js='return N.read(N.rel("game", 0x4044), "int")')
```

values inside the module keep their offset across restarts. heap values don't, the skill tells the agent to find the struct and a pointer to it first.

## see and play without knowing the internals

![claude collecting every coin in the toy game using only screenshot and press](docs/gltoy.gif)

*claude playing `examples/gl-toy` with only `screenshot` and `press`: look, press keys, look again. 5 coins, 10 presses. the pauses while it thinks are cut.*


some games you don't want to reverse at all. for OpenGL + SDL games any2mcp can still give the agent eyes and hands:

```
pump(kind="auto")                       -> runs on SDL_GL_SwapWindow, the render thread
screenshot()                            -> png of the current frame, read with glReadPixels
press(keys=["right", "up"], frames=20)  -> holds keys through SDL's keyboard state + key events
add_standard_tools()                    -> puts screenshot + press_keys into the generated server
```

mix them with real state tools when you have them: look at the screen, read `get_player`, press keys.

## find the right field fast

`snapshot` any state, do something in the program, then `diff`:

```
snapshot(code='N.struct("player", {hp: ["int", 0], coins: ["int", 4], x: ["float", 8], y: ["float", 12], name: ["cstring", 16]})')
damage(5), then 2 seconds pass
diff()  -> coins 0 -> 1 (+1), hp 100 -> 95 (-5), x 0.5 -> 21 (+20.5)
```

(real output from `examples/native-toy`. `y` and `name` didn't change, so they're not listed.)

works on object dumps, raw memory (`N.dwords(addr, 64)`, `N.floats(addr, 64)`) and python (`vars(obj)` with `lang="python"`).

## heap values and pointer chains

scan results on the heap move every run. `scan_pointers` walks back from one to a fixed spot in the game's module and checks every chain it finds live:

```
scan_pointers(address="0x55d884c979dc")
-> N.chain(N.rel("heaptoy", 0x4050), [0x0, 0x8, 0x1c])   world -> player -> ammo
```

## hooks and events

agents can't watch a game, so any2mcp lets a generated server remember what happened. `setup` code runs once inside the program and hooks functions or methods the program calls itself:

```js
M.hook("Game.Player", "Die", (self) => emit("death", {hp: M.get(self, "Health")}))
N.hook("play_sound", function (args) { emit("sound", {id: args[0].toInt32()}) })
```

the server then has a `get_events(since)` tool, so the agent can ask "what happened since my last move".

## pump

game code isn't thread safe, so tool calls queue up and run inside a function the game calls every frame. `pump(kind="auto")` picks the first present/swap call it finds (`SDL_GL_SwapWindow`, `glXSwapBuffers`, `eglSwapBuffers`, `vkQueuePresentKHR`...), which covers most rendered games. mono games can use their own per-frame method instead.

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

java games go through JNI and reflection, so private fields and inner classes work and no java agent is needed:

```js
const p = J.first(J.get(J.get("Game", "INSTANCE"), "entities"), "Player")
J.call(p, "hurt", 7.5)
J.set(p, "flying", true)
return J.dump(p, 1)
```

.NET games (anything on CoreCLR, .NET 5 and newer) get the same treatment through a tiny helper assembly that any2mcp loads into the running runtime with the app's own `hostfxr`:

```js
const f = Net.first(Net.get(Net.get("Game", "Instance"), "entities"), "Farmer")
Net.call(f, "Spend", 120)
Net.set(f, "Position", {X: 42, Y: 7})
return Net.dump(f, 1)
```

and for programs built on an interpreter, write tools in their own language with `run_code(lang, code)` / `save_tool(..., lang=...)`:

| lang | how it gets in |
| --- | --- |
| `python` | CPython C API with the GIL held |
| `lua` | the game's own `lua_State`, grabbed from `lua_pcall` |
| `node` | node's inspector (SIGUSR1), `require` works |
| `tcl` | `Tcl_EvalEx` on the app's interpreter |
| `perl` | `eval_pv` on the running interpreter, results through JSON::PP |
| `scheme` | guile's `scm_c_eval_string` |
| `bash` / `zsh` | the shell's own parser, state changes stick |
| `vim` | vimscript through `eval_to_string` / `execute()` |

interpreters that wait in an event loop use `pump(kind="idle")`: any2mcp hooks the main thread's `poll`/`epoll_wait`/`select`/sleep, caps the wait at 50ms and runs queued calls there.

lua games work the same way. `pump(kind="lua")` hooks the game's own `lua_pcall`, grabs its `lua_State`, and runs your lua there between the game's calls:

```lua
game.player.gold = game.player.gold + args.n
return game.player
```

with a pump set, tools can also wait for game frames (`waitFrames(n)`, `onFrame(fn)`), so you can build "hold right for 20 frames, then report" style tools.

## tests

```bash
uv run pytest tests -v
```

the suite drives `any2mcp explore` over stdio like a real agent: native with symbols, stripped binary with scan + pointer chain, hooks and events, python, lua, java, mono, .NET, node, tcl, perl, guile, bash, zsh, vim, neovim, an SDL/OpenGL game played through screenshots and keys, and restarting a target from a generated server. the mono test needs `examples/mono-toy` built and `mono` installed, otherwise it skips. CI runs all of it on ubuntu.

## known issues

- python builds from uv / python-build-standalone die when frida spawns them. system pythons and games that embed python work.
- hooks fire for calls the program makes itself, not for calls a tool makes from inside the pump.
- vim needs a build that exports its own functions (arch does, debian/ubuntu don't). on those, vim's embedded python works instead: `run_code("python", "import vim; vim.eval('g:game')")`. builds with `+python3/dyn` load python on first use, so spawn vim with `-c "py3 1"`.
- windows and macos aren't tested yet. frida supports both, the runtime should mostly work.

## rules

single-player and your own stuff only. no online games, nothing with anti-cheat, no cheating against other people. the skill tells the agent the same.

## cli

```bash
any2mcp explore              # the MCP server your agent talks to
any2mcp doctor               # check frida, uv, ptrace and display
any2mcp build <workspace>    # write server.py + agent.js
any2mcp verify <workspace>   # run the built server like a client, call read-only tools
any2mcp agent <workspace>    # print the frida agent
```

## license

MIT
