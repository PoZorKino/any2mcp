const L = (() => {
  const HELPER = `
local function enc(v, depth, seen)
  local t = type(v)
  if t == "nil" then return "null" end
  if t == "boolean" then return v and "true" or "false" end
  if t == "number" then
    if v ~= v or v == math.huge or v == -math.huge then return '"' .. tostring(v) .. '"' end
    if math.floor(v) == v and math.abs(v) < 1e15 then return string.format("%d", v) end
    return string.format("%.10g", v)
  end
  if t == "string" then
    return '"' .. v:gsub('[%c"\\\\]', function(c)
      local m = { ['"'] = '\\\\"', ['\\\\'] = '\\\\\\\\', ['\\n'] = '\\\\n', ['\\r'] = '\\\\r', ['\\t'] = '\\\\t' }
      return m[c] or string.format("\\\\u%04x", c:byte())
    end) .. '"'
  end
  if t == "table" then
    if seen[v] then return '"<cycle>"' end
    if depth <= 0 then return '"' .. tostring(v) .. '"' end
    seen[v] = true
    local n = #v
    local count = 0
    for _ in pairs(v) do count = count + 1 if count > n then break end end
    local out = {}
    if n > 0 and count == n then
      for i = 1, math.min(n, 500) do out[#out + 1] = enc(v[i], depth - 1, seen) end
      seen[v] = nil
      return "[" .. table.concat(out, ",") .. "]"
    end
    local k = 0
    for key, val in pairs(v) do
      k = k + 1
      if k > 500 then break end
      out[#out + 1] = enc(tostring(key), 1, seen) .. ":" .. enc(val, depth - 1, seen)
    end
    seen[v] = nil
    return "{" .. table.concat(out, ",") .. "}"
  end
  return '"' .. tostring(v) .. '"'
end
__any2mcp_json = function(v) return enc(v, 5, {}) end
`;

  let api = null;
  let state = null;
  let helperOn = null;

  function bind() {
    if (api) return api;
    const f = (n) => Module.findGlobalExportByName(n);
    const loadstring = f("luaL_loadstring");
    if (!loadstring) throw new Error("no lua runtime in this process");
    api = {
      loadstring: new NativeFunction(loadstring, "int", ["pointer", "pointer"]),
      gettop: new NativeFunction(f("lua_gettop"), "int", ["pointer"]),
      settop: new NativeFunction(f("lua_settop"), "void", ["pointer", "int"]),
      tolstring: new NativeFunction(f("lua_tolstring"), "pointer", ["pointer", "int", "pointer"]),
    };
    const pcallk = f("lua_pcallk");
    const pcall = f("lua_pcall");
    if (pcallk) {
      const fn = new NativeFunction(pcallk, "int", ["pointer", "int", "int", "int", "pointer", "pointer"]);
      api.pcall = (Ls, a, r, e) => fn(Ls, a, r, e, NULL, NULL);
      api.pcallAddress = pcallk;
    } else if (pcall) {
      const fn = new NativeFunction(pcall, "int", ["pointer", "int", "int", "int"]);
      api.pcall = (Ls, a, r, e) => fn(Ls, a, r, e);
      api.pcallAddress = pcall;
    } else {
      throw new Error("lua found but no lua_pcall / lua_pcallk export");
    }
    return api;
  }

  function pumpAddress() {
    return bind().pcallAddress;
  }

  function capture(args) {
    state = args[0];
  }

  whenModule((m) => !!m.findExportByName("luaL_loadstring"), (m) => {
    const p = m.findExportByName("lua_pcallk") || m.findExportByName("lua_pcall");
    if (!p) return;
    const h = Interceptor.attach(p, {
      onEnter(args) {
        if (!state) state = args[0];
        if (state) setTimeout(() => h.detach(), 0);
      },
    });
  });

  function toLua(v) {
    if (v === null || v === undefined) return "nil";
    if (typeof v === "boolean") return v ? "true" : "false";
    if (typeof v === "number") return isFinite(v) ? String(v) : "0";
    if (typeof v === "string") return JSON.stringify(v).replace(/\\u([0-9a-fA-F]{4})/g, (m, h) => "\\u{" + h + "}");
    if (Array.isArray(v)) return "{" + v.map(toLua).join(",") + "}";
    return "{" + Object.keys(v).map((k) => "[" + toLua(k) + "]=" + toLua(v[k])).join(",") + "}";
  }

  function exec(src) {
    const top = api.gettop(state);
    try {
      if (api.loadstring(state, Memory.allocUtf8String(src)) !== 0) {
        const e = api.tolstring(state, -1, NULL);
        throw new Error("lua syntax: " + (e.isNull() ? "?" : e.readUtf8String()));
      }
      if (api.pcall(state, 0, 1, 0) !== 0) {
        const e = api.tolstring(state, -1, NULL);
        throw new Error("lua error: " + (e.isNull() ? "?" : e.readUtf8String()));
      }
      const s = api.tolstring(state, -1, NULL);
      return s.isNull() ? null : s.readUtf8String();
    } finally {
      api.settop(state, top);
    }
  }

  function canLoad(src) {
    const top = api.gettop(state);
    const ok = api.loadstring(state, Memory.allocUtf8String(src)) === 0;
    api.settop(state, top);
    return ok;
  }

  function run(code, args) {
    bind();
    if (!state) throw new Error("no lua_State seen yet: set pump(kind=\"lua\") and let the program run a frame");
    if (helperOn !== state.toString()) {
      exec(HELPER + "\nreturn 'ok'");
      helperOn = state.toString();
    }
    const argsLua = "local args = " + toLua(args || {}) + "\n";
    const asExpr = "return (" + code + "\n)";
    const body = canLoad(argsLua + asExpr) ? asExpr : code;
    const wrapped = argsLua + "return __any2mcp_json((function(...) " + body + "\nend)())";
    const out = exec(wrapped);
    return out === null ? null : JSON.parse(out);
  }

  return { run, eval: (code) => run(code, {}), pumpAddress, capture, state: () => state };
})();
