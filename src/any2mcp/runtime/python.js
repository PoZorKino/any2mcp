const P = (() => {
  const SIGS = {
    Py_IsInitialized: ["int", []],
    PyGILState_Ensure: ["int", []],
    PyGILState_Release: ["void", ["int"]],
    PyRun_SimpleString: ["int", ["pointer"]],
    PyImport_AddModule: ["pointer", ["pointer"]],
    PyObject_GetAttrString: ["pointer", ["pointer", "pointer"]],
    PyUnicode_AsUTF8: ["pointer", ["pointer"]],
    PyObject_DelAttrString: ["int", ["pointer", "pointer"]],
    PyErr_Clear: ["void", []],
    Py_DecRef: ["void", ["pointer"]],
  };

  const WRAPPER = `
def __any2mcp_run(src, args_json):
    import json, traceback, builtins, __main__
    g = __main__.__dict__
    g["args"] = json.loads(args_json)
    try:
        try:
            code = compile(src, "<any2mcp>", "eval")
            result = eval(code, g)
        except SyntaxError:
            code = compile("def __any2mcp_body():\\n" + "\\n".join("    " + l for l in src.splitlines()), "<any2mcp>", "exec")
            exec(code, g)
            result = g["__any2mcp_body"]()
        out = {"ok": True, "value": result}
    except BaseException:
        out = {"ok": False, "error": traceback.format_exc(limit=6)}
    def plain(v, depth=4):
        if v is None or isinstance(v, (bool, int, float, str)):
            return v
        if depth <= 0:
            return repr(v)[:200]
        if isinstance(v, dict):
            return {str(k): plain(x, depth - 1) for k, x in list(v.items())[:500]}
        if isinstance(v, (list, tuple, set, frozenset)):
            return [plain(x, depth - 1) for x in list(v)[:500]]
        return repr(v)[:500]
    if out.get("ok"):
        out["value"] = plain(out["value"])
    builtins.__any2mcp_out = json.dumps(out)
import builtins as __b
__b.__any2mcp_run = __any2mcp_run
`;

  let api = null;
  let installed = false;

  function bind() {
    if (api) return api;
    if (!Module.findGlobalExportByName("PyRun_SimpleString")) throw new Error("no python runtime in this process");
    api = {};
    for (const name of Object.keys(SIGS)) {
      const p = Module.findGlobalExportByName(name);
      if (!p) throw new Error("python export missing: " + name);
      api[name] = new NativeFunction(p, SIGS[name][0], SIGS[name][1]);
    }
    if (!api.Py_IsInitialized()) {
      api = null;
      throw new Error("python is loaded but not initialized yet, try again in a moment");
    }
    return api;
  }

  function withGil(fn) {
    bind();
    const g = api.PyGILState_Ensure();
    try {
      return fn();
    } finally {
      api.PyGILState_Release(g);
    }
  }

  function readOut() {
    const b = api.PyImport_AddModule(Memory.allocUtf8String("builtins"));
    const o = api.PyObject_GetAttrString(b, Memory.allocUtf8String("__any2mcp_out"));
    if (o.isNull()) {
      api.PyErr_Clear();
      throw new Error("python wrapper produced no output");
    }
    const s = api.PyUnicode_AsUTF8(o).readUtf8String();
    api.Py_DecRef(o);
    api.PyObject_DelAttrString(b, Memory.allocUtf8String("__any2mcp_out"));
    return JSON.parse(s);
  }

  function run(src, args) {
    return withGil(() => {
      if (!installed) {
        if (api.PyRun_SimpleString(Memory.allocUtf8String(WRAPPER)) !== 0) throw new Error("could not install the python helper");
        installed = true;
      }
      const call = "__any2mcp_run(" + JSON.stringify(String(src)) + ", " + JSON.stringify(JSON.stringify(args || {})) + ")";
      if (api.PyRun_SimpleString(Memory.allocUtf8String(call)) !== 0) throw new Error("python helper call failed");
      const out = readOut();
      if (!out.ok) throw new Error(out.error);
      return out.value;
    });
  }

  return { run, eval: (src) => run(src, {}) };
})();
