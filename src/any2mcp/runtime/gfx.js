const G = (() => {
  const GL_VIEWPORT = 0x0ba2;
  const GL_PACK_ALIGNMENT = 0x0d05;
  const GL_RGBA = 0x1908;
  const GL_UNSIGNED_BYTE = 0x1401;
  const GL_READ_FRAMEBUFFER_BINDING = 0x8caa;

  const SCANCODES = { return: 40, enter: 40, escape: 41, esc: 41, backspace: 42, tab: 43, space: 44, minus: 45, equals: 46, right: 79, left: 80, down: 81, up: 82, lctrl: 224, ctrl: 224, lshift: 225, shift: 225, lalt: 226, alt: 226, f1: 58, f2: 59, f3: 60, f4: 61, f5: 62 };
  for (let i = 0; i < 26; i++) SCANCODES[String.fromCharCode(97 + i)] = 4 + i;
  for (let i = 1; i <= 9; i++) SCANCODES[String(i)] = 29 + i;
  SCANCODES["0"] = 39;

  function glfn(name, ret, args) {
    return N.fn(name, ret, args);
  }

  function screenshot(opts) {
    opts = opts || {};
    const maxW = opts.maxWidth || 640;
    const vp = Memory.alloc(16);
    glfn("glGetIntegerv", "void", ["uint", "pointer"])(GL_VIEWPORT, vp);
    let w = vp.add(8).readS32();
    let h = vp.add(12).readS32();
    const x0 = vp.readS32();
    const y0 = vp.add(4).readS32();
    if (w <= 0 || h <= 0) throw new Error("no GL viewport, is the pump on the render thread? use pump(kind=\"auto\")");
    const buf = Memory.alloc(w * h * 4);
    glfn("glPixelStorei", "void", ["uint", "int"])(GL_PACK_ALIGNMENT, 1);
    glfn("glReadPixels", "void", ["int", "int", "int", "int", "uint", "uint", "pointer"])(x0, y0, w, h, GL_RGBA, GL_UNSIGNED_BYTE, buf);
    const src = new Uint8Array(buf.readByteArray(w * h * 4));
    const scale = Math.min(1, maxW / w);
    const ow = Math.max(1, Math.round(w * scale));
    const oh = Math.max(1, Math.round(h * scale));
    const out = new Uint8Array(ow * oh * 3);
    for (let y = 0; y < oh; y++) {
      const sy = h - 1 - Math.min(h - 1, Math.floor(y / scale));
      for (let x = 0; x < ow; x++) {
        const sx = Math.min(w - 1, Math.floor(x / scale));
        const si = (sy * w + sx) * 4;
        const di = (y * ow + x) * 3;
        out[di] = src[si];
        out[di + 1] = src[si + 1];
        out[di + 2] = src[si + 2];
      }
    }
    return { $image: { width: ow, height: oh, rgb: b64(out), source: { width: w, height: h } } };
  }

  const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

  function b64(bytes) {
    let s = "";
    const parts = [];
    let i = 0;
    for (; i + 2 < bytes.length; i += 3) {
      const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
      if (s.length > 65536) { parts.push(s); s = ""; }
    }
    if (i < bytes.length) {
      const a = bytes[i];
      const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
      const n = (a << 16) | (b << 8);
      s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : "=") + "=";
    }
    parts.push(s);
    return parts.join("");
  }

  function scancode(key) {
    if (typeof key === "number") return key;
    const sc = SCANCODES[String(key).toLowerCase()];
    if (sc === undefined) throw new Error("unknown key " + key + ", known: " + Object.keys(SCANCODES).join(" "));
    return sc;
  }

  function keyState() {
    return N.fn("SDL_GetKeyboardState", "pointer", ["pointer"])(NULL);
  }

  function pushKey(sc, down) {
    const ev = Memory.alloc(64);
    ev.writeU32(down ? 0x300 : 0x301);
    let win = 0;
    try {
      const focus = N.fn("SDL_GetKeyboardFocus", "pointer", [])();
      if (!focus.isNull()) win = N.fn("SDL_GetWindowID", "uint32", ["pointer"])(focus);
    } catch (e) {}
    ev.add(8).writeU32(win);
    ev.add(12).writeU8(down ? 1 : 0);
    ev.add(16).writeS32(sc);
    try { ev.add(20).writeS32(N.fn("SDL_GetKeyFromScancode", "int", ["int"])(sc)); } catch (e) {}
    N.fn("SDL_PushEvent", "int", ["pointer"])(ev);
  }

  function setKeys(keys, down) {
    const state = keyState();
    for (const k of keys) {
      const sc = scancode(k);
      state.add(sc).writeU8(down ? 1 : 0);
      pushKey(sc, down);
    }
  }

  function hold(keys, frames) {
    keys = Array.isArray(keys) ? keys : [keys];
    frames = Math.max(1, Math.min(600, frames || 6));
    setKeys(keys, true);
    let left = frames;
    const state = keyState();
    const codes = keys.map(scancode);
    return new Promise((resolve) => {
      onFrame(() => {
        left--;
        if (left > 0) {
          for (const sc of codes) state.add(sc).writeU8(1);
          return true;
        }
        setKeys(keys, false);
        resolve({ held: keys, frames });
        return false;
      });
    });
  }

  function tap(keys) {
    return hold(keys, 2);
  }

  return { screenshot, hold, tap, keys: Object.keys(SCANCODES) };
})();
