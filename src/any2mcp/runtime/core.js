const A2M = {
  tools: {},
  queue: [],
  pump: null,
  pumpSpec: null,
  pumpTimeoutMs: 3000,
  converters: [],
  afterJob: [],
  beforeDirect: [],
};

function tool(name, fn) {
  A2M.tools[name] = fn;
}

function pumpSpec(spec) {
  A2M.pumpSpec = spec;
}

function pumpAt(address) {
  if (A2M.pump) A2M.pump.detach();
  A2M.pump = Interceptor.attach(ptr(address), {
    onEnter() {
      drainQueue();
    },
  });
  return ptr(address);
}

function drainQueue() {
  const jobs = A2M.queue.splice(0);
  for (const job of jobs) runJob(job);
}

function runJob(job) {
  let out;
  try {
    out = { ok: true, value: toPlain(job.fn(), job.depth || 6) };
  } catch (e) {
    out = { ok: false, error: errorText(e) };
  }
  for (const hook of A2M.afterJob) {
    try { hook(); } catch (e) {}
  }
  clearTimeout(job.timer);
  job.resolve(out);
}

function errorText(e) {
  if (e && e.stack) return String(e.stack).split("\n").slice(0, 6).join("\n");
  return String(e);
}

function ensurePump() {
  if (A2M.pump || !A2M.pumpSpec) return;
  const spec = A2M.pumpSpec;
  if (spec.kind === "native") pumpAt(N.sym(spec.symbol, spec.module));
  else if (spec.kind === "mono") pumpAt(M.methodAddress(spec.class, spec.method));
  else if (spec.kind === "address") pumpAt(spec.address);
}

function schedule(fn, depth) {
  try {
    ensurePump();
  } catch (e) {
    return Promise.resolve({ ok: false, error: "pump setup failed: " + errorText(e) });
  }
  if (!A2M.pump) {
    for (const hook of A2M.beforeDirect) hook();
    return new Promise((resolve) => runJob({ fn, resolve, timer: null, depth }));
  }
  return new Promise((resolve) => {
    const job = { fn, resolve, timer: null, depth };
    job.timer = setTimeout(() => {
      const i = A2M.queue.indexOf(job);
      if (i < 0) return;
      A2M.queue.splice(i, 1);
      resolve({ ok: false, error: "the game loop did not tick within " + A2M.pumpTimeoutMs + "ms (paused, minimized or loading?)" });
    }, A2M.pumpTimeoutMs);
    A2M.queue.push(job);
  });
}

function toPlain(v, depth) {
  if (v === undefined || v === null) return null;
  for (const conv of A2M.converters) {
    const r = conv(v, depth);
    if (r !== undefined) return r;
  }
  if (v instanceof NativePointer) return v.toString();
  if (v instanceof Int64 || v instanceof UInt64) return v.toNumber();
  if (v instanceof ArrayBuffer) return Array.from(new Uint8Array(v));
  if (Array.isArray(v)) return depth <= 0 ? "[" + v.length + " items]" : v.map((x) => toPlain(x, depth - 1));
  if (typeof v === "object") {
    if (depth <= 0) return "{...}";
    const out = {};
    for (const k of Object.keys(v)) out[k] = toPlain(v[k], depth - 1);
    return out;
  }
  if (typeof v === "number" && !isFinite(v)) return String(v);
  return v;
}

function compileSnippet(src) {
  try {
    return new Function("args", "return (" + src + "\n);");
  } catch (e) {
    return new Function("args", src);
  }
}

function runtimes() {
  const found = [];
  if (Module.findGlobalExportByName("mono_get_root_domain")) found.push("mono");
  if (Module.findGlobalExportByName("il2cpp_domain_get")) found.push("il2cpp");
  if (Module.findGlobalExportByName("CreateInterface")) found.push("source-engine");
  if (Process.findModuleByName("libjvm.so") || Process.findModuleByName("jvm.dll")) found.push("jvm");
  if (Module.findGlobalExportByName("lua_pcall") || Module.findGlobalExportByName("luaL_loadstring")) found.push("lua");
  found.push("native");
  return found;
}

rpc.exports = {
  info() {
    const main = Process.mainModule;
    return {
      pid: Process.id,
      arch: Process.arch,
      platform: Process.platform,
      main: { name: main.name, path: main.path, base: main.base.toString(), size: main.size },
      modules: Process.enumerateModules().map((m) => m.name),
      runtimes: runtimes(),
      tools: Object.keys(A2M.tools),
      pump: A2M.pump ? "on" : A2M.pumpSpec ? "pending" : "off",
    };
  },
  callTool(name, args) {
    const fn = A2M.tools[name];
    if (!fn) return Promise.resolve({ ok: false, error: "no tool named " + name });
    return schedule(() => fn(args || {}));
  },
  evalJs(src, args) {
    let fn;
    try {
      fn = compileSnippet(src);
    } catch (e) {
      return Promise.resolve({ ok: false, error: errorText(e) });
    }
    return schedule(() => fn(args || {}));
  },
  catalog(kind, opts) {
    if (kind === "mono") return schedule(() => M.catalog(opts || {}), 50);
    return Promise.resolve({ ok: true, value: N.catalog(opts || {}) });
  },
};
