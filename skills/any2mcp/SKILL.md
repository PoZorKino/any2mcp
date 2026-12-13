---
name: any2mcp
description: Use when the user wants an MCP server, tools or an agent API for a program that has no API - a game, a closed desktop app, a native binary, a Unity/XNA/FNA/mono game, an emulator - by attaching to the running process. Builds a standalone, tested MCP server from live exploration with frida.
---

# any2mcp

Turn a running program into an MCP server. You explore the live process with the `any2mcp` MCP tools, save small JavaScript tools that run inside it, and build a standalone server that any agent can use.

## Before you start

- Only attach to programs the user owns and runs locally. Single-player only. Never online games, never anything with anti-cheat, never to cheat against other people.
- Ask the user before launching a game or app, it opens a window on their screen.
- On Linux, attaching to a process you didn't start needs `ptrace_scope` 0. Spawning the program through `target(spawn=...)` always works.

## The loop

0. Something odd with permissions or launching? `doctor()` lists what's wrong and how to fix it.
1. `target(name, spawn=[...], cwd=...)` or `target(name, attach="process name")`. Use a short snake_case name.
2. `info()`: read `runtimes`. That picks the path below.
3. Explore: `catalog(query)` to find classes, fields, methods or symbols, `members(class)` for one class, `run_js(code)` to read live values. Read before you write. To find which field matters, `snapshot(code)`, make it happen in the program, then `diff()`.
4. Games: set a `pump` before calling game code (see below). Reads of plain fields work without one, calls and writes from the wrong thread can crash the game.
5. For each tool: get it working in `run_js` first, then `save_tool(...)` with an `example`. Mark tools that only read state `readonly=True`.
6. `verify()`: starts the generated server like a real client, lists tools and calls every readonly tool. Fix what fails and verify again. Programs that start in a menu need `verify_setup` first, like `[{"tool": "start_chapter", "args": {"chapter": 1}, "wait": 6}]`, so the readonly tools have something to read.
7. `build()` returns the `claude mcp add ...` line. Give it to the user. Every generated server also has `target_status` and `target_restart` built in.

## Picking tools

Aim for 5 to 15 tools a player or user would actually want: state (`get_player`, `list_entities`, `get_level`), actions (`teleport`, `spawn_enemy`, `set_health`, `give_item`), and one `get_*` that lets the agent see what changed. Name them in snake_case after what they do in the program, not after internal class names. Put units and ranges in descriptions.

Return small plain objects. `M.dump(obj, 0)` is a good start for state tools, then trim to the useful fields.

## Runtime recipes

### mono (Unity mono builds, XNA/FNA/MonoGame, MonoKickstart games, any embedded mono)

- Statics are the way in: find a static instance or a static list in `catalog`, like `World.Current`, `Engine.Scene`, `GameManager.Instance`.
- `M.get(target, name)` reads fields and properties, `M.set` writes them, `M.call(target, "Method", ...args)` calls methods. Target is a class name string for statics, or an object.
- Lists: `M.list(x)` handles arrays and `List<T>`. `M.find(items, "Player")` / `M.first(...)` filter by class, parents included.
- Structs (Vector2, Vector3) come back as objects. Write them with plain objects: `M.set(p, "Position", {X: 10, Y: 5})`.
- Enums are plain numbers.
- Pump: a method the game calls once per frame. XNA/FNA/MonoGame: `Microsoft.Xna.Framework.Game` + `Tick`, or the game's own `Update`. Engines often wrap it in their own engine class, look for one with `Update`. Unity: a game MonoBehaviour's `Update`, pick one that always exists, like a manager or camera script.
- Structs read as plain objects (`M.get(p, "Position").X`), you can still call their methods with `M.call(vec, "Length")`.
- `M.new("Ns.Class", ...args)` runs a constructor. Pass `null` for `Nullable<T>` params.
- Game won't leave a menu or an intro screen? Look for the scene/loader class and set it directly instead of pressing buttons (for example set the engine's current scene to a new level loader).
- Use debug or test save slots when a tool has to load a save. Never write over the user's real saves.
- Objects only live for one call. Resolve them again from statics inside every tool, don't keep pointers between calls.

### native (C/C++ binaries, anything with exports or symbols)

- `catalog(kind="native", query=...)` lists exports and symbols of the main module, `module=` for others.
- `N.read("symbol", "int", offset)`, `N.struct(addr, {hp: ["int", 0], x: ["float", 8]})`, `N.call("fn", "int", ["int"], [5])`.
- No symbols: find values with `run_js` and frida's `Memory.scanSync`, then use `N.rel("module", offset)` so the address survives restarts.
- Pump: the game's per-frame function if it has a symbol, otherwise `pump(kind="auto")`, which picks the present/swap call the game uses.

### native without symbols

- `scan(value, type, module=...)` the number the user sees (health, coins, ammo), let it change in the game, then `scan_next(test="increased")` or `scan_next(value=new)` until 1 to 5 are left.
- Results with `stable: true` live in a module: use `N.rel(module, offset)` in tools, it survives restarts.
- Heap results (`stable: false`) move every run. Look at the memory around it for the rest of the struct (`N.read` nearby offsets), then scan for a pointer to the struct start from a module before saving a tool.
- Floats: scan the value you see, then narrow with changed/unchanged/increased/decreased.

### python (Ren'Py, pygame, python apps)

- `run_py(code)` runs inside the program's `__main__` with the GIL held. Start with `[k for k in globals() if not k.startswith('__')]`, then `vars(obj)`.
- Save tools with `lang="python"`: the body is python, input is the `args` dict, `return` the result.
- Ren'Py: game state lives in `renpy.store` (variables the script set), current label in `renpy.game.context().current`.

### eyes and hands (OpenGL / SDL games)

When reading internals is too much work, or as a complement: `pump(kind="auto")`, then `screenshot()` to see the frame and `press(keys, frames)` to play. `add_standard_tools()` saves both into the generated server. Screenshots need the pump on the render thread, so use auto, not a game logic method. Key input works for games that read SDL keyboard state or SDL key events.

### heap values

`scan_pointers(address)` on a `stable: false` result gives chains from a module offset, each checked live. Prefer the chain whose last offsets look like struct fields (small, like `0x8`, `0x1c`). After saving the tool, `target(...)` again to restart and confirm it still reads the right value, `verify` does the same on a fresh process.

### events

Agents can't watch the screen. If something matters between calls (deaths, damage, level changes, dialogue), add `setup` code with `M.hook` / `N.hook` that calls `emit(type, data)`. The server gets a `get_events(since)` tool. Hooks only fire for calls the program makes itself.

### java / jvm

- `J.get("pkg.Class", "staticField")` is the way in, then `J.get(obj, "field")`, `J.call(obj, "method", ...args)`, `J.set`, `J.new`. Reflection, so private fields work. Inner classes are `"pkg.Outer$Inner"`.
- `J.list` handles arrays, collections and maps (values). `J.dump(obj, 1)` shows fields, collections as lists.
- Classes from mod loaders and launchers are found through every thread's context class loader.
- LWJGL games: `pump(kind="auto")` picks `glfwSwapBuffers`, so calls run on the render thread. Without a pump, calls run on a separate attached thread, fine for reads, careful with writes.
- Objects only live for one call, look them up again from statics.

### lua (LÖVE, LuaJIT, Lua 5.x)

- `pump(kind="lua")` first. It hooks the game's `lua_pcall`, captures the `lua_State` and runs your code there, between the game's own calls.
- `run_lua(code)`: expression or body with `return`. Start with `return (function() local t = {} for k in pairs(_G) do t[#t+1] = k end return t end)()` to see globals, LÖVE games keep state in globals or modules in `package.loaded`.
- Save tools with `lang="lua"`, input is the `args` table.
- With the lua pump, "frames" in waitFrames count the game's lua_pcall calls, which can be several per real frame.

### frame-timed tools

With a pump set, a tool can return a Promise. `waitFrames(n)` resolves after n frames, `onFrame(fn)` runs fn each frame while it returns true. Use it for tools that hold an input for a while, or that freeze the game between agent moves (set the engine's time scale to 0, play n frames, freeze again).

### .NET 5+ (CoreCLR)

- `info()` shows `dotnet`. `Net.types("query")` searches the game's types, `Net.members("Ns.Type")` lists one.
- Same shape as the others: `Net.get("Ns.Type", "StaticField")`, `Net.get(obj, "Field")`, `Net.set`, `Net.call`, `Net.new`, `Net.list`, `Net.dump(obj, 1)`. Private members and auto-property backing fields work. Structs set with plain objects.
- MonoGame / FNA games: `pump(kind="auto")` for the render thread. Old .NET Framework / Unity mono games are the mono path (`M`), not this one.

### interpreters (tcl, perl, guile, bash, zsh, vim, neovim, node)

- `run_code(lang, code)`, `save_tool(..., lang=...)`. Input comes in as `args` (tcl: array `args(key)`, shells: `$arg_key`, vim: `g:args`, scheme: alist `args`, perl: `$args` hashref, node: `args`).
- Pumps: tcl, perl, guile, zsh, vim, neovim want `pump(kind="idle")`. bash wants `pump(kind="bash")`. node needs no pump, it goes through node's inspector on the main thread.
- node: spawn it with `--inspect-port=0` so the inspector doesn't fight over port 9229. Electron apps work the same way when their inspect fuse is on.
- shells return `{output, status}` and keep variable changes. vim returns values for expressions and the command output for commands.
- vim: if `info()` doesn't list `vim` but lists `python`, the build doesn't export its functions; use `run_code("python", "import vim; return vim.eval('...')")` with `pump(kind="idle")`. With `+python3/dyn` builds, spawn vim with `-c "py3 1"` so python is loaded.
- neovim is lua: `run_code("lua", ...)`, vimscript through `vim.api.nvim_exec2(code, {output = true})`.

### not built yet

il2cpp, Source engine and Unreal are detected by `info()` but have no helpers yet. You can still go native with `N`, or write frida JS by hand in `run_js`. Tell the user which runtime it is and that helpers for it are planned.

## When things break

- `log()` shows the program's stdout and agent errors.
- "did not tick" means the pump function isn't being called: the game is paused, minimized or loading. Pick a function that runs in menus too.
- A tool that worked and now fails after a level change usually kept a stale object. Look it up again from statics.
- After a crash, `target(...)` again restarts it and keeps every saved tool.
