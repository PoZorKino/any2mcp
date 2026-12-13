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

  const SIZES = { u8: 1, s8: 1, bool: 1, u16: 2, s16: 2, int: 4, s32: 4, uint: 4, u32: 4, float: 4, s64: 8, u64: 8, double: 8 };
  const scanState = { type: null, cands: [], last: [] };
  const MAX_CANDS = 2000000;

  function pattern(value, type) {
    const size = SIZES[type];
    if (!size) throw new Error("scan types: " + Object.keys(SIZES).join(" "));
    const buf = Memory.alloc(8);
    writers[type](buf, value);
    return Array.from(new Uint8Array(buf.readByteArray(size))).map((b) => ("0" + b.toString(16)).slice(-2)).join(" ");
  }

  function scanRanges(opts) {
    const ranges = Process.enumerateRanges({ protection: "rw-", coalesce: true });
    if (!opts.module) return ranges;
    const m = Process.getModuleByName(opts.module);
    const end = m.base.add(m.size);
    return ranges.filter((r) => r.base.compare(end) < 0 && r.base.add(r.size).compare(m.base) > 0);
  }

  function cloaked(a) {
    try { return typeof Cloak !== "undefined" && Cloak.hasRangeContaining(a); } catch (e) { return false; }
  }

  function near(a, b, type) {
    if (type === "float" || type === "double") return Math.abs(a - b) <= Math.max(1e-3, Math.abs(b) * 1e-5);
    return a === b;
  }

  function scan(value, type, opts) {
    opts = opts || {};
    type = type || "int";
    const pat = pattern(value, type);
    const cands = [];
    let truncated = false;
    for (const r of scanRanges(opts)) {
      if (r.size > 1024 * 1024 * 1024) continue;
      let hits;
      try { hits = Memory.scanSync(r.base, r.size, pat); } catch (e) { continue; }
      for (const h of hits) {
        if (cloaked(h.address)) continue;
        if (cands.length >= MAX_CANDS) { truncated = true; break; }
        cands.push(h.address);
      }
      if (truncated) break;
    }
    scanState.type = type;
    scanState.cands = cands;
    scanState.last = cands.map(() => value);
    return { found: cands.length, truncated, type, sample: results(10) };
  }

  function next(test) {
    if (!scanState.type) throw new Error("run scan first");
    const type = scanState.type;
    const keep = [];
    const keepLast = [];
    for (let i = 0; i < scanState.cands.length; i++) {
      const a = scanState.cands[i];
      let v;
      try { v = readers[type](a); } catch (e) { continue; }
      const old = scanState.last[i];
      let ok;
      if (typeof test === "number") ok = near(v, test, type);
      else if (test === "changed") ok = v !== old;
      else if (test === "unchanged") ok = v === old;
      else if (test === "increased") ok = v > old;
      else if (test === "decreased") ok = v < old;
      else throw new Error("next takes a number or changed, unchanged, increased, decreased");
      if (ok) { keep.push(a); keepLast.push(v); }
    }
    scanState.cands = keep;
    scanState.last = keepLast;
    return { left: keep.length, sample: results(10) };
  }

  function describe(a) {
    const m = Process.findModuleByAddress(a);
    if (m) return { address: a.toString(), module: m.name, offset: "0x" + a.sub(m.base).toString(16), stable: true };
    const r = Process.findRangeByAddress(a);
    return { address: a.toString(), module: null, region: r && r.file ? r.file.path : "heap/anonymous", stable: false };
  }

  function results(limit) {
    const type = scanState.type;
    return scanState.cands.slice(0, limit || 50).map((a) => {
      const d = describe(a);
      try { d.value = readers[type](a); } catch (e) { d.value = null; }
      return d;
    });
  }

  function num(p) {
    return parseInt(ptr(p).toString(), 16);
  }

  function moduleRanges(name) {
    const m = name ? Process.getModuleByName(name) : Process.mainModule;
    const end = m.base.add(m.size);
    return { module: m, ranges: Process.enumerateRanges({ protection: "rw-", coalesce: true }).filter((r) => r.base.compare(end) < 0 && r.base.add(r.size).compare(m.base) > 0) };
  }

  function pointersInto(ranges, windows, limit, budget) {
    windows.sort((a, b) => a.lo - b.lo);
    const out = [];
    let scanned = 0;
    const CHUNK = 1 << 20;
    for (const r of ranges) {
      if (cloaked(r.base)) continue;
      for (let off = 0; off < r.size; off += CHUNK) {
        if (scanned > budget || out.length >= limit) return out;
        const n = Math.min(CHUNK, r.size - off);
        let buf;
        try { buf = r.base.add(off).readByteArray(n); } catch (e) { continue; }
        scanned += n;
        const u = new Uint32Array(buf, 0, (n >> 3) << 1);
        const base = num(r.base.add(off));
        for (let i = 0; i < u.length; i += 2) {
          const hi = u[i + 1];
          if (hi === 0 || hi > 0x7fff) continue;
          const v = hi * 4294967296 + u[i];
          let lo = 0, top = windows.length - 1, hit = -1;
          while (lo <= top) {
            const mid = (lo + top) >> 1;
            if (windows[mid].lo <= v) { hit = mid; lo = mid + 1; } else top = mid - 1;
          }
          for (let j = hit; j >= 0 && j > hit - 4; j--) {
            const w = windows[j];
            if (v >= w.lo && v <= w.hi) {
              out.push({ at: base + i * 4, value: v, window: w });
              break;
            }
          }
          if (out.length >= limit) return out;
        }
      }
    }
    return out;
  }

  function resolveChain(c) {
    try {
      return chain(rel(c.module, c.offset), c.offsets);
    } catch (e) {
      return null;
    }
  }

  function pointerScan(address, opts) {
    opts = opts || {};
    const target = num(address);
    const maxOff = opts.maxOffset || 0x400;
    const depth = opts.depth || 2;
    const { module: mod, ranges: statics } = moduleRanges(opts.module);
    const modBase = num(mod.base);
    const hex = (n) => "0x" + n.toString(16);
    const chains = [];
    const top = { lo: target - maxOff, hi: target, target };
    for (const h of pointersInto(statics, [top], 200, 64 << 20)) {
      chains.push({ module: mod.name, offset: hex(h.at - modBase), offsets: [0, target - h.value] });
    }
    if (depth >= 2) {
      const heap = Process.enumerateRanges({ protection: "rw-", coalesce: true });
      const mids = pointersInto(heap, [top], 4000, opts.budget || 768 << 20);
      const windows = mids.map((m) => ({ lo: m.at - maxOff, hi: m.at, mid: m }));
      if (windows.length) {
        for (const h of pointersInto(statics, windows, 400, 64 << 20)) {
          const m = h.window.mid;
          chains.push({ module: mod.name, offset: hex(h.at - modBase), offsets: [0, m.at - h.value, target - m.value] });
        }
      }
    }
    const good = [];
    const seen = new Set();
    for (const c of chains) {
      const key = c.offset + c.offsets.join(",");
      if (seen.has(key)) continue;
      seen.add(key);
      const r = resolveChain(c);
      if (r && num(r) === target) {
        c.offsets = c.offsets.map((o) => "0x" + o.toString(16));
        c.use = "N.chain(N.rel(" + JSON.stringify(c.module) + ", " + c.offset + "), [" + c.offsets.join(", ") + "])";
        good.push(c);
      }
    }
    good.sort((a, b) => a.offsets.length - b.offsets.length);
    return { target: ptr(address).toString(), found: good.length, chains: good.slice(0, opts.limit || 20) };
  }

  function scanOp(op, args) {
    if (op === "pointers") return pointerScan(args.address, args);
    args = args || {};
    if (op === "scan") return scan(args.value, args.type, args);
    if (op === "next") return next(args.test);
    if (op === "results") return { left: scanState.cands.length, type: scanState.type, results: results(args.limit) };
    throw new Error("scan ops: scan, next, results");
  }

  function dwords(target, count, offset) {
    const a = addr(target, offset);
    return Array.from(new Int32Array(a.readByteArray(4 * (count || 64))));
  }

  function floats(target, count, offset) {
    const a = addr(target, offset);
    return Array.from(new Float32Array(a.readByteArray(4 * (count || 64)))).map((f) => (isFinite(f) ? Math.round(f * 1e4) / 1e4 : String(f)));
  }

  const hooks = {};

  function hook(target, onEnter, onLeave, moduleName) {
    const a = sym(target, moduleName);
    const key = a.toString();
    if (hooks[key]) hooks[key].detach();
    hooks[key] = Interceptor.attach(a, {
      onEnter(args) {
        if (onEnter) try { onEnter.call(this, args); } catch (e) { emit("hook_error", { at: key, error: String(e) }); }
      },
      onLeave(ret) {
        if (onLeave) try { onLeave.call(this, ret); } catch (e) { emit("hook_error", { at: key, error: String(e) }); }
      },
    });
    return a;
  }

  return { dwords, floats, hook, sym, rel, fn, call, read, write, struct, writeStruct, chain, addr, catalog, scan, next, results, describe, scanOp, pointerScan, types: Object.keys(readers) };
})();
