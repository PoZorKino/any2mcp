const J = (() => {
  const I = {
    FindClass: [6, "pointer", ["pointer"]],
    GetSuperclass: [10, "pointer", ["pointer"]],
    ExceptionOccurred: [15, "pointer", []],
    ExceptionClear: [17, "void", []],
    PushLocalFrame: [19, "int", ["int"]],
    PopLocalFrame: [20, "pointer", ["pointer"]],
    NewGlobalRef: [21, "pointer", ["pointer"]],
    GetObjectClass: [31, "pointer", ["pointer"]],
    GetMethodID: [33, "pointer", ["pointer", "pointer", "pointer"]],
    CallObjectMethodA: [36, "pointer", ["pointer", "pointer", "pointer"]],
    CallBooleanMethodA: [39, "uint8", ["pointer", "pointer", "pointer"]],
    CallIntMethodA: [51, "int", ["pointer", "pointer", "pointer"]],
    CallDoubleMethodA: [60, "double", ["pointer", "pointer", "pointer"]],
    CallVoidMethodA: [63, "void", ["pointer", "pointer", "pointer"]],
    GetStaticMethodID: [113, "pointer", ["pointer", "pointer", "pointer"]],
    CallStaticObjectMethodA: [116, "pointer", ["pointer", "pointer", "pointer"]],
    NewStringUTF: [167, "pointer", ["pointer"]],
    GetStringUTFChars: [169, "pointer", ["pointer", "pointer"]],
    ReleaseStringUTFChars: [170, "void", ["pointer", "pointer"]],
    GetArrayLength: [171, "int", ["pointer"]],
    NewObjectArray: [172, "pointer", ["int", "pointer", "pointer"]],
    GetObjectArrayElement: [173, "pointer", ["pointer", "int"]],
    SetObjectArrayElement: [174, "void", ["pointer", "int", "pointer"]],
    ExceptionCheck: [228, "uint8", []],
  };

  let vm = null;
  let table = null;
  const fns = {};
  const frames = [];
  const classCache = {};
  const ids = {};

  function bind() {
    if (vm) return;
    const get = Module.findGlobalExportByName("JNI_GetCreatedJavaVMs");
    if (!get) throw new Error("no JVM in this process");
    const buf = Memory.alloc(Process.pointerSize);
    const n = Memory.alloc(4);
    new NativeFunction(get, "int", ["pointer", "int", "pointer"])(buf, 1, n);
    if (n.readS32() < 1) throw new Error("JVM library loaded but no VM created yet");
    vm = buf.readPointer();
  }

  function env() {
    bind();
    const inv = vm.readPointer();
    const out = Memory.alloc(Process.pointerSize);
    const getEnv = new NativeFunction(inv.add(6 * Process.pointerSize).readPointer(), "int", ["pointer", "pointer", "int"]);
    if (getEnv(vm, out, 0x00010008) !== 0) {
      const attach = new NativeFunction(inv.add(7 * Process.pointerSize).readPointer(), "int", ["pointer", "pointer", "pointer"]);
      if (attach(vm, out, NULL) !== 0) throw new Error("could not attach this thread to the JVM");
    }
    const e = out.readPointer();
    if (!table) table = e.readPointer();
    return e;
  }

  function jni(name, ...args) {
    const [idx, ret, types] = I[name];
    if (!fns[name]) fns[name] = new NativeFunction(table.add(idx * Process.pointerSize).readPointer(), ret, ["pointer", ...types]);
    return fns[name](cur(), ...args);
  }

  function cur() {
    if (!frames.length) throw new Error("JVM call outside a job");
    return frames[frames.length - 1];
  }

  function enter() {
    const e = env();
    frames.push(e);
    jni("PushLocalFrame", 1024);
  }

  function leave() {
    if (!frames.length) return;
    jni("PopLocalFrame", NULL);
    frames.pop();
  }

  class JObj {
    constructor(ref) {
      this.ref = ref;
    }
    get type() {
      return className(this.ref);
    }
    toJSON() {
      let s = null;
      try { s = javaString(callObj(this.ref, "java/lang/Object", "toString", "()Ljava/lang/String;")); } catch (e) {}
      return { $type: this.type, $str: s && s.length > 160 ? s.slice(0, 160) + "..." : s };
    }
  }

  class JClass {
    constructor(ref, name) {
      this.ref = ref;
      this.name = name;
    }
    toJSON() {
      return { $class: this.name };
    }
  }

  function check() {
    if (!jni("ExceptionCheck")) return;
    const ex = jni("ExceptionOccurred");
    jni("ExceptionClear");
    let msg = "java exception";
    try { msg = javaString(callObj(ex, "java/lang/Object", "toString", "()Ljava/lang/String;")); } catch (e) {}
    throw new Error(msg);
  }

  function rawClass(name) {
    const c = jni("FindClass", Memory.allocUtf8String(name));
    if (c.isNull()) {
      jni("ExceptionClear");
      throw new Error("FindClass failed for " + name);
    }
    return c;
  }

  function mid(cls, name, sig, isStatic) {
    const key = cls + "|" + name + "|" + sig + "|" + !!isStatic;
    if (ids[key]) return ids[key];
    const c = rawClass(cls);
    const m = jni(isStatic ? "GetStaticMethodID" : "GetMethodID", c, Memory.allocUtf8String(name), Memory.allocUtf8String(sig));
    if (m.isNull()) {
      jni("ExceptionClear");
      throw new Error("no method " + cls + "." + name + sig);
    }
    ids[key] = m;
    return m;
  }

  function jvalues(vals) {
    const buf = Memory.alloc(Math.max(1, vals.length) * 8);
    vals.forEach((v, i) => {
      const p = buf.add(i * 8);
      if (v.l !== undefined) p.writePointer(v.l || NULL);
      else if (v.i !== undefined) p.writeS32(v.i);
      else if (v.j !== undefined) p.writeS64(v.j);
      else if (v.f !== undefined) p.writeFloat(v.f);
      else if (v.d !== undefined) p.writeDouble(v.d);
      else if (v.z !== undefined) p.writeU8(v.z ? 1 : 0);
    });
    return buf;
  }

  function callObj(obj, cls, name, sig, vals) {
    const r = jni("CallObjectMethodA", obj, mid(cls, name, sig), jvalues(vals || []));
    check();
    return r;
  }

  function callStaticObj(cls, name, sig, vals) {
    const r = jni("CallStaticObjectMethodA", rawClass(cls), mid(cls, name, sig, true), jvalues(vals || []));
    check();
    return r;
  }

  function callInt(obj, cls, name, sig, vals) {
    const r = jni("CallIntMethodA", obj, mid(cls, name, sig), jvalues(vals || []));
    check();
    return r;
  }

  function callBool(obj, cls, name, sig, vals) {
    const r = jni("CallBooleanMethodA", obj, mid(cls, name, sig), jvalues(vals || []));
    check();
    return r !== 0;
  }

  function callVoid(obj, cls, name, sig, vals) {
    jni("CallVoidMethodA", obj, mid(cls, name, sig), jvalues(vals || []));
    check();
  }

  function str(s) {
    return jni("NewStringUTF", Memory.allocUtf8String(String(s)));
  }

  function javaString(ref) {
    if (ref.isNull()) return null;
    const p = jni("GetStringUTFChars", ref, NULL);
    const s = p.readUtf8String();
    jni("ReleaseStringUTFChars", ref, p);
    return s;
  }

  function classOf(ref) {
    return callObj(ref, "java/lang/Object", "getClass", "()Ljava/lang/Class;");
  }

  function nameOfClass(c) {
    return javaString(callObj(c, "java/lang/Class", "getName", "()Ljava/lang/String;"));
  }

  function className(ref) {
    return nameOfClass(classOf(ref));
  }

  function loaders() {
    const out = [callStaticObj("java/lang/ClassLoader", "getSystemClassLoader", "()Ljava/lang/ClassLoader;")];
    try {
      const traces = callStaticObj("java/lang/Thread", "getAllStackTraces", "()Ljava/util/Map;");
      const keys = callObj(traces, "java/util/Map", "keySet", "()Ljava/util/Set;");
      const arr = callObj(keys, "java/util/Collection", "toArray", "()[Ljava/lang/Object;");
      const n = jni("GetArrayLength", arr);
      for (let i = 0; i < n; i++) {
        const t = jni("GetObjectArrayElement", arr, i);
        const l = callObj(t, "java/lang/Thread", "getContextClassLoader", "()Ljava/lang/ClassLoader;");
        if (!l.isNull()) out.push(l);
      }
    } catch (e) {}
    return out;
  }

  function cls(name) {
    if (name instanceof JClass) return name;
    if (classCache[name]) return classCache[name];
    let c = null;
    try {
      c = rawClass(name.replace(/\./g, "/"));
    } catch (e) {
      for (const l of loaders()) {
        try {
          c = callStaticObj("java/lang/Class", "forName", "(Ljava/lang/String;ZLjava/lang/ClassLoader;)Ljava/lang/Class;", [{ l: str(name) }, { z: true }, { l }]);
          if (!c.isNull()) break;
        } catch (x) {
          c = null;
        }
      }
    }
    if (!c || c.isNull()) throw new Error("class not found: " + name);
    classCache[name] = new JClass(jni("NewGlobalRef", c), name);
    return classCache[name];
  }

  function targetClass(target) {
    if (typeof target === "string") return cls(target).ref;
    if (target instanceof JClass) return target.ref;
    if (target instanceof JObj) return classOf(target.ref);
    throw new Error("target must be a class name, J.cls(...) or an object");
  }

  function supers(c) {
    const out = [];
    while (c && !c.isNull()) {
      out.push(c);
      c = jni("GetSuperclass", c);
    }
    return out;
  }

  function accessible(member) {
    try { callVoid(member, "java/lang/reflect/AccessibleObject", "setAccessible", "(Z)V", [{ z: true }]); } catch (e) {}
    return member;
  }

  function findField(c, name) {
    for (const k of supers(c)) {
      try {
        const f = callObj(k, "java/lang/Class", "getDeclaredField", "(Ljava/lang/String;)Ljava/lang/reflect/Field;", [{ l: str(name) }]);
        if (!f.isNull()) return accessible(f);
      } catch (e) {}
    }
    return null;
  }

  function isStatic(member, kind) {
    const mods = callInt(member, kind, "getModifiers", "()I");
    return (mods & 0x8) !== 0;
  }

  function arrayItems(arr) {
    const n = jni("GetArrayLength", arr);
    const out = [];
    for (let i = 0; i < n; i++) out.push(jni("GetObjectArrayElement", arr, i));
    return out;
  }

  function findMethod(c, name, argc) {
    for (const k of supers(c)) {
      const ms = arrayItems(callObj(k, "java/lang/Class", "getDeclaredMethods", "()[Ljava/lang/reflect/Method;"));
      for (const m of ms) {
        if (javaString(callObj(m, "java/lang/reflect/Method", "getName", "()Ljava/lang/String;")) !== name) continue;
        if (callInt(m, "java/lang/reflect/Method", "getParameterCount", "()I") !== argc) continue;
        return accessible(m);
      }
    }
    return null;
  }

  const BOXES = {
    "java.lang.Integer": "intValue", "java.lang.Long": "longValue", "java.lang.Short": "shortValue", "java.lang.Byte": "byteValue",
    "java.lang.Float": "floatValue", "java.lang.Double": "doubleValue",
  };

  function unbox(ref) {
    if (ref.isNull()) return null;
    const t = className(ref);
    if (t === "java.lang.String") return javaString(ref);
    if (BOXES[t]) {
      const r = jni("CallDoubleMethodA", ref, mid("java/lang/Number", "doubleValue", "()D"), jvalues([]));
      check();
      return r;
    }
    if (t === "java.lang.Boolean") return callBool(ref, "java/lang/Boolean", "booleanValue", "()Z");
    if (t === "java.lang.Character") return javaString(callObj(ref, "java/lang/Object", "toString", "()Ljava/lang/String;"));
    return new JObj(ref);
  }

  function box(value, typeName) {
    if (value instanceof JObj) return value.ref;
    if (value instanceof JClass) return value.ref;
    if (value === null || value === undefined) return NULL;
    const t = typeName || (typeof value === "number" ? (Number.isInteger(value) ? "int" : "double") : typeof value === "boolean" ? "boolean" : "java.lang.String");
    switch (t) {
      case "int": case "java.lang.Integer": return callStaticObj("java/lang/Integer", "valueOf", "(I)Ljava/lang/Integer;", [{ i: value | 0 }]);
      case "long": case "java.lang.Long": return callStaticObj("java/lang/Long", "valueOf", "(J)Ljava/lang/Long;", [{ j: value }]);
      case "short": case "java.lang.Short": return callStaticObj("java/lang/Short", "valueOf", "(S)Ljava/lang/Short;", [{ i: value }]);
      case "byte": case "java.lang.Byte": return callStaticObj("java/lang/Byte", "valueOf", "(B)Ljava/lang/Byte;", [{ i: value }]);
      case "float": case "java.lang.Float": return callStaticObj("java/lang/Float", "valueOf", "(F)Ljava/lang/Float;", [{ f: value }]);
      case "double": case "java.lang.Double": return callStaticObj("java/lang/Double", "valueOf", "(D)Ljava/lang/Double;", [{ d: value }]);
      case "boolean": case "java.lang.Boolean": return callStaticObj("java/lang/Boolean", "valueOf", "(Z)Ljava/lang/Boolean;", [{ z: !!value }]);
      default: return str(value);
    }
  }

  function get(target, name) {
    const c = targetClass(target);
    const f = findField(c, name);
    if (!f) throw new Error("no field " + name + " on " + nameOfClass(c));
    const obj = isStatic(f, "java/lang/reflect/Field") ? NULL : target instanceof JObj ? target.ref : NULL;
    return unbox(callObj(f, "java/lang/reflect/Field", "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [{ l: obj }]));
  }

  function set(target, name, value) {
    const c = targetClass(target);
    const f = findField(c, name);
    if (!f) throw new Error("no field " + name + " on " + nameOfClass(c));
    const type = nameOfClass(callObj(f, "java/lang/reflect/Field", "getType", "()Ljava/lang/Class;"));
    const obj = isStatic(f, "java/lang/reflect/Field") ? NULL : target instanceof JObj ? target.ref : NULL;
    callVoid(f, "java/lang/reflect/Field", "set", "(Ljava/lang/Object;Ljava/lang/Object;)V", [{ l: obj }, { l: box(value, type) }]);
    return get(target, name);
  }

  function objectArray(refs) {
    const arr = jni("NewObjectArray", refs.length, rawClass("java/lang/Object"), NULL);
    refs.forEach((r, i) => jni("SetObjectArrayElement", arr, i, r));
    return arr;
  }

  function boxArgs(member, kind, args) {
    const types = arrayItems(callObj(member, kind, "getParameterTypes", "()[Ljava/lang/Class;")).map(nameOfClass);
    return objectArray(args.map((a, i) => box(a, types[i])));
  }

  function call(target, name, ...args) {
    const c = targetClass(target);
    const m = findMethod(c, name, args.length);
    if (!m) throw new Error("no method " + name + " with " + args.length + " args on " + nameOfClass(c));
    const obj = isStatic(m, "java/lang/reflect/Method") ? NULL : target instanceof JObj ? target.ref : NULL;
    const r = callObj(m, "java/lang/reflect/Method", "invoke", "(Ljava/lang/Object;[Ljava/lang/Object;)Ljava/lang/Object;", [{ l: obj }, { l: boxArgs(m, "java/lang/reflect/Method", args) }]);
    return unbox(r);
  }

  function create(target, ...args) {
    const c = targetClass(target);
    const ctors = arrayItems(callObj(c, "java/lang/Class", "getDeclaredConstructors", "()[Ljava/lang/reflect/Constructor;"));
    for (const k of ctors) {
      if (callInt(k, "java/lang/reflect/Constructor", "getParameterCount", "()I") !== args.length) continue;
      accessible(k);
      return unbox(callObj(k, "java/lang/reflect/Constructor", "newInstance", "([Ljava/lang/Object;)Ljava/lang/Object;", [{ l: boxArgs(k, "java/lang/reflect/Constructor", args) }]));
    }
    throw new Error("no constructor with " + args.length + " args on " + nameOfClass(c));
  }

  function list(x) {
    if (x === null || x === undefined) return [];
    if (Array.isArray(x)) return x;
    if (!(x instanceof JObj)) throw new Error("not a java object");
    const t = x.type;
    if (t.startsWith("[L") || t.startsWith("[[")) return arrayItems(x.ref).map(unbox);
    if (t.startsWith("[")) return JSON.parse(javaString(callStaticObj("java/util/Arrays", "toString", "(" + t.replace(/\./g, "/") + ")Ljava/lang/String;", [{ l: x.ref }])).replace(/'/g, '"'));
    let coll = x.ref;
    if (isInstance(coll, "java/util/Map")) coll = callObj(coll, "java/util/Map", "values", "()Ljava/util/Collection;");
    if (!isInstance(coll, "java/util/Collection")) throw new Error("don't know how to list " + t);
    return arrayItems(callObj(coll, "java/util/Collection", "toArray", "()[Ljava/lang/Object;")).map(unbox);
  }

  function isInstance(ref, clsName) {
    return callBool(rawClass(clsName), "java/lang/Class", "isInstance", "(Ljava/lang/Object;)Z", [{ l: ref }]);
  }

  function is(obj, name) {
    if (!(obj instanceof JObj)) return false;
    for (const k of supers(classOf(obj.ref))) {
      const n = nameOfClass(k);
      if (n === name || n.split(/[.$]/).pop() === name) return true;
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

  function listish(obj) {
    const t = obj.type;
    return t.startsWith("[") || isInstance(obj.ref, "java/util/Collection") || isInstance(obj.ref, "java/util/Map");
  }

  function dump(obj, depth) {
    depth = depth === undefined ? 1 : depth;
    if (!(obj instanceof JObj)) return obj;
    if (listish(obj)) {
      const items = list(obj).slice(0, 100);
      return items.map((v) => (v instanceof JObj ? (depth > 0 ? dump(v, depth - 1) : v.toJSON()) : v));
    }
    const out = { $type: obj.type };
    for (const k of supers(classOf(obj.ref))) {
      if (nameOfClass(k) === "java.lang.Object") break;
      for (const f of arrayItems(callObj(k, "java/lang/Class", "getDeclaredFields", "()[Ljava/lang/reflect/Field;"))) {
        if (isStatic(f, "java/lang/reflect/Field")) continue;
        const name = javaString(callObj(f, "java/lang/reflect/Field", "getName", "()Ljava/lang/String;"));
        if (name in out) continue;
        try {
          accessible(f);
          const v = unbox(callObj(f, "java/lang/reflect/Field", "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [{ l: obj.ref }]));
          out[name] = v instanceof JObj && depth > 0 ? dump(v, depth - 1) : v;
        } catch (e) {
          out[name] = "<" + e.message + ">";
        }
      }
    }
    return out;
  }

  function toStr(obj) {
    if (!(obj instanceof JObj)) return String(obj);
    return javaString(callObj(obj.ref, "java/lang/Object", "toString", "()Ljava/lang/String;"));
  }

  function active() {
    return !!Module.findGlobalExportByName("JNI_GetCreatedJavaVMs");
  }

  A2M.converters.push((v) => {
    if (v instanceof JObj || v instanceof JClass) return v.toJSON();
    return undefined;
  });
  A2M.beforeJob.push(() => {
    if (active()) {
      try { enter(); } catch (e) {}
    }
  });
  A2M.afterJob.push(() => {
    if (frames.length) leave();
  });

  return { cls, get, set, call, new: create, list, find, first, is, dump, str: toStr };
})();
