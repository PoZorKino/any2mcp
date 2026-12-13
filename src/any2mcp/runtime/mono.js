const M = (() => {
  const SIGS = {
    mono_get_root_domain: ["pointer", []],
    mono_thread_attach: ["pointer", ["pointer"]],
    mono_assembly_foreach: ["void", ["pointer", "pointer"]],
    mono_assembly_get_image: ["pointer", ["pointer"]],
    mono_image_get_name: ["pointer", ["pointer"]],
    mono_image_get_table_rows: ["int", ["pointer", "int"]],
    mono_class_get: ["pointer", ["pointer", "uint32"]],
    mono_class_from_name: ["pointer", ["pointer", "pointer", "pointer"]],
    mono_class_get_name: ["pointer", ["pointer"]],
    mono_class_get_namespace: ["pointer", ["pointer"]],
    mono_class_get_parent: ["pointer", ["pointer"]],
    mono_class_get_nesting_type: ["pointer", ["pointer"]],
    mono_class_get_methods: ["pointer", ["pointer", "pointer"]],
    mono_class_get_fields: ["pointer", ["pointer", "pointer"]],
    mono_class_get_properties: ["pointer", ["pointer", "pointer"]],
    mono_class_get_field_from_name: ["pointer", ["pointer", "pointer"]],
    mono_class_get_property_from_name: ["pointer", ["pointer", "pointer"]],
    mono_class_vtable: ["pointer", ["pointer", "pointer"]],
    mono_class_is_valuetype: ["int", ["pointer"]],
    mono_class_is_enum: ["int", ["pointer"]],
    mono_class_enum_basetype: ["pointer", ["pointer"]],
    mono_class_get_type: ["pointer", ["pointer"]],
    mono_class_get_element_class: ["pointer", ["pointer"]],
    mono_class_from_mono_type: ["pointer", ["pointer"]],
    mono_class_value_size: ["int", ["pointer", "pointer"]],
    mono_class_init: ["int", ["pointer"]],
    mono_array_element_size: ["int", ["pointer"]],
    mono_method_get_name: ["pointer", ["pointer"]],
    mono_method_get_class: ["pointer", ["pointer"]],
    mono_method_signature: ["pointer", ["pointer"]],
    mono_method_get_flags: ["uint32", ["pointer", "pointer"]],
    mono_signature_get_param_count: ["uint32", ["pointer"]],
    mono_signature_get_return_type: ["pointer", ["pointer"]],
    mono_signature_get_params: ["pointer", ["pointer", "pointer"]],
    mono_type_get_name: ["pointer", ["pointer"]],
    mono_type_get_type: ["int", ["pointer"]],
    mono_field_get_name: ["pointer", ["pointer"]],
    mono_field_get_type: ["pointer", ["pointer"]],
    mono_field_get_flags: ["uint32", ["pointer"]],
    mono_field_get_offset: ["uint32", ["pointer"]],
    mono_field_get_parent: ["pointer", ["pointer"]],
    mono_field_get_value: ["void", ["pointer", "pointer", "pointer"]],
    mono_field_set_value: ["void", ["pointer", "pointer", "pointer"]],
    mono_field_static_get_value: ["void", ["pointer", "pointer", "pointer"]],
    mono_field_static_set_value: ["void", ["pointer", "pointer", "pointer"]],
    mono_property_get_name: ["pointer", ["pointer"]],
    mono_property_get_get_method: ["pointer", ["pointer"]],
    mono_property_get_set_method: ["pointer", ["pointer"]],
    mono_runtime_invoke: ["pointer", ["pointer", "pointer", "pointer", "pointer"]],
    mono_object_get_class: ["pointer", ["pointer"]],
    mono_object_new: ["pointer", ["pointer", "pointer"]],
    mono_object_unbox: ["pointer", ["pointer"]],
    mono_value_box: ["pointer", ["pointer", "pointer", "pointer"]],
    mono_string_new: ["pointer", ["pointer", "pointer"]],
    mono_string_to_utf8: ["pointer", ["pointer"]],
    mono_free: ["void", ["pointer"]],
    g_free: ["void", ["pointer"]],
    mono_compile_method: ["pointer", ["pointer"]],
    mono_array_length: ["uint", ["pointer"]],
    mono_array_addr_with_size: ["pointer", ["pointer", "int", "uint"]],
    mono_gchandle_new: ["uint32", ["pointer", "int"]],
    mono_gchandle_free: ["void", ["uint32"]],
  };

  const T = {
    VOID: 0x01, BOOLEAN: 0x02, CHAR: 0x03, I1: 0x04, U1: 0x05, I2: 0x06, U2: 0x07, I4: 0x08, U4: 0x09,
    I8: 0x0a, U8: 0x0b, R4: 0x0c, R8: 0x0d, STRING: 0x0e, PTR: 0x0f, VALUETYPE: 0x11, CLASS: 0x12,
    VAR: 0x13, ARRAY: 0x14, GENERICINST: 0x15, I: 0x18, U: 0x19, OBJECT: 0x1c, SZARRAY: 0x1d, MVAR: 0x1e,
  };

  let api = null;
  let domain = null;
  const pins = [];
  const classCache = {};
  let imagesCache = null;

  function bind() {
    if (api) return api;
    if (!Module.findGlobalExportByName("mono_get_root_domain")) throw new Error("no mono runtime in this process (yet?)");
    api = {};
    for (const name of Object.keys(SIGS)) {
      const p = Module.findGlobalExportByName(name);
      if (p) api[name] = new NativeFunction(p, SIGS[name][0], SIGS[name][1]);
    }
    domain = api.mono_get_root_domain();
    if (domain.isNull()) {
      api = null;
      throw new Error("mono is loaded but has no root domain yet, try again in a moment");
    }
    return api;
  }

  function cstr(p) {
    return p.isNull() ? null : p.readUtf8String();
  }

  function freeStr(p) {
    if (api.mono_free) api.mono_free(p);
    else if (api.g_free) api.g_free(p);
  }

  function attachThread() {
    bind();
    api.mono_thread_attach(domain);
  }

  function pin(p) {
    if (!p.isNull() && api.mono_gchandle_new) pins.push(api.mono_gchandle_new(p, 1));
    return p;
  }

  function unpinAll() {
    unpinTo(0);
  }

  function unpinTo(mark) {
    if (!api || !api.mono_gchandle_free) return;
    while (pins.length > mark) api.mono_gchandle_free(pins.pop());
  }

  class MObj {
    constructor(p) {
      this.ptr = pin(p);
      this.klass = api.mono_object_get_class(p);
    }
    get type() {
      return className(this.klass);
    }
    toJSON() {
      return { $type: this.type, $ptr: this.ptr.toString() };
    }
  }

  class MClass {
    constructor(k) {
      this.klass = k;
    }
    get type() {
      return className(this.klass);
    }
    toJSON() {
      return { $class: this.type };
    }
  }

  function className(k) {
    const ns = cstr(api.mono_class_get_namespace(k));
    let name = cstr(api.mono_class_get_name(k));
    if (api.mono_class_get_nesting_type) {
      let outer = api.mono_class_get_nesting_type(k);
      let outerNs = ns;
      while (!outer.isNull()) {
        name = cstr(api.mono_class_get_name(outer)) + "/" + name;
        outerNs = cstr(api.mono_class_get_namespace(outer));
        outer = api.mono_class_get_nesting_type(outer);
      }
      return outerNs ? outerNs + "." + name : name;
    }
    return ns ? ns + "." + name : name;
  }

  function images() {
    bind();
    if (imagesCache) return imagesCache;
    const list = [];
    const cb = new NativeCallback((asm) => {
      const img = api.mono_assembly_get_image(asm);
      list.push({ image: img, name: cstr(api.mono_image_get_name(img)) });
    }, "void", ["pointer", "pointer"]);
    api.mono_assembly_foreach(cb, NULL);
    imagesCache = list;
    return list;
  }

  function eachClass(img, fn) {
    const rows = api.mono_image_get_table_rows(img, 2);
    for (let i = 1; i < rows; i++) {
      const k = api.mono_class_get(img, 0x02000000 | (i + 1));
      if (!k.isNull()) fn(k);
    }
  }

  function cls(name, imageName) {
    bind();
    if (name instanceof MClass) return name;
    const key = (imageName || "") + "|" + name;
    if (classCache[key]) return classCache[key];
    let found = null;
    const dot = name.lastIndexOf(".");
    const nested = name.indexOf("/") >= 0;
    if (!nested) {
      const ns = Memory.allocUtf8String(dot >= 0 ? name.slice(0, dot) : "");
      const nm = Memory.allocUtf8String(dot >= 0 ? name.slice(dot + 1) : name);
      for (const im of images()) {
        if (imageName && im.name !== imageName) continue;
        const k = api.mono_class_from_name(im.image, ns, nm);
        if (!k.isNull()) {
          found = k;
          break;
        }
      }
    }
    if (!found) {
      for (const im of images()) {
        if (imageName && im.name !== imageName) continue;
        eachClass(im.image, (k) => {
          if (found) return;
          const full = className(k);
          if (full === name || (dot < 0 && !nested && full.split(/[./]/).pop() === name)) found = k;
        });
        if (found) break;
      }
    }
    if (!found) throw new Error("class not found: " + name);
    if (api.mono_class_init) api.mono_class_init(found);
    classCache[key] = new MClass(found);
    return classCache[key];
  }

  function parents(k) {
    const out = [];
    while (!k.isNull()) {
      out.push(k);
      k = api.mono_class_get_parent(k);
    }
    return out;
  }

  function iterate(fn, k) {
    const out = [];
    const it = Memory.alloc(Process.pointerSize);
    it.writePointer(NULL);
    for (;;) {
      const p = fn(k, it);
      if (p.isNull()) break;
      out.push(p);
    }
    return out;
  }

  function findField(k, name) {
    const nm = Memory.allocUtf8String(name);
    for (const c of parents(k)) {
      for (const f of iterate(api.mono_class_get_fields, c)) {
        if (cstr(api.mono_field_get_name(f)) === name) return f;
      }
    }
    const f = api.mono_class_get_field_from_name(k, nm);
    return f.isNull() ? null : f;
  }

  function findProperty(k, name) {
    for (const c of parents(k)) {
      for (const p of iterate(api.mono_class_get_properties, c)) {
        if (cstr(api.mono_property_get_name(p)) === name) return p;
      }
    }
    return null;
  }

  function methodInfo(m) {
    const sig = api.mono_method_signature(m);
    const iflags = Memory.alloc(4);
    const flags = api.mono_method_get_flags(m, iflags);
    const params = sig.isNull() ? [] : iterate(api.mono_signature_get_params, sig).map((t) => t);
    return {
      method: m,
      name: cstr(api.mono_method_get_name(m)),
      isStatic: (flags & 0x10) !== 0,
      params,
      ret: sig.isNull() ? NULL : api.mono_signature_get_return_type(sig),
    };
  }

  function findMethod(k, name, argc) {
    for (const c of parents(k)) {
      for (const m of iterate(api.mono_class_get_methods, c)) {
        if (cstr(api.mono_method_get_name(m)) !== name) continue;
        const info = methodInfo(m);
        if (argc === undefined || argc === null || info.params.length === argc) return info;
      }
    }
    return null;
  }

  function typeName(t) {
    const p = api.mono_type_get_name(t);
    const s = cstr(p);
    freeStr(p);
    return s;
  }

  function isValueType(t) {
    const kind = api.mono_type_get_type(t);
    if (kind === T.VALUETYPE) return true;
    if (kind === T.GENERICINST) return api.mono_class_is_valuetype(api.mono_class_from_mono_type(t)) !== 0;
    return kind >= T.BOOLEAN && kind <= T.R8 || kind === T.I || kind === T.U || kind === T.PTR;
  }

  function structValue(boxed) {
    if (!(boxed instanceof MObj) || !isValueTypeClass(boxed.klass)) return boxed;
    const out = dump(boxed, 0);
    Object.defineProperty(out, "$box", { value: boxed, enumerable: false });
    return out;
  }

  function unbox(v) {
    return v && v.$box instanceof MObj ? v.$box : v;
  }

  function isNullable(t) {
    if (api.mono_type_get_type(t) !== T.GENERICINST) return false;
    return className(api.mono_class_from_mono_type(t)).indexOf("System.Nullable") === 0;
  }

  function str(p) {
    if (p.isNull()) return null;
    const u = api.mono_string_to_utf8(p);
    const s = cstr(u);
    freeStr(u);
    return s;
  }

  function wrapRef(p) {
    if (p.isNull()) return null;
    const k = api.mono_object_get_class(p);
    if (className(k) === "System.String") return str(p);
    return new MObj(p);
  }

  function readTyped(t, at) {
    let kind = api.mono_type_get_type(t);
    if (kind === T.VALUETYPE || kind === T.GENERICINST) {
      const k = api.mono_class_from_mono_type(t);
      if (api.mono_class_is_enum && api.mono_class_is_enum(k)) {
        kind = api.mono_type_get_type(api.mono_class_enum_basetype(k));
      } else if (kind === T.VALUETYPE || api.mono_class_is_valuetype(k)) {
        const boxed = api.mono_value_box(domain, k, at);
        return boxed.isNull() ? null : structValue(wrapRef(boxed));
      } else {
        return wrapRef(at.readPointer());
      }
    }
    switch (kind) {
      case T.BOOLEAN: return at.readU8() !== 0;
      case T.CHAR: return String.fromCharCode(at.readU16());
      case T.I1: return at.readS8();
      case T.U1: return at.readU8();
      case T.I2: return at.readS16();
      case T.U2: return at.readU16();
      case T.I4: return at.readS32();
      case T.U4: return at.readU32();
      case T.I8: return at.readS64().toNumber();
      case T.U8: return at.readU64().toNumber();
      case T.R4: return at.readFloat();
      case T.R8: return at.readDouble();
      case T.I: case T.U: case T.PTR: return at.readPointer();
      case T.STRING: return str(at.readPointer());
      default: return wrapRef(at.readPointer());
    }
  }

  function valueSize(t) {
    const kind = api.mono_type_get_type(t);
    if (kind === T.VALUETYPE || kind === T.GENERICINST) {
      const k = api.mono_class_from_mono_type(t);
      if (api.mono_class_is_valuetype(k)) return api.mono_class_value_size(k, NULL);
    }
    return 8;
  }

  function writeTyped(t, at, v) {
    let kind = api.mono_type_get_type(t);
    if (kind === T.VALUETYPE || kind === T.GENERICINST) {
      const k = api.mono_class_from_mono_type(t);
      if (api.mono_class_is_enum && api.mono_class_is_enum(k)) {
        kind = api.mono_type_get_type(api.mono_class_enum_basetype(k));
      } else if (api.mono_class_is_valuetype(k)) {
        const size = api.mono_class_value_size(k, NULL);
        if (v === null || v === undefined) {
          at.writeByteArray(new ArrayBuffer(size));
        } else if (v.$box instanceof MObj && Object.keys(v).length === 0) {
          at.writeByteArray(api.mono_object_unbox(v.$box.ptr).readByteArray(size));
        } else if (v instanceof MObj) {
          at.writeByteArray(api.mono_object_unbox(v.ptr).readByteArray(size));
        } else if (className(k).indexOf("System.Nullable") === 0) {
          writeNullable(k, at, v);
        } else if (v && typeof v === "object") {
          writeStructFields(k, at, v);
        } else {
          throw new Error("need an object or MObj for struct " + className(k));
        }
        return;
      } else {
        at.writePointer(toRef(v));
        return;
      }
    }
    switch (kind) {
      case T.BOOLEAN: at.writeU8(v ? 1 : 0); return;
      case T.CHAR: at.writeU16(typeof v === "string" ? v.charCodeAt(0) : v); return;
      case T.I1: at.writeS8(v); return;
      case T.U1: at.writeU8(v); return;
      case T.I2: at.writeS16(v); return;
      case T.U2: at.writeU16(v); return;
      case T.I4: at.writeS32(v); return;
      case T.U4: at.writeU32(v); return;
      case T.I8: at.writeS64(v); return;
      case T.U8: at.writeU64(v); return;
      case T.R4: at.writeFloat(v); return;
      case T.R8: at.writeDouble(v); return;
      case T.I: case T.U: case T.PTR: at.writePointer(ptr(v)); return;
      default: at.writePointer(toRef(v));
    }
  }

  function writeStructFields(k, at, v) {
    const header = 2 * Process.pointerSize;
    for (const key of Object.keys(v)) {
      const f = findField(k, key);
      if (!f) throw new Error("no field " + key + " on " + className(k));
      if (api.mono_field_get_flags(f) & 0x10) continue;
      writeTyped(api.mono_field_get_type(f), at.add(api.mono_field_get_offset(f) - header), v[key]);
    }
  }

  function writeNullable(k, at, v) {
    let hasField = null;
    let valueField = null;
    for (const f of iterate(api.mono_class_get_fields, k)) {
      if (api.mono_field_get_flags(f) & 0x10) continue;
      if (api.mono_type_get_type(api.mono_field_get_type(f)) === T.BOOLEAN && !hasField) hasField = f;
      else valueField = f;
    }
    const header = 2 * Process.pointerSize;
    writeTyped(api.mono_field_get_type(valueField), at.add(api.mono_field_get_offset(valueField) - header), v);
    writeTyped(api.mono_field_get_type(hasField), at.add(api.mono_field_get_offset(hasField) - header), true);
  }

  function toRef(v) {
    v = unbox(v);
    if (v === null || v === undefined) return NULL;
    if (v instanceof MObj) return v.ptr;
    if (typeof v === "string") return pin(api.mono_string_new(domain, Memory.allocUtf8String(v)));
    if (v instanceof NativePointer) return v;
    throw new Error("cannot pass " + JSON.stringify(v) + " as an object reference");
  }

  function targetClass(target) {
    if (typeof target === "string") return cls(target).klass;
    if (target instanceof MClass) return target.klass;
    if (target instanceof MObj) return target.klass;
    throw new Error("target must be a class name, M.cls(...) or an object, got " + JSON.stringify(target));
  }

  function invoke(info, self, args) {
    const n = info.params.length;
    const argv = Memory.alloc(Math.max(n, 1) * Process.pointerSize);
    for (let i = 0; i < n; i++) {
      const t = info.params[i];
      if (isNullable(t)) {
        argv.add(i * Process.pointerSize).writePointer(args[i] === null || args[i] === undefined ? NULL : toRef(args[i]));
      } else if (isValueType(t)) {
        const slot = Memory.alloc(Math.max(valueSize(t), 16));
        writeTyped(t, slot, args[i]);
        argv.add(i * Process.pointerSize).writePointer(slot);
      } else {
        argv.add(i * Process.pointerSize).writePointer(toRef(args[i]));
      }
    }
    const exc = Memory.alloc(Process.pointerSize);
    exc.writePointer(NULL);
    let obj = NULL;
    if (!info.isStatic) {
      if (!(self instanceof MObj)) throw new Error(info.name + " is an instance method, call it on an object");
      obj = isValueTypeClass(self.klass) ? api.mono_object_unbox(self.ptr) : self.ptr;
    }
    const r = api.mono_runtime_invoke(info.method, obj, argv, exc);
    const e = exc.readPointer();
    if (!e.isNull()) {
      const ex = new MObj(e);
      let msg = ex.type;
      try { msg += ": " + get(ex, "Message"); } catch (x) {}
      throw new Error(msg);
    }
    if (info.ret.isNull() || api.mono_type_get_type(info.ret) === T.VOID) return null;
    if (r.isNull()) return null;
    if (isValueType(info.ret)) return readTyped(info.ret, api.mono_object_unbox(r));
    return wrapRef(r);
  }

  function isValueTypeClass(k) {
    return api.mono_class_is_valuetype(k) !== 0;
  }

  function get(target, name) {
    target = unbox(target);
    bind();
    const k = targetClass(target);
    const isObj = target instanceof MObj;
    const f = findField(k, name);
    if (f) {
      const t = api.mono_field_get_type(f);
      const isStatic = (api.mono_field_get_flags(f) & 0x10) !== 0;
      const buf = Memory.alloc(Math.max(valueSize(t), 16));
      if (isStatic) {
        api.mono_field_static_get_value(staticVtableFor(f, k), f, buf);
      } else {
        if (!isObj) throw new Error(name + " is an instance field, read it from an object");
        api.mono_field_get_value(target.ptr, f, buf);
      }
      return readTyped(t, buf);
    }
    const p = findProperty(k, name);
    if (p) {
      const g = api.mono_property_get_get_method(p);
      if (g.isNull()) throw new Error("property " + name + " has no getter");
      return invoke(methodInfo(g), target, []);
    }
    throw new Error("no field or property " + name + " on " + className(k));
  }

  function staticVtableFor(f, k) {
    const owner = api.mono_field_get_parent ? api.mono_field_get_parent(f) : k;
    return api.mono_class_vtable(domain, owner.isNull() ? k : owner);
  }

  function set(target, name, value) {
    target = unbox(target);
    bind();
    const k = targetClass(target);
    const isObj = target instanceof MObj;
    const f = findField(k, name);
    if (f) {
      const t = api.mono_field_get_type(f);
      const isStatic = (api.mono_field_get_flags(f) & 0x10) !== 0;
      const buf = Memory.alloc(Math.max(valueSize(t), 16));
      writeTyped(t, buf, value);
      const src = isValueType(t) ? buf : buf.readPointer();
      if (isStatic) api.mono_field_static_set_value(staticVtableFor(f, k), f, src);
      else {
        if (!isObj) throw new Error(name + " is an instance field, set it on an object");
        if (isValueTypeClass(k)) writeTyped(t, target.ptr.add(api.mono_field_get_offset(f)), value);
        else api.mono_field_set_value(target.ptr, f, src);
      }
      return get(target, name);
    }
    const p = findProperty(k, name);
    if (p) {
      const s = api.mono_property_get_set_method(p);
      if (s.isNull()) throw new Error("property " + name + " has no setter");
      invoke(methodInfo(s), target, [value]);
      return get(target, name);
    }
    throw new Error("no field or property " + name + " on " + className(k));
  }

  function call(target, name, ...args) {
    target = unbox(target);
    bind();
    const k = targetClass(target);
    const info = findMethod(k, name, args.length);
    if (!info) throw new Error("no method " + name + " with " + args.length + " args on " + className(k));
    return invoke(info, target instanceof MObj ? target : null, args);
  }

  function create(target, ...args) {
    bind();
    const k = targetClass(target);
    const obj = new MObj(api.mono_object_new(domain, k));
    let ctor = null;
    for (const m of iterate(api.mono_class_get_methods, k)) {
      if (cstr(api.mono_method_get_name(m)) !== ".ctor") continue;
      const info = methodInfo(m);
      if (!info.isStatic && info.params.length === args.length) {
        ctor = info;
        break;
      }
    }
    if (!ctor && args.length) throw new Error("no constructor with " + args.length + " args on " + className(k));
    if (ctor) invoke(ctor, obj, args);
    return obj;
  }

  function isArray(obj) {
    return obj instanceof MObj && api.mono_type_get_type(api.mono_class_get_type(obj.klass)) === T.SZARRAY;
  }

  function list(obj, max) {
    bind();
    if (obj === null || obj === undefined) return [];
    if (Array.isArray(obj)) return obj;
    max = max || 100000;
    if (isArray(obj)) {
      const elemClass = api.mono_class_get_element_class(obj.klass);
      const elemType = api.mono_class_get_type(elemClass);
      const size = api.mono_array_element_size(obj.klass);
      const len = Math.min(api.mono_array_length(obj.ptr), max);
      const out = [];
      for (let i = 0; i < len; i++) out.push(readTyped(elemType, api.mono_array_addr_with_size(obj.ptr, size, i)));
      return out;
    }
    if (findField(obj.klass, "_items") && findField(obj.klass, "_size")) {
      const items = get(obj, "_items");
      const n = get(obj, "_size");
      return list(items, Math.min(n, max));
    }
    if (findMethod(obj.klass, "ToArray", 0)) return list(call(obj, "ToArray"), max);
    throw new Error("don't know how to list " + obj.type);
  }

  function is(obj, name) {
    obj = unbox(obj);
    if (!(obj instanceof MObj)) return false;
    for (const k of parents(obj.klass)) {
      const full = className(k);
      if (full === name || full.split(/[./]/).pop() === name) return true;
    }
    return false;
  }

  function find(items, name) {
    return list(items).filter((o) => is(o, name));
  }

  function first(items, name) {
    const r = find(items, name);
    return r.length ? r[0] : null;
  }

  function fieldsOf(k) {
    const out = [];
    for (const c of parents(k)) {
      if (className(c) === "System.Object") break;
      for (const f of iterate(api.mono_class_get_fields, c)) out.push(f);
    }
    return out;
  }

  function dump(obj, depth) {
    obj = unbox(obj);
    bind();
    depth = depth === undefined ? 1 : depth;
    if (!(obj instanceof MObj)) return obj;
    const out = isValueTypeClass(obj.klass) ? {} : { $type: obj.type };
    for (const f of fieldsOf(obj.klass)) {
      if (api.mono_field_get_flags(f) & 0x10) continue;
      const name = cstr(api.mono_field_get_name(f));
      const m = /^<(.+)>k__BackingField$/.exec(name);
      const label = m ? m[1] : name;
      try {
        const v = get(obj, name);
        if (!(v instanceof MObj)) out[label] = v;
        else if (isValueTypeClass(v.klass) && depth > -3) out[label] = dump(v, depth - 1);
        else out[label] = depth > 0 ? dump(v, depth - 1) : v.toJSON();
      } catch (e) {
        out[label] = "<" + e.message + ">";
      }
    }
    return out;
  }

  function toString(obj) {
    obj = unbox(obj);
    if (!(obj instanceof MObj)) return String(obj);
    return call(obj, "ToString");
  }

  function methodAddress(clsName, method) {
    bind();
    attachThread();
    const info = findMethod(cls(clsName).klass, method);
    if (!info) throw new Error("no method " + method + " on " + clsName);
    return api.mono_compile_method(info.method);
  }

  const hooked = {};

  function hook(clsName, method, onEnter, onLeave) {
    bind();
    const k = cls(clsName).klass;
    const info = findMethod(k, method);
    if (!info) throw new Error("no method " + method + " on " + clsName);
    const addr = api.mono_compile_method(info.method);
    const key = addr.toString();
    if (hooked[key]) hooked[key].detach();
    const isStatic = info.isStatic;
    hooked[key] = Interceptor.attach(addr, {
      onEnter(args) {
        this.mark = pins.length;
        if (!onEnter) return;
        try {
          const self = isStatic ? null : new MObj(args[0]);
          const raw = [];
          for (let i = isStatic ? 0 : 1; i < (isStatic ? 0 : 1) + info.params.length; i++) raw.push(args[i]);
          this.self = self;
          onEnter.call(this, self, raw);
        } catch (e) {
          emit("hook_error", { at: clsName + "." + method, error: String(e) });
        } finally {
          if (!onLeave) unpinTo(this.mark);
        }
      },
      onLeave(ret) {
        if (!onLeave) return;
        try { onLeave.call(this, this.self || null, ret); } catch (e) { emit("hook_error", { at: clsName + "." + method, error: String(e) }); }
        finally { unpinTo(this.mark); }
      },
    });
    return addr;
  }

  const SYSTEM = /^(mscorlib|System(\..*)?|Mono\..*|Microsoft\..*|netstandard|UnityEngine(\..*)?|Unity\..*|FNA|Steamworks\.NET|Newtonsoft\.Json|Assembly-CSharp-firstpass)$/;

  function catalog(opts) {
    bind();
    const all = opts.all === true;
    const only = opts.images || null;
    const out = [];
    for (const im of images()) {
      if (only && only.indexOf(im.name) < 0) continue;
      if (!only && !all && SYSTEM.test(im.name)) continue;
      const classes = [];
      eachClass(im.image, (k) => {
        const parent = api.mono_class_get_parent(k);
        const c = { name: className(k), parent: parent.isNull() ? null : className(parent), fields: [], props: [], methods: [] };
        for (const f of iterate(api.mono_class_get_fields, k)) {
          const isStatic = (api.mono_field_get_flags(f) & 0x10) !== 0;
          c.fields.push((isStatic ? "static " : "") + typeName(api.mono_field_get_type(f)) + " " + cstr(api.mono_field_get_name(f)));
        }
        for (const p of iterate(api.mono_class_get_properties, k)) {
          const g = api.mono_property_get_get_method(p);
          const s = api.mono_property_get_set_method(p);
          let t = "?";
          let st = false;
          if (!g.isNull()) {
            const info = methodInfo(g);
            st = info.isStatic;
            if (!info.ret.isNull()) t = typeName(info.ret);
          }
          c.props.push((st ? "static " : "") + t + " " + cstr(api.mono_property_get_name(p)) + (g.isNull() ? "" : " get") + (s.isNull() ? "" : " set"));
        }
        for (const m of iterate(api.mono_class_get_methods, k)) {
          const info = methodInfo(m);
          if (info.name.startsWith("get_") || info.name.startsWith("set_")) continue;
          const ret = info.ret.isNull() ? "?" : typeName(info.ret);
          c.methods.push((info.isStatic ? "static " : "") + ret + " " + info.name + "(" + info.params.map(typeName).join(", ") + ")");
        }
        classes.push(c);
      });
      out.push({ image: im.name, classes });
    }
    return { images: images().map((i) => i.name), catalog: out };
  }

  A2M.converters.push((v, depth) => {
    if (v instanceof MClass) return v.toJSON();
    if (v instanceof MObj) {
      if (api.mono_class_is_valuetype(v.klass)) return dump(v, 0);
      return v.toJSON();
    }
    return undefined;
  });
  A2M.afterJob.push(unpinAll);
  A2M.beforeDirect.push(() => {
    if (api || Module.findGlobalExportByName("mono_get_root_domain")) {
      try { attachThread(); } catch (e) {}
    }
  });

  return { hook, cls, get, set, call, new: create, list, find, first, is, dump, str: toString, methodAddress, catalog, images: () => images().map((i) => i.name), attachThread };
})();
