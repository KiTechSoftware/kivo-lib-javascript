import { scan, fail, KivoError, limitsWith } from "./syntax.js";
import { Parser } from "./parser.js";
import { Value, key, canonicalNumber, canonical } from "./model.js";
import { validURI } from "./uri.js";
export function parse(source, l) {
  const tokens = scan(source, l);
  return [new Parser(tokens, l).statements(), tokens];
}
export function parseSource(source, limits = {}) {
  const l = limitsWith(limits);
  parse(source, l);
  const text =
    typeof source === "string" ? source : Buffer.from(source).toString("utf8");
  return Object.freeze({ text, limits: Object.freeze(l) });
}
export function resolveSource(source, options = {}) {
  return read(source.text, { limits: source.limits, ...options });
}
function locate(e, id, t) {
  if (e instanceof KivoError && !e.span) {
    e.source = id;
    e.span = { start: t.start, end: t.end };
  } else if (
    e instanceof KivoError &&
    e.source === "<input>" &&
    id !== "<input>"
  )
    e.source = id;
  return e;
}
function nodes(v) {
  let n = 1;
  for (const a of v.attrs.values()) n += nodes(a);
  if (v.kind === "object") for (const a of v.data.values()) n += nodes(a);
  if (v.kind === "array") for (const [, a] of v.data) n += nodes(a);
  return n;
}
class Scope {
  constructor(parent = null, id = "<input>", depth = 0) {
    Object.assign(this, {
      parent,
      id,
      depth,
      defs: new Map(),
      ns: new Map(),
      aliases: new Map(),
    });
  }
  lookup(table, k) {
    for (let s = this; s; s = s.parent)
      if (s[table].has(k)) return s[table].get(k);
    return null;
  }
  name([p, n]) {
    if (!p) return ["", n];
    const u = this.lookup("ns", p);
    if (u == null) fail("NAMESPACE", "resolve", "unknown namespace");
    return [u, n];
  }
}
class Operation {
  constructor(l, resolver) {
    Object.assign(this, {
      l,
      resolver,
      visits: 0,
      bytes: 0,
      sourceBytes: 0,
      tokens: 0,
      cache: new Map(),
      active: new Set(),
      schemas: [],
      heights: new Map(),
    });
  }
  charge(n = 1, b = 0) {
    this.visits += n;
    this.bytes += b;
    if (this.visits > this.l.visits || this.bytes > this.l.expansionBytes)
      fail("RESOURCE", "resolve", "resolution budget exceeded");
  }
  copied(v) {
    this.charge(nodes(v), Buffer.byteLength(canonical(v, this.l)));
  }
  document(st, ts, size, id, depth = 0) {
    if (depth > this.l.importDepth) fail("RESOURCE", "resolve", "import depth");
    this.sourceBytes += size;
    this.tokens += ts.filter(
      (t) => !["nl", "comment", "eof"].includes(t.kind),
    ).length;
    if (
      this.sourceBytes > this.l.aggregateBytes ||
      this.tokens > this.l.aggregateTokens
    )
      fail("RESOURCE", "resolve", "aggregate source budget");
    const s = new Scope(null, id, depth);
    this.collect(st, s);
    const value = this.members(st, s, true),
      pub = new Map();
    for (const [k, d] of st) {
      if (k === "define" && d[2]) pub.set(d[0], s.defs.get(d[0]));
      else if (k === "import" && d[3])
        for (const n of d[2]) pub.set(n, s.defs.get(n));
    }
    return [value, pub];
  }
  imported(s, path) {
    if (!path || !this.resolver)
      fail("AUTHORITY", "resolve", "external access denied");
    if (!path.endsWith(".kivo")) path += ".kivo";
    let id, content;
    try {
      [id, content] = this.resolver(s.id, path, "import");
    } catch (e) {
      if (e instanceof KivoError) throw e;
      fail(
        e?.code === "DENIED" ? "AUTHORITY" : "IMPORT",
        "resolve",
        "resource unavailable",
      );
    }
    if (!id) fail("IMPORT", "resolve", "missing identity");
    const depth = s.depth + 1;
    if (depth > this.l.importDepth) fail("RESOURCE", "resolve", "import depth");
    if (this.active.has(id)) fail("CYCLE", "resolve", "circular import");
    if (this.cache.has(id)) {
      const entry = this.cache.get(id);
      if (depth + entry[1] > this.l.importDepth)
        fail("RESOURCE", "resolve", "cached import depth");
      return entry;
    }
    if (this.cache.size + this.active.size > this.l.importedDocuments)
      fail("RESOURCE", "resolve", "import count");
    this.active.add(id);
    const count = this.schemas.length;
    try {
      const bytes = Buffer.from(content);
      if (this.sourceBytes + bytes.length > this.l.aggregateBytes)
        fail("RESOURCE", "resolve", "aggregate source budget");
      let st, ts;
      if (this.lastParse && bytes.equals(this.lastParse.bytes)) {
        ({ st, ts } = this.lastParse);
      } else {
        [st, ts] = parse(content, this.l);
        this.lastParse = { bytes, st, ts };
      }
      this.heights.set(id, 0);
      const [, pub] = this.document(
        st,
        ts,
        Buffer.byteLength(content),
        id,
        depth,
      );
      const result = [pub, this.heights.get(id)];
      this.cache.set(id, result);
      return result;
    } catch (e) {
      if (e instanceof KivoError && e.source === "<input>") e.source = id;
      throw e;
    } finally {
      this.active.delete(id);
      this.schemas.length = count;
    }
  }
  collect(st, s) {
    for (const [k, d, t] of st)
      try {
        if (k === "namespace") {
          const [n, u] = d;
          if (s.ns.has(n)) fail("DUPLICATE", "resolve", "duplicate namespace");
          if (!validURI(u))
            fail("NAMESPACE", "resolve", "namespace must be absolute URI");
          s.ns.set(n, u);
        } else if (k === "define") {
          const [n, expr] = d;
          if (s.defs.has(n))
            fail("DUPLICATE", "resolve", "duplicate definition");
          s.defs.set(n, { expr, s, state: 0 });
        }
      } catch (e) {
        throw locate(e, s.id, t);
      }
    for (const [k, d, t] of st)
      if (k === "import")
        try {
          const [path, alias, names] = d,
            [pub, height] = this.imported(s, path);
          this.heights.set(
            s.id,
            Math.max(this.heights.get(s.id) || 0, height + 1),
          );
          if (alias) {
            if (s.aliases.has(alias))
              fail("DUPLICATE", "resolve", "duplicate alias");
            s.aliases.set(alias, pub);
          }
          for (const n of names) {
            if (!pub.has(n))
              fail("IMPORT", "resolve", "definition is not public");
            if (s.defs.has(n)) fail("DUPLICATE", "resolve", "import collision");
            s.defs.set(n, pub.get(n));
          }
        } catch (e) {
          throw locate(e, s.id, t);
        }
  }
  binding(b) {
    const pending = [];
    while (true) {
      if (!b) fail("REFERENCE", "resolve", "missing definition");
      if (b.state === 1) fail("CYCLE", "resolve", "circular reference");
      if (b.state === 2) break;
      b.state = 1;
      pending.push(b);
      if (b.expr.kind !== "ref" || b.expr.attrs.length) break;
      this.charge();
      b = this.target(b.expr.value, b.s);
    }
    for (let i = pending.length - 1; i >= 0; i--) {
      const item = pending[i];
      item.value = this.eval(
        item.expr,
        item.s,
        item.expr.kind === "ref" && !item.expr.attrs.length,
      );
      item.state = 2;
    }
    return pending.length ? pending[0].value : b.value;
  }
  target([alias, n], s) {
    return alias ? s.lookup("aliases", alias)?.get(n) : s.lookup("defs", n);
  }
  reference([alias, n, steps], s, spread = false) {
    let v = this.binding(this.target([alias, n], s));
    for (const [kind, k] of steps) {
      if (kind === "index") {
        if (v.kind !== "array" || k >= v.data.length)
          fail("REFERENCE", "resolve", "invalid index");
        v = v.data[k][1];
      } else {
        const name = key(s.name(k)),
          m =
            kind === "attribute"
              ? v.attrs
              : v.kind === "object"
                ? v.data
                : new Map();
        if (!m.has(name)) fail("REFERENCE", "resolve", "missing selector");
        v = m.get(name);
      }
    }
    if (!spread) this.copied(v);
    else if (v.kind === "object")
      for (const a of v.data.values()) this.copied(a);
    else if (v.kind === "array") for (const [, a] of v.data) this.copied(a);
    return v;
  }
  eval(x, s, charged = false) {
    try {
      if (!charged) this.charge();
      let v;
      if (x.kind === "scalar") {
        const [k, a] = x.value;
        v =
          k === "str" || k === "multi"
            ? new Value("string", a)
            : k === "num"
              ? new Value("number", canonicalNumber(a))
              : a === "null"
                ? new Value("null")
                : new Value("boolean", a === "true");
      } else if (x.kind === "ref") v = this.reference(x.value, s);
      else if (x.kind === "object") {
        const child = new Scope(s, s.id, s.depth);
        this.collect(x.value, child);
        v = this.members(x.value, child);
      } else if (x.kind === "array") {
        const a = [];
        for (const [n, e] of x.value) {
          if (n === "spread") {
            this.charge();
            const w = this.reference(e, s, true);
            if (w.kind !== "array")
              fail("REFERENCE", "resolve", "spread requires array");
            a.push(...w.data);
          } else a.push([n ? s.name(n) : null, this.eval(e, s)]);
        }
        v = new Value("array", a);
      } else fail("REFERENCE", "resolve", "missing expression");
      if (x.attrs.length) {
        const attrs = new Map(v.attrs);
        for (const [n, a] of x.attrs) {
          const k = key(s.name(n));
          if (attrs.has(k)) fail("DUPLICATE", "resolve", "duplicate attribute");
          attrs.set(k, this.eval(a, s));
        }
        v = new Value(v.kind, v.data, attrs, v.namespaces);
      }
      return v;
    } catch (e) {
      throw locate(e, s.id, x.token);
    }
  }
  members(st, s, root = false) {
    const props = new Map(),
      attrs = new Map(),
      ns = new Map();
    for (let q = s; q; q = q.parent)
      for (const [k, v] of q.ns) if (!ns.has(k)) ns.set(k, v);
    for (const [k, d, t] of st)
      try {
        if (k === "define") this.binding(s.defs.get(d[0]));
        else if (k === "schema" && root)
          this.schemas.push(
            typeof d === "string" ? ["external", d] : ["kivo", this.eval(d, s)],
          );
        else if (k === "root") return this.eval(d, s);
        else if (["property", "attribute", "override"].includes(k)) {
          const [n, x] = d,
            name = key(s.name(n)),
            m = k === "attribute" ? attrs : props;
          if (m.has(name) && k !== "override")
            fail("DUPLICATE", "resolve", "duplicate name");
          if (!m.has(name) && k === "override")
            fail("REFERENCE", "resolve", "override target missing");
          m.set(name, this.eval(x, s));
        } else if (k === "spread") {
          this.charge();
          const v = this.reference(d, s, true);
          if (v.kind !== "object")
            fail("REFERENCE", "resolve", "spread requires object");
          for (const [n, a] of v.data) {
            if (props.has(n))
              fail("DUPLICATE", "resolve", "duplicate spread property");
            props.set(n, a);
          }
        }
      } catch (e) {
        throw locate(e, s.id, t);
      }
    return new Value("object", props, attrs, ns);
  }
}
export function read(
  source,
  { resolver = null, identity = "<input>", limits = {}, version = "1.0" } = {},
) {
  if (version !== "1.0")
    fail("VERSION", "resolve", "unsupported specification version");
  try {
    const l = limitsWith(limits),
      [st, ts] = parse(source, l),
      op = new Operation(l, resolver);
    op.active.add(identity);
    const [value] = op.document(st, ts, Buffer.byteLength(source), identity);
    op.charge(0, Buffer.byteLength(canonical(value, l)));
    return [value, op.schemas];
  } catch (e) {
    if (e instanceof RangeError && /call stack/i.test(e.message))
      fail("RESOURCE", "resolve", "runtime evaluation depth exceeded");
    throw e;
  }
}
