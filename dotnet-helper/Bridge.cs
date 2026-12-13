using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Any2Mcp
{
    public static class Bridge
    {
        const BindingFlags Inst = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance;
        const BindingFlags Stat = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static;
        static readonly Dictionary<int, object> Handles = new Dictionary<int, object>();
        static int next = 1;
        static readonly Dictionary<string, Type> TypeCache = new Dictionary<string, Type>();

        [UnmanagedCallersOnly]
        public static IntPtr Run(IntPtr input)
        {
            string res;
            try
            {
                var req = JsonNode.Parse(Marshal.PtrToStringUTF8(input)).AsObject();
                res = new JsonObject { ["ok"] = true, ["value"] = Dispatch(req) }.ToJsonString();
            }
            catch (Exception e)
            {
                while (e is TargetInvocationException && e.InnerException != null) e = e.InnerException;
                res = new JsonObject { ["ok"] = false, ["error"] = e.GetType().Name + ": " + e.Message }.ToJsonString();
            }
            return Marshal.StringToCoTaskMemUTF8(res);
        }

        [UnmanagedCallersOnly]
        public static void Free(IntPtr p) => Marshal.FreeCoTaskMem(p);

        static JsonNode Dispatch(JsonObject r)
        {
            string op = (string)r["op"];
            switch (op)
            {
                case "cls": return TypeRef(FindType((string)r["name"]));
                case "get": { var (t, o) = Target(r["target"]); return Out(GetMember(t, o, (string)r["name"])); }
                case "set": { var (t, o) = Target(r["target"]); SetMember(t, o, (string)r["name"], r["value"]); return Out(GetMember(t, o, (string)r["name"])); }
                case "call": { var (t, o) = Target(r["target"]); return Out(Call(t, o, (string)r["name"], ArgsOf(r))); }
                case "new": { var (t, _) = Target(r["target"]); return Out(New(t, ArgsOf(r))); }
                case "list": return new JsonArray(Items(Target(r["target"]).Item2).Take(1000).Select(Out).ToArray());
                case "dump": return Dump(Target(r["target"]).Item2, (int?)r["depth"] ?? 1);
                case "str": return Target(r["target"]).Item2?.ToString();
                case "is": { var o = Target(r["target"]).Item2; var n = (string)r["name"]; for (var t = o?.GetType(); t != null; t = t.BaseType) if (t.FullName == n || t.Name == n) return true; return false; }
                case "release": Handles.Clear(); next = 1; return null;
                case "assemblies": return new JsonArray(AppDomain.CurrentDomain.GetAssemblies().Select(a => (JsonNode)a.GetName().Name).ToArray());
                case "types": return Types((string)r["query"] ?? "", (int?)r["limit"] ?? 100);
                case "members": return Members(FindType((string)r["name"]));
                case "runtime": return Environment.Version.ToString();
            }
            throw new ArgumentException("unknown op " + op);
        }

        static JsonArray ArgsOf(JsonObject r) => r["args"] as JsonArray ?? new JsonArray();

        static readonly string[] SystemPrefixes = { "System", "Microsoft", "netstandard", "mscorlib", "Any2Mcp", "WindowsBase" };

        static bool IsSystem(Assembly a)
        {
            var n = a.GetName().Name ?? "";
            return SystemPrefixes.Any(p => n == p || n.StartsWith(p + "."));
        }

        static Type FindType(string name)
        {
            if (TypeCache.TryGetValue(name, out var c)) return c;
            Type found = Type.GetType(name);
            if (found == null)
            {
                foreach (var a in AppDomain.CurrentDomain.GetAssemblies())
                {
                    found = a.GetType(name);
                    if (found != null) break;
                }
            }
            if (found == null)
            {
                foreach (var a in AppDomain.CurrentDomain.GetAssemblies().Where(a => !IsSystem(a)))
                {
                    Type[] ts;
                    try { ts = a.GetTypes(); } catch (ReflectionTypeLoadException e) { ts = e.Types.Where(t => t != null).ToArray(); }
                    found = ts.FirstOrDefault(t => t.Name == name || t.FullName?.Replace('+', '.') == name);
                    if (found != null) break;
                }
            }
            if (found == null) throw new TypeLoadException("type not found: " + name);
            TypeCache[name] = found;
            return found;
        }

        static JsonNode TypeRef(Type t) => new JsonObject { ["$type"] = t.FullName };

        static (Type, object) Target(JsonNode n)
        {
            if (n is JsonValue v && v.TryGetValue(out string s)) return (FindType(s), null);
            var o = n as JsonObject ?? throw new ArgumentException("bad target");
            if (o["$h"] != null)
            {
                var obj = Handles[(int)o["$h"]];
                return (obj.GetType(), obj);
            }
            if (o["$type"] != null) return (FindType((string)o["$type"]), null);
            throw new ArgumentException("bad target");
        }

        static JsonNode Out(object v)
        {
            if (v == null) return null;
            switch (v)
            {
                case bool b: return b;
                case string s: return s;
                case char ch: return ch.ToString();
                case Enum e: return Convert.ToInt64(e);
                case byte or sbyte or short or ushort or int or uint or long or ulong: return Convert.ToInt64(v);
                case float f: return float.IsFinite(f) ? (double)f : f.ToString();
                case double d: return double.IsFinite(d) ? d : d.ToString();
                case decimal m: return (double)m;
                case Type t: return TypeRef(t);
            }
            int id = next++;
            Handles[id] = v;
            return new JsonObject { ["$h"] = id, ["$t"] = v.GetType().FullName };
        }

        static object In(JsonNode n, Type want)
        {
            if (n == null) return null;
            if (n is JsonObject o)
            {
                if (o["$h"] != null) return Handles[(int)o["$h"]];
                if (o["$type"] != null && (want == typeof(Type) || want == typeof(object))) return FindType((string)o["$type"]);
                if (want != null && want.IsValueType && !want.IsPrimitive && !want.IsEnum)
                {
                    object boxed = Activator.CreateInstance(want);
                    foreach (var kv in o) SetMember(want, boxed, kv.Key, kv.Value);
                    return boxed;
                }
            }
            if (want == null || want == typeof(object))
            {
                var el = JsonSerializer.Deserialize<JsonElement>(n.ToJsonString());
                return el.ValueKind switch
                {
                    JsonValueKind.String => el.GetString(),
                    JsonValueKind.True => true,
                    JsonValueKind.False => false,
                    JsonValueKind.Number => el.TryGetInt64(out var l) ? (l >= int.MinValue && l <= int.MaxValue ? (object)(int)l : l) : el.GetDouble(),
                    _ => n.ToJsonString(),
                };
            }
            if (want.IsEnum) return Enum.ToObject(want, (long)n);
            return JsonSerializer.Deserialize(n.ToJsonString(), want);
        }

        static IEnumerable<Type> Chain(Type t)
        {
            for (; t != null; t = t.BaseType) yield return t;
        }

        static object GetMember(Type t, object o, string name)
        {
            foreach (var k in Chain(t))
            {
                var f = k.GetField(name, (o == null ? Stat : Inst | Stat) | BindingFlags.DeclaredOnly);
                if (f != null) return f.GetValue(f.IsStatic ? null : o);
                var p = k.GetProperty(name, (o == null ? Stat : Inst | Stat) | BindingFlags.DeclaredOnly);
                if (p != null && p.GetIndexParameters().Length == 0) return p.GetValue(p.GetMethod != null && p.GetMethod.IsStatic ? null : o);
                var bf = k.GetField("<" + name + ">k__BackingField", (o == null ? Stat : Inst | Stat) | BindingFlags.DeclaredOnly);
                if (bf != null) return bf.GetValue(bf.IsStatic ? null : o);
            }
            throw new MissingMemberException("no field or property " + name + " on " + t.FullName);
        }

        static void SetMember(Type t, object o, string name, JsonNode value)
        {
            foreach (var k in Chain(t))
            {
                var f = k.GetField(name, (o == null ? Stat : Inst | Stat) | BindingFlags.DeclaredOnly) ?? k.GetField("<" + name + ">k__BackingField", (o == null ? Stat : Inst | Stat) | BindingFlags.DeclaredOnly);
                if (f != null) { f.SetValue(f.IsStatic ? null : o, In(value, f.FieldType)); return; }
                var p = k.GetProperty(name, (o == null ? Stat : Inst | Stat) | BindingFlags.DeclaredOnly);
                if (p != null && p.SetMethod != null) { p.SetValue(p.SetMethod.IsStatic ? null : o, In(value, p.PropertyType)); return; }
            }
            throw new MissingMemberException("no settable field or property " + name + " on " + t.FullName);
        }

        static object Call(Type t, object o, string name, JsonArray args)
        {
            foreach (var k in Chain(t))
            {
                var ms = k.GetMethods((o == null ? Stat : Inst | Stat) | BindingFlags.DeclaredOnly).Where(m => m.Name == name && m.GetParameters().Length == args.Count && !m.ContainsGenericParameters).ToArray();
                foreach (var m in ms)
                {
                    object[] conv;
                    try { conv = m.GetParameters().Select((p, i) => In(args[i], p.ParameterType)).ToArray(); }
                    catch (Exception) { continue; }
                    return m.Invoke(m.IsStatic ? null : o, conv);
                }
            }
            throw new MissingMethodException("no method " + name + " with " + args.Count + " args on " + t.FullName);
        }

        static object New(Type t, JsonArray args)
        {
            foreach (var c in t.GetConstructors(Inst).Where(c => c.GetParameters().Length == args.Count))
            {
                object[] conv;
                try { conv = c.GetParameters().Select((p, i) => In(args[i], p.ParameterType)).ToArray(); }
                catch (Exception) { continue; }
                return c.Invoke(conv);
            }
            if (args.Count == 0 && t.IsValueType) return Activator.CreateInstance(t);
            throw new MissingMethodException("no constructor with " + args.Count + " args on " + t.FullName);
        }

        static IEnumerable<object> Items(object o)
        {
            if (o == null) return Array.Empty<object>();
            if (o is IDictionary d) return d.Values.Cast<object>();
            if (o is IEnumerable e && !(o is string)) return e.Cast<object>();
            throw new ArgumentException("not a collection: " + o.GetType().FullName);
        }

        static string Clean(string n) => n.StartsWith("<") && n.Contains(">k__BackingField") ? n.Substring(1, n.IndexOf('>') - 1) : n;

        static JsonNode Dump(object o, int depth)
        {
            if (o == null) return null;
            var t = o.GetType();
            if (t.IsPrimitive || o is string || o is Enum || o is decimal) return Out(o);
            if (o is IEnumerable && !(o is string)) return new JsonArray(Items(o).Take(100).Select(x => depth > 0 ? Dump(x, depth - 1) : Out(x)).ToArray());
            var obj = new JsonObject();
            if (!t.IsValueType) obj["$type"] = t.FullName;
            foreach (var k in Chain(t))
            {
                if (k == typeof(object) || k == typeof(ValueType)) break;
                foreach (var f in k.GetFields(Inst | BindingFlags.DeclaredOnly))
                {
                    var name = Clean(f.Name);
                    if (obj.ContainsKey(name)) continue;
                    object v;
                    try { v = f.GetValue(o); } catch (Exception e) { obj[name] = "<" + e.Message + ">"; continue; }
                    if (v == null) { obj[name] = null; continue; }
                    var vt = v.GetType();
                    bool simple = vt.IsPrimitive || v is string || v is Enum || v is decimal;
                    bool small = vt.IsValueType && !simple;
                    obj[name] = simple ? Out(v) : (small || depth > 0) ? Dump(v, depth - 1) : Out(v);
                }
            }
            return obj;
        }

        static JsonNode Types(string query, int limit)
        {
            var words = query.ToLowerInvariant().Split(' ', StringSplitOptions.RemoveEmptyEntries);
            var outp = new JsonArray();
            foreach (var a in AppDomain.CurrentDomain.GetAssemblies().Where(a => !IsSystem(a)))
            {
                Type[] ts;
                try { ts = a.GetTypes(); } catch (ReflectionTypeLoadException e) { ts = e.Types.Where(t => t != null).ToArray(); }
                foreach (var t in ts)
                {
                    var n = t.FullName ?? t.Name;
                    if (words.All(w => n.ToLowerInvariant().Contains(w)))
                    {
                        outp.Add(new JsonObject { ["type"] = n, ["assembly"] = a.GetName().Name, ["base"] = t.BaseType?.FullName });
                        if (outp.Count >= limit) return outp;
                    }
                }
            }
            return outp;
        }

        static JsonNode Members(Type t)
        {
            var all = Inst | Stat | BindingFlags.DeclaredOnly;
            string S(MemberInfo m, bool st, string rest) => (st ? "static " : "") + rest;
            return new JsonObject
            {
                ["type"] = t.FullName,
                ["base"] = t.BaseType?.FullName,
                ["fields"] = new JsonArray(t.GetFields(all).Select(f => (JsonNode)S(f, f.IsStatic, f.FieldType.Name + " " + Clean(f.Name))).ToArray()),
                ["props"] = new JsonArray(t.GetProperties(all).Select(p => (JsonNode)S(p, (p.GetMethod ?? p.SetMethod).IsStatic, p.PropertyType.Name + " " + p.Name)).ToArray()),
                ["methods"] = new JsonArray(t.GetMethods(all).Where(m => !m.IsSpecialName).Select(m => (JsonNode)S(m, m.IsStatic, m.ReturnType.Name + " " + m.Name + "(" + string.Join(", ", m.GetParameters().Select(p => p.ParameterType.Name)) + ")")).ToArray()),
            };
        }
    }
}
