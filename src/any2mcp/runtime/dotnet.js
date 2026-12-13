const Net = (() => {
  const HELPER = "__ANY2MCP_NET_HELPER__";
  let run = null;
  let freeFn = null;
  let used = false;

  class NObj {
    constructor(h, t) {
      this.h = h;
      this.t = t;
    }
    get type() {
      return this.t;
    }
    toJSON() {
      return { $type: this.t, $h: this.h };
    }
  }

  function fxr(name) {
    const g = Module.findGlobalExportByName(name);
    if (g) return g;
    const m = Process.enumerateModules().find((x) => /hostfxr/i.test(x.name));
    return m ? m.findExportByName(name) : null;
  }

  function active() {
    return !!fxr("hostfxr_initialize_for_runtime_config");
  }

  function init() {
    if (run) return;
    const initCfg = fxr("hostfxr_initialize_for_runtime_config");
    if (!initCfg) throw new Error("no .NET host (libhostfxr) in this process");
    const coreclr = Process.enumerateModules().find((m) => /(lib)?coreclr\.(so|dll|dylib)$/i.test(m.name));
    if (!coreclr) throw new Error(".NET host is loaded but the runtime has not started yet");
    const parts = coreclr.path.split(/[\\/]/);
    const ver = /^\d+\.\d+\.\d+/.test(parts[parts.length - 2]) ? parts[parts.length - 2] : "8.0.0";
    const cfgPath = "/tmp/any2mcp-" + Process.id + ".runtimeconfig.json";
    const f = new File(cfgPath, "w");
    f.write(JSON.stringify({ runtimeOptions: { tfm: "net" + ver.split(".")[0] + ".0", rollForward: "LatestMajor", framework: { name: "Microsoft.NETCore.App", version: ver } } }));
    f.close();
    const handle = Memory.alloc(Process.pointerSize);
    const rc = new NativeFunction(initCfg, "int", ["pointer", "pointer", "pointer"])(Memory.allocUtf8String(cfgPath), NULL, handle);
    if (rc < 0) throw new Error("hostfxr_initialize_for_runtime_config failed: 0x" + (rc >>> 0).toString(16));
    const out = Memory.alloc(Process.pointerSize);
    const getDel = new NativeFunction(fxr("hostfxr_get_runtime_delegate"), "int", ["pointer", "int", "pointer"]);
    const rc2 = getDel(handle.readPointer(), 5, out);
    if (rc2 < 0) throw new Error("hostfxr_get_runtime_delegate failed: 0x" + (rc2 >>> 0).toString(16));
    const load = new NativeFunction(out.readPointer(), "int", ["pointer", "pointer", "pointer", "pointer", "pointer", "pointer"]);
    const get = (method) => {
      const fp = Memory.alloc(Process.pointerSize);
      const r = load(Memory.allocUtf8String(HELPER), Memory.allocUtf8String("Any2Mcp.Bridge, Any2Mcp.Helper"), Memory.allocUtf8String(method), ptr("0xffffffffffffffff"), NULL, fp);
      if (r < 0) throw new Error("could not load the any2mcp .NET helper (" + method + "): 0x" + (r >>> 0).toString(16));
      return fp.readPointer();
    };
    run = new NativeFunction(get("Run"), "pointer", ["pointer"]);
    freeFn = new NativeFunction(get("Free"), "void", ["pointer"]);
  }

  function wrap(v) {
    if (Array.isArray(v)) return v.map(wrap);
    if (v && typeof v === "object") {
      if (v.$h !== undefined && v.$t !== undefined) return new NObj(v.$h, v.$t);
      return v;
    }
    return v;
  }

  function enc(v) {
    if (v instanceof NObj) return { $h: v.h };
    if (Array.isArray(v)) return v.map(enc);
    return v;
  }

  function op(req) {
    init();
    used = true;
    const p = run(Memory.allocUtf8String(JSON.stringify(req)));
    const s = p.readUtf8String();
    freeFn(p);
    const out = JSON.parse(s);
    if (!out.ok) throw new Error(".net: " + out.error);
    return out.value;
  }

  const tgt = (t) => (typeof t === "string" ? t : t instanceof NObj ? { $h: t.h } : t);

  function plain(v) {
    if (Array.isArray(v)) return v.map(plain);
    if (v && typeof v === "object" && v.$h !== undefined) return { $type: v.$t };
    if (v && typeof v === "object") {
      const o = {};
      for (const k of Object.keys(v)) o[k] = plain(v[k]);
      return o;
    }
    return v;
  }

  A2M.converters.push((v) => (v instanceof NObj ? v.toJSON() : undefined));
  A2M.afterJob.push(() => {
    if (used && run) {
      used = false;
      try { op({ op: "release" }); } catch (e) {}
      used = false;
    }
  });

  return {
    cls: (name) => wrap(op({ op: "cls", name })),
    get: (t, name) => wrap(op({ op: "get", target: tgt(t), name })),
    set: (t, name, value) => wrap(op({ op: "set", target: tgt(t), name, value: enc(value) })),
    call: (t, name, ...args) => wrap(op({ op: "call", target: tgt(t), name, args: args.map(enc) })),
    new: (t, ...args) => wrap(op({ op: "new", target: tgt(t), args: args.map(enc) })),
    list: (t) => wrap(op({ op: "list", target: tgt(t) })),
    dump: (t, depth) => plain(op({ op: "dump", target: tgt(t), depth: depth === undefined ? 1 : depth })),
    str: (t) => op({ op: "str", target: tgt(t) }),
    is: (t, name) => op({ op: "is", target: tgt(t), name }),
    find: (items, name) => (Array.isArray(items) ? items : Net.list(items)).filter((o) => o instanceof NObj && Net.is(o, name)),
    first: (items, name) => (Array.isArray(items) ? items : Net.list(items)).find((o) => o instanceof NObj && Net.is(o, name)) || null,
    types: (query, limit) => op({ op: "types", query: query || "", limit: limit || 100 }),
    members: (name) => op({ op: "members", name }),
    assemblies: () => op({ op: "assemblies" }),
    version: () => op({ op: "runtime" }),
    active,
  };
})();
