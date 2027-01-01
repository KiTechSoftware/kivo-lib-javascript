import { fail, idStart, idContinue, defaults, limitsWith } from "./syntax.js";
import { validURI } from "./uri.js";
export class Value {
  constructor(kind, data = null, attrs = new Map(), namespaces = new Map()) {
    Object.assign(this, { kind, data, attrs, namespaces });
  }
}
export function isKind(value, kind) {
  return value instanceof Value && value.kind === kind;
}
export const key = (n) => JSON.stringify(n);
export const unpack = (k) => JSON.parse(k);
const cmp = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
export const sorted = (m) =>
  [...m].sort(([a], [b]) => {
    a = unpack(a);
    b = unpack(b);
    return cmp(a[0], b[0]) || cmp(a[1], b[1]);
  });
export function canonicalNumber(raw) {
  let s = raw.replaceAll("_", "").toLowerCase().replace(/^\+/, "");
  const neg = s[0] === "-";
  if (neg) s = s.slice(1);
  let digits,
    power = 0;
  if (/^0[xob]/.test(s)) digits = BigInt(s).toString();
  else {
    const [m, e] = s.split("e"),
      [w, f = ""] = m.split(".");
    digits = w + f;
    power = (e ? Number(e) : 0) - f.length;
  }
  digits = digits.replace(/^0+/, "");
  if (!digits) return "0";
  const trim = digits.replace(/0+$/, "");
  power += digits.length - trim.length;
  digits = trim;
  const sign = neg ? "-" : "";
  const count = (p) =>
    p >= 0 ? digits.length + p : digits.length + p > 0 ? digits.length : 1 - p;
  const plain = (p) => {
    if (p >= 0) return digits + "0".repeat(p);
    const i = digits.length + p;
    return i > 0
      ? digits.slice(0, i) + "." + digits.slice(i)
      : "0." + "0".repeat(-i) + digits;
  };
  if (count(power) <= 4096) return sign + plain(power);
  const ranges = [
    [-10000, -10000],
    [-9999, -1000],
    [-999, -100],
    [-99, -10],
    [-9, -1],
    [0, 0],
    [1, 9],
    [10, 99],
    [100, 999],
    [1000, 9999],
    [10000, 10000],
  ];
  const candidates = new Set();
  for (const [a, b] of ranges)
    for (const x of [power, power + digits.length - 1, 0])
      candidates.add(Math.max(a, Math.min(b, x)));
  const valid = [...candidates]
    .map((e) => [count(power - e) + String(Math.abs(e)).length, Math.abs(e), e])
    .filter((x) => x[0] <= 4096)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  if (valid.length) {
    const e = valid[0][2];
    return sign + plain(power - e) + "e" + e;
  }
  if (power >= 0) {
    const h = (BigInt(digits) * 10n ** BigInt(power)).toString(16);
    if (h.length <= 4096) return sign + "0x" + h;
  }
  fail("RESOURCE", "lex", "number outside canonical profile");
}
export const quote = (s) => JSON.stringify(s);
export function validateValue(value, limits = defaults) {
  const l = limitsWith(limits),
    active = new Set(),
    namespaces = new Set();
  let visits = 0,
    bytes = 0;
  const bad = (msg) => fail("REPRESENTATION", "validate", msg);
  function scalar(s) {
    if (typeof s !== "string" || !s.isWellFormed())
      bad("invalid Unicode string");
    if (Buffer.byteLength(s) > l.expansionBytes)
      fail("RESOURCE", "resolve", "native value budget");
  }
  function charge(s) {
    bytes += Buffer.byteLength(s);
    if (bytes > l.expansionBytes)
      fail("RESOURCE", "resolve", "native value budget");
  }
  function name(n) {
    if (!Array.isArray(n) || n.length !== 2) bad("invalid expanded name");
    scalar(n[0]);
    scalar(n[1]);
    charge(n[1]);
    if (n[0] && !namespaces.has(n[0])) {
      namespaces.add(n[0]);
      charge(n[0]);
    }
    if (n[0] && !validURI(n[0])) bad("invalid namespace URI");
  }
  function entries(m, d) {
    if (!(m instanceof Map)) bad("invalid entries");
    for (const [k, a] of m) {
      let n;
      try {
        n = unpack(k);
      } catch {
        bad("invalid expanded name");
      }
      name(n);
      walk(a, d + 1);
    }
  }
  function walk(v, d) {
    if (++visits > l.visits || d > l.nesting)
      fail("RESOURCE", "resolve", "native value budget");
    if (!(v instanceof Value) || active.has(v))
      bad("invalid or cyclic native value");
    active.add(v);
    entries(v.attrs, d);
    if (v.kind === "object") entries(v.data, d);
    else if (v.kind === "array") {
      if (!Array.isArray(v.data)) bad("invalid array");
      for (const [n, a] of v.data) {
        if (n) name(n);
        walk(a, d + 1);
      }
    } else if (v.kind === "string") {
      scalar(v.data);
      charge(v.data);
    } else if (v.kind === "number") {
      if (
        typeof v.data !== "string" ||
        v.data.length > 20020 ||
        !/^-?(?:0x[0-9a-f]+|[0-9]+(?:\.[0-9]+)?(?:e-?[0-9]+)?)$/.test(v.data)
      )
        bad("invalid canonical number");
      const unsigned = v.data.replace(/^-/, "");
      if (
        unsigned.startsWith("0x")
          ? unsigned.length - 2 > defaults.numericDigits
          : (unsigned.match(/[0-9]/g) || []).length > defaults.numericDigits ||
            Math.abs(Number(unsigned.split("e")[1] || 0)) >
              defaults.decimalExponent
      )
        fail("RESOURCE", "lex", "numeric limit exceeded");
      if (canonicalNumber(v.data) !== v.data) bad("invalid canonical number");
      charge(v.data);
    } else if (v.kind === "boolean") {
      if (typeof v.data !== "boolean") bad("invalid boolean");
    } else if (v.kind !== "null" || v.data !== null) bad("invalid native kind");
    active.delete(v);
  }
  walk(value, 0);
  return value;
}
function nameText(n, ns) {
  let [uri, local] = n;
  const cs = Array.from(local);
  if (!cs.length || !idStart(cs[0]) || !cs.slice(1).every(idContinue))
    local = quote(local);
  return (uri ? ns.get(uri) + ":" : "") + local;
}
export function namespaceSet(v) {
  const found = new Set();
  function walk(x) {
    for (const [k, a] of x.attrs) {
      const n = unpack(k);
      if (n[0]) found.add(n[0]);
      walk(a);
    }
    if (x.kind === "object")
      for (const [k, a] of x.data) {
        const n = unpack(k);
        if (n[0]) found.add(n[0]);
        walk(a);
      }
    if (x.kind === "array")
      for (const [n, a] of x.data) {
        if (n?.[0]) found.add(n[0]);
        walk(a);
      }
  }
  walk(v);
  return new Map([...found].sort(cmp).map((u, i) => [u, "ns" + (i + 1)]));
}
export function envelope(v, limits = defaults) {
  validateValue(v, limits);
  const ns = namespaceSet(v);
  const name = ([uri, local]) =>
    uri ? { local, namespace: ns.get(uri) } : { local };
  const entries = (m) =>
    sorted(m).map(([k, a]) => ({
      "@name": name(unpack(k)),
      "@value": node(a),
    }));
  function node(x) {
    const r = { "@type": x.kind };
    if (x.kind === "object") r["@value"] = entries(x.data);
    else if (x.kind === "array")
      r["@value"] = x.data.map(([n, a]) =>
        n ? { "@name": name(n), "@value": node(a) } : node(a),
      );
    else if (x.kind !== "null") r["@value"] = x.data;
    if (x.attrs.size) r["@attributes"] = entries(x.attrs);
    return r;
  }
  return {
    "@namespaces": Object.fromEntries([...ns].map(([u, p]) => [p, u])),
    "@value": node(v),
  };
}
export function canonical(v, l = defaults) {
  l = limitsWith(l);
  validateValue(v, l);
  const ns = namespaceSet(v),
    ind = (d) => "    ".repeat(d);
  function attrs(x, d) {
    if (!x.attrs.size) return "";
    const rows = sorted(x.attrs).map(
      ([k, a]) =>
        ind(d + 1) +
        "@" +
        nameText(unpack(k), ns) +
        (a.attrs.size ? " " + attrs(a, d + 1) : "") +
        " = " +
        value(a, d + 1, true),
    );
    return "(\n" + rows.join(",\n") + "\n" + ind(d) + ")";
  }
  function named(n, x, d, root = false) {
    const s = nameText(n, ns) + (x.attrs.size ? " " + attrs(x, d) : "");
    return (
      s +
      (x.kind === "object" && !(root && !n[0] && n[1] === "schema")
        ? " "
        : " = ") +
      value(x, d, true)
    );
  }
  function value(x, d, omit = false) {
    if (d > l.nesting) fail("RESOURCE", "format", "output nesting");
    let prefix = !omit && x.attrs.size ? attrs(x, d) + " " : "",
      s;
    if (x.kind === "object") {
      const rows = sorted(x.data).map(
        ([k, a]) => ind(d + 1) + named(unpack(k), a, d + 1),
      );
      s = rows.length ? "{\n" + rows.join(",\n") + "\n" + ind(d) + "}" : "{}";
    } else if (x.kind === "array") {
      const rows = x.data.map(
        ([n, a]) => ind(d + 1) + (n ? named(n, a, d + 1) : value(a, d + 1)),
      );
      s = rows.length ? "[\n" + rows.join(",\n") + "\n" + ind(d) + "]" : "[]";
    } else if (x.kind === "string") s = quote(x.data);
    else if (x.kind === "boolean") s = String(x.data);
    else if (x.kind === "null") s = "null";
    else s = x.data;
    return prefix + s;
  }
  let s = [...ns]
    .map(([u, p]) => "namespace " + p + " = " + quote(u) + "\n")
    .join("");
  if (v.kind === "object" && !v.attrs.size && v.data.size)
    s += sorted(v.data)
      .map(([k, a]) => named(unpack(k), a, 0, true) + "\n")
      .join("");
  else s += value(v, 0) + "\n";
  if (Buffer.byteLength(s) > l.expansionBytes)
    fail("RESOURCE", "format", "output budget");
  return s;
}
