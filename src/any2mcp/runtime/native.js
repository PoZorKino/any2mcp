const N = (() => {
  const fnCache = {};

  function sym(name, moduleName) {
    if (name instanceof NativePointer) return name;
    if (typeof name === "string" && /^0x[0-9a-f]+$/i.test(name)) return ptr(name);
    let addr = null;
    if (moduleName) {
      const m = Process.getModuleByName(moduleName);
      addr = m.findExportByName(name) || m.findSymbolByName(name);
    } else {
      addr = Module.findGlobalExportByName(name);
      if (!addr) {
        for (const m of Process.enumerateModules()) {
          addr = m.findSymbolByName(name);
          if (addr) break;
        }
      }
    }
    if (!addr) {
      const dbg = DebugSymbol.fromName(name);
      if (dbg && !dbg.address.isNull()) addr = dbg.address;
    }
    if (!addr) throw new Error("symbol not found: " + name + (moduleName ? " in " + moduleName : ""));
    return addr;
  }

  function rel(moduleName, offset) {
    const m = moduleName ? Process.getModuleByName(moduleName) : Process.mainModule;
    return m.base.add(offset);
  }

  function fn(name, ret, argTypes, moduleName) {
    const key = [name, ret, (argTypes || []).join(","), moduleName || ""].join("|");
    if (!fnCache[key]) fnCache[key] = new NativeFunction(sym(name, moduleName), ret || "void", argTypes || []);
    return fnCache[key];
  }

  function call(name, ret, argTypes, args, moduleName) {
    const f = fn(name, ret, argTypes, moduleName);
    const conv = (args || []).map((a, i) => (argTypes[i] === "pointer" && typeof a === "string" ? Memory.allocUtf8String(a) : a));
    const r = f(...conv);
    if (ret === "pointer" && r instanceof NativePointer) return r;
    return r;
  }

  const readers = {
    bool: (p) => p.readU8() !== 0,
    u8: (p) => p.readU8(),
    s8: (p) => p.readS8(),
    u16: (p) => p.readU16(),
    s16: (p) => p.readS16(),
    int: (p) => p.readS32(),
    s32: (p) => p.readS32(),
    uint: (p) => p.readU32(),
    u32: (p) => p.readU32(),
    s64: (p) => p.readS64().toNumber(),
    u64: (p) => p.readU64().toNumber(),
    float: (p) => p.readFloat(),
    double: (p) => p.readDouble(),
    pointer: (p) => p.readPointer(),
    cstring: (p) => p.readUtf8String(),
    cstringptr: (p) => {
      const q = p.readPointer();
      return q.isNull() ? null : q.readUtf8String();
    },
    utf16: (p) => p.readUtf16String(),
  };

  const writers = {
    bool: (p, v) => p.writeU8(v ? 1 : 0),
    u8: (p, v) => p.writeU8(v),
    s8: (p, v) => p.writeS8(v),
    u16: (p, v) => p.writeU16(v),
    s16: (p, v) => p.writeS16(v),
    int: (p, v) => p.writeS32(v),
    s32: (p, v) => p.writeS32(v),
    uint: (p, v) => p.writeU32(v),
    u32: (p, v) => p.writeU32(v),
    s64: (p, v) => p.writeS64(v),
    u64: (p, v) => p.writeU64(v),
    float: (p, v) => p.writeFloat(v),
    double: (p, v) => p.writeDouble(v),
    pointer: (p, v) => p.writePointer(ptr(v)),
    cstring: (p, v) => p.writeUtf8String(v),
  };

  function addr(target, offset) {
    const base = typeof target === "string" && !/^0x/i.test(target) ? sym(target) : ptr(target);
    return base.add(offset || 0);
  }

  function read(target, type, offset) {
    const r = readers[type];
    if (!r) throw new Error("unknown type " + type + ", use one of " + Object.keys(readers).join(" "));
    return r(addr(target, offset));
  }

  function write(target, type, value, offset) {
    const w = writers[type];
    if (!w) throw new Error("unknown type " + type + ", use one of " + Object.keys(writers).join(" "));
    w(addr(target, offset), value);
    return read(target, type, offset);
  }

  function struct(target, layout) {
    const out = {};
    for (const k of Object.keys(layout)) {
      const [type, offset] = layout[k];
      out[k] = read(target, type, offset);
    }
    return out;
  }

  function writeStruct(target, layout, values) {
    for (const k of Object.keys(values)) {
      if (!layout[k]) throw new Error("no field " + k + " in layout");
      const [type, offset] = layout[k];
      write(target, type, values[k], offset);
    }
    return struct(target, layout);
  }

  function chain(target, offsets) {
    let p = addr(target, 0);
    for (let i = 0; i < offsets.length; i++) {
      p = p.add(offsets[i]);
      if (i < offsets.length - 1) p = p.readPointer();
    }
    return p;
  }

  function catalog(opts) {
    const moduleName = opts.module;
    const query = (opts.query || "").toLowerCase();
    const limit = opts.limit || 200;
    const modules = moduleName ? [Process.getModuleByName(moduleName)] : [Process.mainModule];
    const out = [];
    for (const m of modules) {
      const seen = new Set();
      const push = (kind, s) => {
        if (out.length >= limit) return;
        if (seen.has(s.name)) return;
        if (query && s.name.toLowerCase().indexOf(query) < 0) return;
        seen.add(s.name);
        out.push({ module: m.name, kind, type: s.type, name: s.name, address: s.address.toString(), offset: "0x" + s.address.sub(m.base).toString(16), size: s.size || null });
      };
      for (const e of m.enumerateExports()) push("export", e);
      try {
        for (const s of m.enumerateSymbols()) if (s.isGlobal || s.type === "function" || s.type === "object") push("symbol", s);
      } catch (e) {}
    }
    return out;
  }

  return { sym, rel, fn, call, read, write, struct, writeStruct, chain, addr, catalog, types: Object.keys(readers) };
})();
