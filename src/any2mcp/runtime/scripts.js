const Scripts = (() => {
  const exp = (n) => Module.findGlobalExportByName(n);
  const nf = (n, ret, args) => {
    const p = exp(n);
    if (!p) throw new Error("missing export " + n);
    return new NativeFunction(p, ret, args);
  };
  const cstr = (s) => Memory.allocUtf8String(String(s));
  let mallocFn = null;
  let freeFn = null;
  const malloc = (n) => (mallocFn || (mallocFn = nf("malloc", "pointer", ["size_t"])))(n);
  const free = (p) => (freeFn || (freeFn = nf("free", "void", ["pointer"])))(p);

  function heapString(s) {
    const bytes = utf8Bytes(s);
    const p = malloc(bytes.length + 1);
    p.writeByteArray(bytes);
    p.add(bytes.length).writeU8(0);
    return p;
  }

  function needMain() {
    if (!isMainThread()) throw new Error("run this on the program's main thread: set pump(kind=\"idle\")");
  }

  function utf8Bytes(s) {
    const out = [];
    for (const ch of String(s)) {
      let c = ch.codePointAt(0);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }

  const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  function base64(s) {
    const b = utf8Bytes(s);
    let out = "";
    for (let i = 0; i < b.length; i += 3) {
      const n = (b[i] << 16) | ((b[i + 1] || 0) << 8) | (b[i + 2] || 0);
      out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < b.length ? B64[(n >> 6) & 63] : "=") + (i + 2 < b.length ? B64[n & 63] : "=");
    }
    return out;
  }

  function outFile() {
    return "/tmp/any2mcp-" + Process.id + "-" + Math.floor(Math.random() * 1e9) + ".out";
  }

  function readAndRemove(path) {
    let text = "";
    try { text = File.readAllText(path); } catch (e) {}
    try { nf("unlink", "int", ["pointer"])(cstr(path)); } catch (e) {}
    return text;
  }

  const shq = (v) => "'" + String(v).replace(/'/g, "'\\''") + "'";

  const tcl = (() => {
    let interp = null;
    const grab = (p) => { if (!interp && p && !p.isNull()) interp = p; };
    whenModule((m) => /libtcl/i.test(m.name) || (m === Process.mainModule && !!m.findExportByName("Tcl_CreateInterp")), () => {
      const hooks = [];
      const create = exp("Tcl_CreateInterp");
      if (create) hooks.push(Interceptor.attach(create, { onLeave(r) { grab(r); } }));
      for (const n of ["Tcl_ResetResult", "Tcl_GetObjResult", "Tcl_SetObjResult"]) {
        const a = exp(n);
        if (a) hooks.push(Interceptor.attach(a, { onEnter(args) { grab(args[0]); } }));
      }
    });
    function run(code, args) {
      needMain();
      if (!interp) throw new Error("no Tcl interpreter seen yet, let the program run a moment");
      const setVar = nf("Tcl_SetVar2", "pointer", ["pointer", "pointer", "pointer", "pointer", "int"]);
      for (const k of Object.keys(args || {})) {
        const v = args[k];
        setVar(interp, cstr("args"), cstr(k), cstr(typeof v === "string" ? v : JSON.stringify(v)), 1);
      }
      const rc = nf("Tcl_EvalEx", "int", ["pointer", "pointer", "int", "int"])(interp, cstr(code), -1, 0x20000);
      const res = nf("Tcl_GetStringResult", "pointer", ["pointer"])(interp).readUtf8String();
      if (rc === 1) {
        const info = nf("Tcl_GetVar2", "pointer", ["pointer", "pointer", "pointer", "int"])(interp, cstr("errorInfo"), NULL, 1);
        throw new Error("tcl: " + (info.isNull() ? res : info.readUtf8String()));
      }
      return res;
    }
    return { run, active: () => !!exp("Tcl_EvalEx") };
  })();

  const perl = (() => {
    function run(code, args) {
      needMain();
      const cur = exp("PL_curinterp");
      if (!cur) throw new Error("no perl interpreter in this process");
      const my = cur.readPointer();
      if (my.isNull()) throw new Error("perl interpreter not created yet");
      const threaded = !!(exp("PL_thr_key") || exp("Perl_croak_nocontext") || exp("Perl_get_context"));
      const src = "do { require JSON::PP; require MIME::Base64;" +
        " my $__j = JSON::PP->new->allow_nonref->allow_blessed->allow_unknown->canonical;" +
        " my $args = JSON::PP->new->utf8->decode(MIME::Base64::decode_base64('" + base64(JSON.stringify(args || {})) + "'));" +
        " my @__v = eval { (sub { " + code + "\n })->() };" +
        " $@ ? $__j->encode({ok => JSON::PP::false, error => \"$@\"}) : $__j->encode({ok => JSON::PP::true, value => (@__v == 1 ? $__v[0] : \\@__v)}) }";
      const evalPv = threaded ? nf("Perl_eval_pv", "pointer", ["pointer", "pointer", "int"]) : nf("Perl_eval_pv", "pointer", ["pointer", "int"]);
      const sv = threaded ? evalPv(my, cstr(src), 0) : evalPv(cstr(src), 0);
      if (sv.isNull()) throw new Error("perl eval returned nothing");
      const len = Memory.alloc(8);
      const toPv = threaded ? nf("Perl_sv_2pv_flags", "pointer", ["pointer", "pointer", "pointer", "uint32"]) : nf("Perl_sv_2pv_flags", "pointer", ["pointer", "pointer", "uint32"]);
      const p = threaded ? toPv(my, sv, len, 2) : toPv(sv, len, 2);
      const out = JSON.parse(p.readUtf8String(len.readU64().toNumber()));
      if (!out.ok) throw new Error("perl: " + out.error);
      return out.value;
    }
    return { run, active: () => !!exp("Perl_eval_pv") };
  })();

  const scheme = (() => {
    const HELPER = `
(define (a2m-esc s)
  (string-concatenate
    (map (lambda (c)
           (cond ((char=? c #\\") "\\\\\\"") ((char=? c #\\\\) "\\\\\\\\") ((char=? c #\\newline) "\\\\n")
                 ((char=? c #\\tab) "\\\\t") ((char<? c #\\space) "") (else (string c))))
         (string->list s))))
(define (a2m-key k) (cond ((string? k) k) ((symbol? k) (symbol->string k)) ((keyword? k) (symbol->string (keyword->symbol k))) (else #f)))
(define (a2m-alist? v) (and (pair? v) (list? v) (and-map (lambda (e) (and (pair? e) (a2m-key (car e)))) v)))
(define (a2m-json v)
  (cond ((eq? v #t) "true") ((eq? v #f) "false") ((null? v) "[]") ((unspecified? v) "null")
        ((and (number? v) (exact? v) (integer? v)) (number->string v))
        ((real? v) (number->string (exact->inexact v)))
        ((string? v) (string-append "\\"" (a2m-esc v) "\\""))
        ((symbol? v) (a2m-json (symbol->string v)))
        ((a2m-alist? v) (string-append "{" (string-join (map (lambda (e) (string-append (a2m-json (a2m-key (car e))) ":" (a2m-json (cdr e)))) v) ",") "}"))
        ((list? v) (string-append "[" (string-join (map a2m-json v) ",") "]"))
        ((pair? v) (a2m-json (list (car v) (cdr v))))
        ((vector? v) (a2m-json (vector->list v)))
        ((hash-table? v) (a2m-json (hash-map->list cons v)))
        (else (a2m-json (object->string v)))))
(define (a2m-run thunk)
  (catch #t
    (lambda () (a2m-json (list (cons "ok" #t) (cons "value" (thunk)))))
    (lambda (key . rest) (a2m-json (list (cons "ok" #f) (cons "error" (object->string (cons key rest))))))))
`;
    let ready = false;
    function lit(v) {
      if (v === null || v === undefined) return "#f";
      if (typeof v === "boolean") return v ? "#t" : "#f";
      if (typeof v === "number") return String(v);
      if (typeof v === "string") return "\"" + v.replace(/\\/g, "\\\\").replace(/"/g, "\\\"") + "\"";
      if (Array.isArray(v)) return "(" + v.map(lit).join(" ") + ")";
      return "(" + Object.keys(v).map((k) => "(" + lit(k) + " . " + lit(v[k]) + ")").join(" ") + ")";
    }
    function run(code, args) {
      needMain();
      const ev = nf("scm_c_eval_string", "pointer", ["pointer"]);
      if (!ready) {
        ev(cstr(HELPER));
        ready = true;
      }
      const src = "(a2m-run (lambda () (let ((args (quote " + lit(args || {}) + "))) " + code + "\n)))";
      const r = ev(cstr(src));
      const s = nf("scm_to_utf8_string", "pointer", ["pointer"])(r);
      const out = JSON.parse(s.readUtf8String());
      free(s);
      if (!out.ok) throw new Error("scheme: " + out.error);
      return out.value;
    }
    return { run, active: () => !!exp("scm_c_eval_string") };
  })();

  function shellRun(kind, code, args) {
    needMain();
    const path = outFile();
    const assigns = Object.keys(args || {}).map((k) => "arg_" + k.replace(/[^A-Za-z0-9_]/g, "_") + "=" + shq(typeof args[k] === "string" ? args[k] : JSON.stringify(args[k])) + "\n").join("");
    const src = assigns + "{\n" + code + "\n} >" + shq(path) + " 2>&1\n__a2m_rc=$?\n";
    if (kind === "bash") {
      nf("parse_and_execute", "int", ["pointer", "pointer", "int"])(heapString(src), cstr("any2mcp"), 0x1 | 0x4);
      const rc = nf("get_string_value", "pointer", ["pointer"])(cstr("__a2m_rc"));
      return { output: readAndRemove(path), status: rc.isNull() ? null : parseInt(rc.readUtf8String(), 10) };
    }
    nf("execstring", "void", ["pointer", "int", "int", "pointer"])(cstr(src), 1, 0, cstr("any2mcp"));
    const rc = nf("getsparam", "pointer", ["pointer"])(cstr("__a2m_rc"));
    return { output: readAndRemove(path), status: rc.isNull() ? null : parseInt(rc.readUtf8String(), 10) };
  }

  const bash = { run: (code, args) => shellRun("bash", code, args), active: () => !!exp("parse_and_execute") };
  const zsh = { run: (code, args) => shellRun("zsh", code, args), active: () => !!exp("execstring") && !!exp("getsparam") };

  const vim = (() => {
    let ready = false;
    const FN = [
      "function! A2mRun(code, isexpr) abort",
      "  try",
      "    if a:isexpr",
      "      return json_encode({'ok': v:true, 'value': eval(a:code)})",
      "    endif",
      "    return json_encode({'ok': v:true, 'value': execute(split(a:code, \"\\n\"))})",
      "  catch",
      "    return json_encode({'ok': v:false, 'error': v:exception . ' at ' . v:throwpoint})",
      "  endtry",
      "endfunction",
    ];
    const sq = (s) => "'" + String(s).replace(/'/g, "''") + "'";
    const COMMAND = /^\s*(:|let\b|unlet\b|set\b|setlocal\b|call\b|echo|exe|execute\b|normal\b|norm\b|if\b|for\b|while\b|function\b|command\b|[nvxsoilc]?(nore)?map\b|autocmd\b|au\b|edit\b|e\b|write\b|w\b|bdelete\b|buffer\b|b\b|source\b|silent\b|redir\b|lua\b|python3?\b|py3?\b)/;
    function ev(expr) {
      const p = nf("eval_to_string", "pointer", ["pointer", "int", "int"])(cstr(expr), 0, 0);
      if (p.isNull()) throw new Error("vim could not evaluate the helper call");
      const s = p.readUtf8String();
      nf("vim_free", "void", ["pointer"])(p);
      return s;
    }
    function run(code, args) {
      needMain();
      if (!ready) {
        ev("execute(json_decode(" + sq(JSON.stringify(FN)) + "))");
        ready = true;
      }
      if (args && Object.keys(args).length) ev("execute('let g:args = ' . json_encode(json_decode(" + sq(JSON.stringify(args)) + ")))");
      const isExpr = !(code.indexOf("\n") >= 0 || COMMAND.test(code));
      const out = JSON.parse(ev("A2mRun(json_decode(" + sq(JSON.stringify(code)) + "), " + (isExpr ? 1 : 0) + ")"));
      if (!out.ok) throw new Error("vim: " + out.error);
      return out.value;
    }
    return { run, active: () => !!exp("eval_to_string") && !!exp("do_cmdline_cmd") };
  })();

  return { tcl, perl, scheme, bash, zsh, vim };
})();

const Tcl = Scripts.tcl;
const Perl = Scripts.perl;
const Scm = Scripts.scheme;
const Bash = Scripts.bash;
const Zsh = Scripts.zsh;
const Vim = Scripts.vim;
