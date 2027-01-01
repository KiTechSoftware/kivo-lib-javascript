import { fail, KivoError, limitsWith } from "./syntax.js";
import {
  canonical,
  canonicalNumber,
  key,
  unpack,
  sorted,
  validateValue,
} from "./model.js";
import { read } from "./resolve.js";
import Ajv2020 from "ajv/dist/2020.js";
import { Pattern } from "./pattern.js";
const types = new Set([
  "object",
  "array",
  "string",
  "number",
  "integer",
  "decimal",
  "boolean",
  "null",
]);
const groups = {
  object: ["properties", "additionalProperties", "dependentRequired"],
  number: ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"],
  string: ["minLength", "maxLength", "pattern"],
  array: [
    "minItems",
    "maxItems",
    "uniqueItems",
    "items",
    "elementNames",
    "additionalElementNames",
  ],
};
const keys = new Set([
  "type",
  "attributes",
  "additionalAttributes",
  "required",
  "enum",
  "default",
  ...Object.values(groups).flat(),
]);
const get = (v, k) =>
  v?.kind === "object" ? v.data.get(key(["", k])) : undefined;
const bad = (msg) => fail("SCHEMA", "schema", msg);
function decimal(s) {
  let neg = s.startsWith("-");
  if (neg) s = s.slice(1);
  if (s.startsWith("0x")) return [(neg ? -1n : 1n) * BigInt(s), 0];
  const [m, e = "0"] = s.split("e"),
    [w, f = ""] = m.split(".");
  return [(neg ? -1n : 1n) * BigInt(w + f), Number(e) - f.length];
}
function cmpNum(a, b) {
  let [x, p] = decimal(a),
    [y, q] = decimal(b);
  const d = Math.min(p, q);
  x *= 10n ** BigInt(p - d);
  y *= 10n ** BigInt(q - d);
  return x < y ? -1 : x > y ? 1 : 0;
}
function match(t, v) {
  if (t === "integer" || t === "decimal") {
    if (v.kind !== "number") return false;
    const [n, p] = decimal(v.data);
    const integer = p >= 0 || n % 10n ** BigInt(-p) === 0n;
    return t === "integer" ? integer : !integer;
  }
  return t === v.kind;
}
function typeList(v) {
  return v?.kind === "string"
    ? [v.data]
    : v?.kind === "array" && v.data.every(([n, a]) => !n && a.kind === "string")
      ? v.data.map(([, a]) => a.data)
      : [];
}
function pattern(p, l) {
  return new Pattern(p, l);
}
function dep(v, s) {
  if (v.kind !== "string") bad("invalid dependency");
  const i = v.data.indexOf(":");
  if (i < 0) return ["", v.data];
  const p = v.data.slice(0, i);
  if (!s.namespaces.has(p)) bad("unknown namespace");
  return [s.namespaces.get(p), v.data.slice(i + 1)];
}
function check(s, l, child = false, d = 0) {
  if (d > l.nesting) fail("RESOURCE", "schema", "schema nesting");
  if (s.kind !== "object") bad("schema must be object");
  const t = get(s, "type"),
    ts = t ? typeList(t) : [];
  if (
    t &&
    (!ts.length ||
      new Set(ts).size !== ts.length ||
      ts.some((x) => !types.has(x)))
  )
    bad("invalid type");
  for (const [k, v] of sorted(s.data)) {
    const [ns, n] = unpack(k);
    if (ns || !keys.has(n)) bad("unknown keyword");
    for (const [g, ks] of Object.entries(groups))
      if (
        ks.includes(n) &&
        ts.length &&
        !ts.some(
          (t) =>
            t === g || (g === "number" && ["integer", "decimal"].includes(t)),
        )
      )
        bad("incompatible constraint");
    if (n === "required" && (!child || v.kind !== "boolean"))
      bad("invalid required");
    if (
      [
        "additionalProperties",
        "additionalAttributes",
        "additionalElementNames",
        "uniqueItems",
      ].includes(n) &&
      v.kind !== "boolean"
    )
      bad("expected boolean");
    if (groups.number.includes(n) && v.kind !== "number")
      bad("expected number");
    if (
      ["minLength", "maxLength", "minItems", "maxItems"].includes(n) &&
      (!match("integer", v) || cmpNum(v.data, "0") < 0)
    )
      bad("invalid size");
    if (n === "pattern") {
      if (v.kind !== "string") bad("invalid pattern");
      pattern(v.data, l);
    }
    if (["properties", "attributes", "elementNames"].includes(n)) {
      if (v.kind !== "object") bad("invalid schema map");
      for (const a of v.data.values()) check(a, l, n !== "elementNames", d + 1);
    }
    if (n === "items") check(v, l, false, d + 1);
    if (n === "enum") {
      if (v.kind !== "array" || !v.data.length) bad("invalid enum");
      const seen = new Set();
      for (const [name, a] of v.data) {
        const c = canonical(a, l);
        if (name || seen.has(c)) bad("invalid enum");
        seen.add(c);
      }
    }
    if (n === "dependentRequired") {
      if (v.kind !== "object") bad("invalid dependency");
      for (const a of v.data.values()) {
        if (a.kind !== "array") bad("invalid dependency");
        const seen = new Set();
        for (const [, x] of a.data) {
          const n = key(dep(x, s));
          if (seen.has(n)) bad("duplicate dependency");
          seen.add(n);
        }
      }
    }
  }
  for (const [a, b] of [
    ["minLength", "maxLength"],
    ["minItems", "maxItems"],
    ["minimum", "maximum"],
    ["exclusiveMinimum", "maximum"],
    ["minimum", "exclusiveMaximum"],
    ["exclusiveMinimum", "exclusiveMaximum"],
  ]) {
    const x = get(s, a),
      y = get(s, b);
    if (x && y) {
      const c = cmpNum(x.data, y.data);
      if (c > 0 || (c === 0 && (a + b).includes("exclusive")))
        bad("inverted bounds");
    }
  }
  if (
    get(s, "default") &&
    nativeValidate(get(s, "default"), s, l, false).length
  )
    bad("invalid default");
}
const pathName = (p, kind, [ns, local]) => [
  ...p,
  { kind, name: ns ? { local, namespace: ns } : { local } },
];
export function nativeValidate(v, s, l = limitsWith(), doCheck = true) {
  if (doCheck) check(s, l);
  const ds = [];
  let work = 0;
  function violation(path, constraint) {
    ds.push(
      new KivoError(
        "KIVO_VALIDATION",
        "validate",
        "constraint failed: " + constraint,
        path,
        null,
        null,
        constraint,
      ),
    );
  }
  function walk(v, s, p) {
    const t = get(s, "type");
    if (t && !typeList(t).some((t) => match(t, v))) violation(p, "type");
    const en = get(s, "enum");
    if (en && !en.data.some(([, a]) => canonical(v, l) === canonical(a, l)))
      violation(p, "enum");
    for (const k of groups.number) {
      const b = get(s, k);
      if (b && v.kind === "number") {
        const c = cmpNum(v.data, b.data);
        if (
          (k === "minimum" && c < 0) ||
          (k === "maximum" && c > 0) ||
          (k === "exclusiveMinimum" && c <= 0) ||
          (k === "exclusiveMaximum" && c >= 0)
        )
          violation(p, k);
      }
    }
    for (const k of ["minLength", "maxLength", "minItems", "maxItems"]) {
      const b = get(s, k);
      if (
        b &&
        ((v.kind === "string" && k.includes("Length")) ||
          (v.kind === "array" && k.includes("Items")))
      ) {
        const n =
            v.kind === "string" ? Array.from(v.data).length : v.data.length,
          c = cmpNum(String(n), b.data);
        if (k.startsWith("min") ? c < 0 : c > 0) violation(p, k);
      }
    }
    const pat = get(s, "pattern");
    if (pat && v.kind === "string") {
      work +=
        (Array.from(pat.data).length + 1) * (Array.from(v.data).length + 1);
      if (work > l.patternWork) fail("RESOURCE", "validate", "pattern work");
      if (!pattern(pat.data, l).search(v.data)) violation(p, "pattern");
    }
    if (v.kind === "array") {
      if (get(s, "uniqueItems")?.data) {
        const seen = new Set();
        for (const [n, a] of v.data) {
          const k = JSON.stringify([n, canonical(a, l)]);
          if (seen.has(k)) {
            violation(p, "uniqueItems");
            break;
          }
          seen.add(k);
        }
      }
      const items = get(s, "items"),
        names = get(s, "elementNames"),
        extra = get(s, "additionalElementNames");
      v.data.forEach(([n, a], i) => {
        const q = [...p, { kind: "index", index: i }];
        if (items) walk(a, items, q);
        if (n && names?.data.has(key(n))) walk(a, names.data.get(key(n)), q);
        else if (n && extra && !extra.data)
          violation(q, "additionalElementNames");
      });
    }
    for (const [k, kind, extra, actual] of [
      [
        "properties",
        "property",
        "additionalProperties",
        v.kind === "object" ? v.data : null,
      ],
      ["attributes", "attribute", "additionalAttributes", v.attrs],
    ]) {
      if (!actual) continue;
      const decl = get(s, k)?.data || new Map();
      for (const [n, a] of sorted(decl)) {
        const q = pathName(p, kind, unpack(n));
        if (actual.has(n)) walk(actual.get(n), a, q);
        else if (get(a, "required")?.data) violation(q, "required");
      }
      const e = get(s, extra);
      if (e && !e.data)
        for (const [n] of sorted(actual))
          if (!decl.has(n)) violation(pathName(p, kind, unpack(n)), extra);
    }
    const deps = get(s, "dependentRequired");
    if (deps && v.kind === "object")
      for (const [n, a] of sorted(deps.data))
        if (v.data.has(n))
          for (const [, x] of a.data) {
            const dn = dep(x, s);
            if (!v.data.has(key(dn)))
              violation(pathName(p, "property", dn), "dependentRequired");
          }
  }
  walk(v, s, []);
  return ds.sort((a, b) => comparePath(a, b));
}
function comparePath(a, b) {
  const path = (d) =>
    d.path
      .map((x) =>
        [
          x.kind,
          x.name?.namespace || "",
          x.name?.local || "",
          String(x.index ?? 0).padStart(12, "0"),
        ].join("\0"),
      )
      .join("\0");
  return (
    Buffer.compare(Buffer.from(path(a)), Buffer.from(path(b))) ||
    Buffer.compare(Buffer.from(a.constraint), Buffer.from(b.constraint))
  );
}
function jsonValue(v) {
  if (v.attrs.size)
    fail("REPRESENTATION", "validate", "attributes cannot map to JSON");
  if (v.kind === "object") {
    const o = Object.create(null);
    for (const [k, a] of v.data) {
      const [ns, n] = unpack(k);
      if (ns)
        fail("REPRESENTATION", "validate", "namespace cannot map to JSON");
      o[n] = jsonValue(a);
    }
    return o;
  }
  if (v.kind === "array")
    return v.data.map(([n, a]) => {
      if (n)
        fail("REPRESENTATION", "validate", "named element cannot map to JSON");
      return jsonValue(a);
    });
  if (v.kind === "number") {
    const [n, p] = decimal(v.data);
    const x = Number(n.toString() + "e" + p);
    if (!Number.isFinite(x) || canonicalNumber(String(x)) !== v.data)
      fail("REPRESENTATION", "validate", "number outside exact JSON mapping");
    return x;
  }
  return v.data;
}
function parseJsonSchema(raw, l) {
  const text =
    typeof raw === "string"
      ? raw
      : new TextDecoder("utf-8", { fatal: true }).decode(raw);
  const result = JSON.parse(text),
    stack = [];
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '"') {
      const start = i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "\\") i++;
        i++;
      }
      i++;
      const frame = stack.at(-1);
      if (frame?.object && frame.key) {
        const k = JSON.parse(text.slice(start, i));
        if (frame.keys.has(k)) bad("duplicate JSON schema key");
        frame.keys.add(k);
        frame.key = false;
      }
    } else if (c === "{" || c === "[") {
      if (stack.length >= l.nesting)
        fail("RESOURCE", "schema", "JSON schema nesting exceeded");
      stack.push({ object: c === "{", key: c === "{", keys: new Set() });
      i++;
    } else if (c === "}" || c === "]") {
      stack.pop();
      i++;
    } else if (c === ",") {
      if (stack.at(-1)?.object) stack.at(-1).key = true;
      i++;
    } else if (c === "-" || (c >= "0" && c <= "9")) {
      const m = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(
        text.slice(i),
      );
      if (!m) bad("invalid JSON number");
      const n = Number(m[0]),
        parts = m[0].toLowerCase().split("e");
      if (
        !Number.isFinite(n) ||
        m[0].length > l.numericDigits + 16 ||
        Math.abs(Number(parts[1] || 0)) > l.decimalExponent ||
        canonicalNumber(m[0]) !== canonicalNumber(String(n))
      )
        bad("JSON schema number cannot be represented exactly");
      i += m[0].length;
    } else i++;
  }
  return result;
}
function jsonValidate(v, raw, l, resolver, id, budget) {
  if (
    (typeof raw === "string" || raw instanceof Uint8Array) &&
    Buffer.byteLength(raw) > l.sourceBytes
  )
    fail("RESOURCE", "schema", "schema source limit exceeded");
  let s;
  try {
    s =
      typeof raw === "string" || raw instanceof Uint8Array
        ? parseJsonSchema(raw, l)
        : raw;
  } catch (e) {
    if (e instanceof KivoError) throw e;
    bad("invalid JSON schema");
  }
  const ajv = new Ajv2020({
    strict: false,
    allErrors: true,
    validateFormats: false,
    loadSchema: undefined,
  });
  // JSON Schema numeric divisibility uses decimal values, without binary rounding.
  ajv.removeKeyword("multipleOf");
  ajv.addKeyword({
    keyword: "multipleOf",
    type: "number",
    schemaType: "number",
    compile(divisor) {
      const [b, q] = decimal(canonicalNumber(String(divisor)));
      return (value) => {
        const [a, p] = decimal(canonicalNumber(String(value)));
        const shift = p - q;
        return shift >= 0
          ? (a * 10n ** BigInt(shift)) % b === 0n
          : a % (b * 10n ** BigInt(-shift)) === 0n;
      };
    },
  });
  function dialect(s) {
    if (
      s?.$schema &&
      s.$schema.replace(/#$/, "") !==
        "https://json-schema.org/draft/2020-12/schema"
    )
      bad("unsupported dialect");
  }
  try {
    dialect(s);
  } catch (e) {
    if (e instanceof KivoError) throw e;
    bad("invalid JSON schema");
  }
  const base = /^(https?|file):/.test(id)
    ? id
    : "https://kivo.invalid/" +
      id.replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/");
  const owners = new Map(),
    resources = new Map(),
    anchors = new Map(),
    dynamicAnchors = new Map(),
    locations = new WeakMap(),
    snapshots = new Map();
  const pointerPart = (s) =>
    String(s).replaceAll("~", "~0").replaceAll("/", "~1");
  function indexRefs(sub, uri, owner, pointer = "") {
    if (!sub || typeof sub !== "object" || Array.isArray(sub)) return;
    if (sub.$id) {
      uri = new URL(sub.$id, uri).href.replace(/#$/, "");
      resources.set(uri, sub);
      pointer = "";
    }
    locations.set(sub, uri + "#" + pointer);
    if (sub.$anchor) anchors.set(uri + "#" + sub.$anchor, sub);
    if (sub.$dynamicAnchor) {
      const key = uri + "#" + sub.$dynamicAnchor;
      anchors.set(key, sub);
      dynamicAnchors.set(key, sub);
    }
    for (const k of ["$ref", "$dynamicRef"])
      if (typeof sub[k] === "string" && !sub[k].startsWith("#")) {
        const target = new URL(sub[k], uri);
        target.hash = "";
        owners.set(target.href, [owner, sub[k].split("#")[0]]);
      }
    for (const k of [
      "$defs",
      "properties",
      "patternProperties",
      "dependentSchemas",
    ])
      for (const [name, child] of Object.entries(sub[k] || {}))
        indexRefs(
          child,
          uri,
          owner,
          pointer + "/" + k + "/" + pointerPart(name),
        );
    for (const k of ["allOf", "anyOf", "oneOf", "prefixItems"])
      for (const [i, child] of (sub[k] || []).entries())
        indexRefs(child, uri, owner, pointer + "/" + k + "/" + i);
    for (const k of [
      "items",
      "contains",
      "additionalProperties",
      "unevaluatedProperties",
      "unevaluatedItems",
      "propertyNames",
      "not",
      "if",
      "then",
      "else",
      "contentSchema",
    ])
      if (Object.hasOwn(sub, k))
        indexRefs(sub[k], uri, owner, pointer + "/" + k);
  }
  let validate;
  try {
    indexRefs(s, base, id);
    resources.set(base, s);
    ajv.addSchema(s, base);
    while (!validate) {
      try {
        validate = ajv.getSchema(base);
      } catch (e) {
        if (!e.missingRef) throw e;
        if (!resolver) fail("AUTHORITY", "schema", "schema access denied");
        const target = e.missingSchema,
          [owner, path] = owners.get(target) || [id, target];
        let identity, content;
        try {
          [identity, content] = resolver(owner, path, "schema");
        } catch (err) {
          fail(
            err?.code === "DENIED" ? "AUTHORITY" : "IMPORT",
            "schema",
            "schema unavailable",
          );
        }
        if (snapshots.has(identity)) content = snapshots.get(identity);
        else {
          if (
            Buffer.byteLength(content) > l.sourceBytes ||
            snapshots.size >= l.importedDocuments
          )
            fail("RESOURCE", "schema", "schema resource limit exceeded");
          snapshots.set(identity, content);
        }
        const external =
          typeof content === "string" || content instanceof Uint8Array
            ? parseJsonSchema(content, l)
            : content;
        dialect(external);
        indexRefs(external, target, identity);
        resources.set(target, external);
        ajv.addSchema(external, target);
      }
    }
  } catch (e) {
    if (e instanceof KivoError) throw e;
    bad("invalid JSON schema");
  }
  const data = jsonValue(v);
  // Count applications independently of Ajv's generated validation code.
  const resolveRef = (ref, root, uri) => {
    const target = new URL(ref, uri),
      fragment = target.hash;
    target.hash = "";
    root = resources.get(target.href) || root;
    return [
      fragment === ""
        ? root
        : anchors.has(target.href + fragment)
          ? anchors.get(target.href + fragment)
          : fragment.startsWith("#/")
            ? fragment
                .slice(2)
                .split("/")
                .reduce(
                  (v, k) =>
                    v?.[
                      decodeURIComponent(k)
                        .replaceAll("~1", "/")
                        .replaceAll("~0", "~")
                    ],
                  root,
                )
            : null,
      root,
      target.href,
    ];
  };
  const matches = (sub, x) => {
    if (typeof sub === "boolean") return sub;
    try {
      const check = ajv.getSchema(locations.get(sub)) || ajv.compile(sub);
      return check(x);
    } catch {
      return false;
    }
  };
  function charge(sub, x, root, depth = 0, uri = base, scopes = [base]) {
    if (++budget.used > l.schemaApplications || depth > l.nesting * 4)
      fail("RESOURCE", "validate", "schema application budget");
    const evaluated = new Set();
    const merge = (keys) => {
      for (const key of keys) evaluated.add(key);
    };
    if (typeof sub !== "object" || sub === null) return evaluated;
    if (sub.$id) {
      uri = new URL(sub.$id, uri).href.replace(/#$/, "");
      if (scopes.at(-1) !== uri) scopes = [...scopes, uri];
    }
    const visit = (s, y) => charge(s, y, root, depth + 1, uri, scopes);
    for (const keyword of ["$ref", "$dynamicRef"]) {
      if (!Object.hasOwn(sub, keyword)) continue;
      const ref = sub[keyword];
      let [target, r, u] = resolveRef(ref, root, uri);
      if (keyword === "$dynamicRef") {
        const fragment = new URL(ref, uri).hash;
        if (dynamicAnchors.has(u + fragment)) {
          for (const scope of scopes) {
            const candidate = dynamicAnchors.get(scope + fragment);
            if (candidate) {
              target = candidate;
              u = scope;
              r = resources.get(scope) || r;
              break;
            }
          }
        }
      }
      if (target !== null && target !== undefined)
        merge(
          charge(
            target,
            x,
            r,
            depth + 1,
            u,
            scopes.includes(u) ? scopes : [...scopes, u],
          ),
        );
    }
    for (const k of ["allOf", "anyOf", "oneOf"])
      for (const s of sub[k] || []) {
        const keys = visit(s, x);
        if (matches(s, x)) merge(keys);
      }
    if (Object.hasOwn(sub, "not")) visit(sub.not, x);
    if (Object.hasOwn(sub, "if")) {
      const conditionKeys = visit(sub.if, x);
      const branch = matches(sub.if, x) ? "then" : "else";
      if (branch === "then") {
        // The successful condition also contributes annotations.
        merge(conditionKeys);
      }
      if (Object.hasOwn(sub, branch)) merge(visit(sub[branch], x));
    }
    if (Array.isArray(x)) {
      const prefix = sub.prefixItems || [];
      prefix.forEach((s, i) => {
        if (i < x.length) {
          visit(s, x[i]);
          evaluated.add(i);
        }
      });
      if (Object.hasOwn(sub, "items"))
        for (let i = prefix.length; i < x.length; i++) {
          visit(sub.items, x[i]);
          evaluated.add(i);
        }
      if (Object.hasOwn(sub, "contains"))
        x.forEach((y, i) => {
          visit(sub.contains, y);
          if (matches(sub.contains, y)) evaluated.add(i);
        });
      if (Object.hasOwn(sub, "unevaluatedItems"))
        x.forEach((y, i) => {
          if (!evaluated.has(i)) {
            visit(sub.unevaluatedItems, y);
            evaluated.add(i);
          }
        });
    } else if (x !== null && typeof x === "object") {
      const props = sub.properties || {},
        patterns = sub.patternProperties || {};
      for (const [k, y] of Object.entries(x)) {
        let matched = false;
        if (Object.hasOwn(props, k)) {
          matched = true;
          visit(props[k], y);
          evaluated.add(k);
        }
        for (const [p, s] of Object.entries(patterns))
          if (new RegExp(p, "u").test(k)) {
            matched = true;
            visit(s, y);
            evaluated.add(k);
          }
        if (!matched && Object.hasOwn(sub, "additionalProperties")) {
          visit(sub.additionalProperties, y);
          evaluated.add(k);
        }
        if (Object.hasOwn(sub, "propertyNames")) visit(sub.propertyNames, k);
      }
      for (const [k, s] of Object.entries(sub.dependentSchemas || {}))
        if (Object.hasOwn(x, k)) merge(visit(s, x));
      if (Object.hasOwn(sub, "unevaluatedProperties"))
        for (const [k, y] of Object.entries(x))
          if (!evaluated.has(k)) {
            visit(sub.unevaluatedProperties, y);
            evaluated.add(k);
          }
    }
    return evaluated;
  }
  charge(s, data, s);
  if (validate(data)) return [];
  const ds = [];
  for (const e of validate.errors || []) {
    if (["anyOf", "oneOf", "if"].includes(e.keyword)) continue;
    const path = e.instancePath
      .split("/")
      .slice(1)
      .map((x) => x.replaceAll("~1", "/").replaceAll("~0", "~"));
    if (e.keyword === "required") path.push(e.params.missingProperty);
    let p = [],
      cur = data;
    for (const x of path) {
      p = Array.isArray(cur)
        ? [...p, { kind: "index", index: Number(x) }]
        : pathName(p, "property", ["", x]);
      cur = cur?.[x];
    }
    ds.push(
      new KivoError(
        "KIVO_VALIDATION",
        "validate",
        "constraint failed: " + e.keyword,
        p,
        null,
        null,
        e.keyword,
      ),
    );
  }
  return ds;
}
export function validate(
  v,
  declared = [],
  {
    associations = [],
    limits = {},
    resolver = null,
    identity = "<input>",
    mapping = null,
  } = {},
) {
  const l = limitsWith(limits),
    all = [...declared],
    ds = [],
    budget = { used: 0 };
  validateValue(v, l);
  if (resolver) {
    const original = resolver,
      requests = new Map(),
      snapshots = new Map();
    resolver = (from, path, kind) => {
      const key = JSON.stringify([from, path, kind]);
      if (!requests.has(key)) {
        const [id, content] = original(from, path, kind);
        const snapshot = JSON.stringify([id, kind]);
        if (!snapshots.has(snapshot))
          snapshots.set(
            snapshot,
            typeof content === "string" ? content : Buffer.from(content),
          );
        requests.set(key, [id, snapshot]);
      }
      const [id, snapshot] = requests.get(key);
      return [id, snapshots.get(snapshot)];
    };
  }
  for (const a of associations) {
    if (a.format === "kivo" && Object.hasOwn(a, "inline"))
      all.push(["kivo", read(a.inline, { limits: l, resolver, identity })[0]]);
    else if (Object.hasOwn(a, "inline")) all.push(["json-inline", a.inline]);
    else all.push([a.format + "-resource", a.resource]);
  }
  for (let [kind, s] of all) {
    let id = "inline.json";
    if (["external", "kivo-resource", "json-resource"].includes(kind)) {
      if (!resolver) fail("AUTHORITY", "schema", "schema access denied");
      let content;
      try {
        [id, content] = resolver(identity, s, "schema");
      } catch (e) {
        fail(
          e?.code === "DENIED" ? "AUTHORITY" : "IMPORT",
          "schema",
          "schema unavailable",
        );
      }
      if (
        kind === "kivo-resource" ||
        (kind === "external" && s.endsWith(".kivo"))
      ) {
        s = read(content, { limits: l, resolver, identity: id })[0];
        kind = "kivo";
      } else {
        kind = "json-inline";
        s = content;
      }
    }
    if (kind === "kivo") ds.push(...nativeValidate(v, s, l));
    else if (kind === "json-inline") {
      if (mapping !== "json-compatible")
        fail("REPRESENTATION", "validate", "explicit JSON mapping required");
      ds.push(...jsonValidate(v, s, l, resolver, id, budget));
    } else bad("unsupported schema format");
  }
  return ds.sort(comparePath);
}
