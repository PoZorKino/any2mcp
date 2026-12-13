const A2M = {
  tools: {},
  queue: [],
  pump: null,
  pumpSpec: null,
  pumpTimeoutMs: 3000,
  converters: [],
  afterJob: [],
  frameHooks: [],
  beforeJob: [],
  events: [],
  eventSeq: 0,
  setupSrc: null,
  setupDone: false,
  beforeDirect: [],
};

function tool(name, fn) {
  A2M.tools[name] = fn;
}

function pumpSpec(spec) {
  A2M.pumpSpec = spec;
}

function setupSpec(src) {
  A2M.setupSrc = src;
}

function emit(type, data) {
  A2M.events.push({ seq: ++A2M.eventSeq, t: Date.now(), type, data: toPlain(data, 3) });
  if (A2M.events.length > 1000) A2M.events.splice(0, A2M.events.length - 1000);
}

function ensureSetup() {
  if (A2M.setupDone || !A2M.setupSrc) return;
  A2M.setupDone = true;
  try {
    compileSnippet(A2M.setupSrc)({});
  } catch (e) {
    A2M.setupDone = false;
    throw e;
  }
}

function isMainThread() {
  return Process.platform !== "linux" || Process.getCurrentThreadId() === Process.id;
}

function idlePump(maxWaitMs) {
  const cap = maxWaitMs || 50;
  const listeners = [];
  const ts = Memory.alloc(16);
  ts.writeU64(0);
  ts.add(8).writeU64(cap * 1000000);
  const tv = Memory.alloc(16);
  const tick = () => {
    runFrameHooks();
    drainQueue();
  };
  const spec = {
    poll: (a) => { const t = a[2].toInt32(); if (t < 0 || t > cap) a[2] = ptr(cap); },
    epoll_wait: (a) => { const t = a[3].toInt32(); if (t < 0 || t > cap) a[3] = ptr(cap); },
    epoll_pwait: (a) => { const t = a[3].toInt32(); if (t < 0 || t > cap) a[3] = ptr(cap); },
    ppoll: (a) => { if (a[2].isNull() || a[2].readU64() * 1000 + a[2].add(8).readU64() / 1e6 > cap) a[2] = ts; },
    select: (a) => {
      if (a[4].isNull() || a[4].readU64() * 1000 + a[4].add(8).readU64() / 1000 > cap) {
        tv.writeU64(0);
        tv.add(8).writeU64(cap * 1000);
        a[4] = tv;
      }
    },
    nanosleep: null,
    clock_nanosleep: null,
    pthread_cond_timedwait: null,
    Tcl_DoOneEvent: null,
    wait4: null,
    waitpid: null,
  };
  for (const name of Object.keys(spec)) {
    const addr = Module.findGlobalExportByName(name);
    if (!addr) continue;
    const clamp = spec[name];
    listeners.push(Interceptor.attach(addr, {
      onEnter(args) {
        if (!isMainThread()) return;
        if (clamp) clamp(args);
        tick();
      },
    }));
  }
  if (!listeners.length) throw new Error("no poll/select/epoll functions found for the idle pump");
  return { detach() { for (const l of listeners) l.detach(); } };
}

const moduleWaiters = [];
let moduleObserver = null;

function whenModule(test, fn) {
  for (const m of Process.enumerateModules()) {
    if (test(m)) {
      fn(m);
      return;
    }
  }
  moduleWaiters.push({ test, fn, done: false });
  if (!moduleObserver && Process.attachModuleObserver) {
    moduleObserver = Process.attachModuleObserver({
      onAdded(m) {
        for (const w of moduleWaiters) {
          if (!w.done && w.test(m)) {
            w.done = true;
            try { w.fn(m); } catch (e) {}
          }
        }
      },
    });
  }
}

const PRESENT_SYMBOLS = ["SDL_GL_SwapWindow", "glfwSwapBuffers", "glXSwapBuffers", "eglSwapBuffers", "vkQueuePresentKHR", "SwapBuffers", "wglSwapBuffers", "SDL_RenderPresent"];

function autoPumpAddress(candidates) {
  for (const name of candidates || PRESENT_SYMBOLS) {
    let a = null;
    try { a = N.sym(name); } catch (e) {}
    if (a) return { name, address: a };
  }
  return null;
}

function pumpAt(address, before) {
  if (A2M.pump) A2M.pump.detach();
  A2M.pump = Interceptor.attach(ptr(address), {
    onEnter(args) {
      if (before) before(args);
      runFrameHooks();
      drainQueue();
    },
  });
  return ptr(address);
}

function runFrameHooks() {
  const hooks = A2M.frameHooks.splice(0);
  for (const h of hooks) {
    let keep = false;
    try { keep = h(); } catch (e) {}
    if (keep) A2M.frameHooks.push(h);
  }
}

function waitFrames(n) {
  if (!A2M.pump) return Promise.reject(new Error("waitFrames needs a pump"));
  let left = Math.max(1, n | 0);
  return new Promise((resolve) => {
    A2M.frameHooks.push(() => {
      left--;
      if (left > 0) return true;
      resolve();
      return false;
    });
  });
}

function onFrame(fn) {
  A2M.frameHooks.push(fn);
}

function drainQueue() {
  const jobs = A2M.queue.splice(0);
  for (const job of jobs) runJob(job);
}

function finishJob(job, out) {
  for (const hook of A2M.afterJob) {
    try { hook(); } catch (e) {}
  }
  clearTimeout(job.timer);
  job.resolve(out);
}

function runJob(job) {
  for (const hook of A2M.beforeJob) {
    try { hook(); } catch (e) {}
  }
  let value;
  try {
    value = job.fn();
  } catch (e) {
    finishJob(job, { ok: false, error: errorText(e) });
    return;
  }
  if (value && typeof value.then === "function") {
    clearTimeout(job.timer);
    job.timer = null;
    value.then(
      (v) => {
        let out;
        try { out = { ok: true, value: toPlain(v, job.depth || 6) }; } catch (e) { out = { ok: false, error: errorText(e) }; }
        finishJob(job, out);
      },
      (e) => finishJob(job, { ok: false, error: errorText(e) })
    );
    return;
  }
  let out;
  try {
    out = { ok: true, value: toPlain(value, job.depth || 6) };
  } catch (e) {
    out = { ok: false, error: errorText(e) };
  }
  finishJob(job, out);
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
  else if (spec.kind === "lua") pumpAt(L.pumpAddress(), L.capture);
  else if (spec.kind === "idle") {
    if (A2M.pump) A2M.pump.detach();
    A2M.pump = idlePump(spec.max_wait_ms);
  }
  else if (spec.kind === "auto") {
    const found = autoPumpAddress(spec.symbols);
    if (!found) throw new Error("no present/swap function found yet (" + (spec.symbols || PRESENT_SYMBOLS).join(", ") + ")");
    A2M.pumpSpec = { kind: "native", symbol: found.name, auto: true };
    pumpAt(found.address);
  }
}

function schedule(fn, depth) {
  try {
    ensurePump();
  } catch (e) {
    return Promise.resolve({ ok: false, error: "pump setup failed: " + errorText(e) });
  }
  const job0 = fn;
  fn = () => {
    ensureSetup();
    return job0();
  };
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
  if (Module.findGlobalExportByName("PyRun_SimpleString")) found.push("python");
  if (Module.findGlobalExportByName("JNI_GetCreatedJavaVMs")) found.push("jvm");
  if (Process.enumerateModules().some((m) => /hostfxr/i.test(m.name)) && Process.enumerateModules().some((m) => /coreclr/i.test(m.name))) found.push("dotnet");
  if (Module.findGlobalExportByName("luaL_loadstring")) found.push("lua");
  if (Module.findGlobalExportByName("Tcl_EvalEx")) found.push("tcl");
  if (Module.findGlobalExportByName("Perl_eval_pv")) found.push("perl");
  if (Module.findGlobalExportByName("scm_c_eval_string")) found.push("scheme");
  if (Module.findGlobalExportByName("parse_and_execute") && Module.findGlobalExportByName("get_string_value")) found.push("bash");
  if (Module.findGlobalExportByName("execstring") && Module.findGlobalExportByName("getsparam")) found.push("zsh");
  if (Module.findGlobalExportByName("eval_to_string") && Module.findGlobalExportByName("do_cmdline_cmd")) found.push("vim");
  if (Module.findGlobalExportByName("nvim_exec2")) found.push("neovim");
  if (Module.findGlobalExportByName("napi_create_function") && Module.findGlobalExportByName("uv_run")) found.push("node");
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
      pump_spec: A2M.pumpSpec,
      setup: A2M.setupSrc ? (A2M.setupDone ? "done" : "pending") : "none",
      events: A2M.eventSeq,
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
  events(since, limit) {
    const s0 = since || 0;
    const list = A2M.events.filter((e) => e.seq > s0);
    return { last: A2M.eventSeq, events: list.slice(-(limit || 100)) };
  },
  memscan(op, args) {
    try {
      return { ok: true, value: toPlain(N.scanOp(op, args), 4) };
    } catch (e) {
      return { ok: false, error: errorText(e) };
    }
  },
  catalog(kind, opts) {
    if (kind === "mono") return schedule(() => M.catalog(opts || {}), 50);
    return Promise.resolve({ ok: true, value: N.catalog(opts || {}) });
  },
};
