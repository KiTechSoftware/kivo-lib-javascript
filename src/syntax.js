import { readFileSync } from "node:fs";
const ranges = JSON.parse(
  readFileSync(new URL("./xid-ranges.json", import.meta.url), "utf8"),
);
function inRange(c, key) {
  const n = c.codePointAt(0),
    r = ranges[key];
  let lo = 0,
    hi = r.length;
  while (lo < hi) {
    const m = (lo + hi) >>> 1;
    if (r[m][1] < n) lo = m + 1;
    else hi = m;
  }
  return lo < r.length && r[lo][0] <= n;
}
export const idStart = (c) => c === "_" || inRange(c, "XID_Start");
export const idContinue = (c) =>
  c === "_" || c === "-" || inRange(c, "XID_Continue");
export class KivoError extends Error {
  constructor(
    code,
    phase,
    message,
    path = [],
    source = null,
    span = null,
    constraint = null,
  ) {
    super(message);
    Object.assign(this, { code, phase, path, source, span, constraint });
  }
  diagnostic() {
    const d = {
      code: this.code,
      phase: this.phase,
      path: this.path,
      message: this.message,
    };
    for (const k of ["source", "span", "constraint"])
      if (this[k] != null) d[k] = this[k];
    return d;
  }
}
export function fail(code, phase, msg, t = null) {
  throw new KivoError(
    "KIVO_" + code,
    phase,
    msg,
    [],
    t ? "<input>" : null,
    t ? { start: t.start, end: t.end } : null,
  );
}
export const defaults = Object.freeze({
  sourceBytes: 1048576,
  nesting: 128,
  tokens: 100000,
  visits: 100000,
  expansionBytes: 8388608,
  numericDigits: 4096,
  decimalExponent: 10000,
  commentDepth: 64,
  importedDocuments: 256,
  importDepth: 32,
  aggregateBytes: 8388608,
  aggregateTokens: 800000,
  patternLength: 4096,
  patternRepetition: 1000,
  patternWork: 1000000,
  schemaApplications: 100000,
});
export function limitsWith(overrides = {}) {
  for (const key of Object.keys(overrides)) {
    if (!Object.hasOwn(defaults, key))
      throw new RangeError("unknown limit " + key);
  }
  const l = { ...defaults, ...overrides },
    max = [
      16777216, 128, 1000000, 1000000, 67108864, 4096, 10000, 256, 1024, 64,
      134217728, 8000000, 16384, 1000, 100000000, 1000000,
    ];
  Object.keys(defaults).forEach((k, i) => {
    if (!Number.isSafeInteger(l[k]) || l[k] < 1 || l[k] > max[i])
      throw new RangeError("invalid limit " + k);
  });
  return l;
}
const numberRE =
  /^[+-]?(?:0[xX][0-9a-fA-F](?:_?[0-9a-fA-F])*|0[bB][01](?:_?[01])*|0[oO][0-7](?:_?[0-7])*|(?:0|[1-9](?:_?[0-9])*)(?:\.[0-9](?:_?[0-9])*)?(?:[eE][+-]?[0-9](?:_?[0-9])*)?)$/;
function checkNumber(s, l, t) {
  if (!numberRE.test(s)) fail("SYNTAX", "lex", "invalid number", t);
  s = s.replaceAll("_", "").replace(/^[+-]/, "").toLowerCase();
  let n;
  if (/^0[xob]/.test(s)) n = s.length - 2;
  else {
    n = (s.match(/[0-9]/g) || []).length;
    const e = s.split("e")[1];
    if (e && Math.abs(Number(e)) > l.decimalExponent)
      fail("RESOURCE", "lex", "exponent limit", t);
  }
  if (n > l.numericDigits) fail("RESOURCE", "lex", "digit limit", t);
}
export function scan(input, l = defaults) {
  let s;
  try {
    s =
      typeof input === "string"
        ? input
        : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
            input,
          );
    if (!s.isWellFormed())
      fail("SYNTAX", "lex", "invalid scalar", {
        start: 0,
        end: Buffer.byteLength(s),
      });
  } catch (e) {
    if (e instanceof KivoError) throw e;
    fail("SYNTAX", "lex", "invalid UTF-8", { start: 0, end: input.length });
  }
  const bytes = Buffer.byteLength(s);
  if (bytes > l.sourceBytes) fail("RESOURCE", "lex", "source limit exceeded");
  const cs = Array.from(s),
    off = [0];
  for (const c of cs) off.push(off.at(-1) + Buffer.byteLength(c));
  const out = [];
  let i = cs[0] === "\ufeff" ? 1 : 0,
    count = 0;
  const at = (a, b) => ({ start: off[a], end: off[b] });
  const starts = (str, p = i) => cs.slice(p, p + str.length).join("") === str;
  function add(kind, a, b, text = "") {
    const t = { kind, raw: cs.slice(a, b).join(""), text, ...at(a, b) };
    if (!["nl", "comment", "eof"].includes(kind) && ++count > l.tokens)
      fail("RESOURCE", "lex", "token limit", t);
    out.push(t);
  }
  function err(a, b, msg) {
    fail("SYNTAX", "lex", msg, at(a, b));
  }
  while (i < cs.length) {
    const a = i,
      c = cs[i];
    if (c === " " || c === "\t") i++;
    else if (c === "\n" || starts("\r\n")) {
      i += c === "\r" ? 2 : 1;
      add("nl", a, i);
    } else if (c === "#" || starts("//")) {
      while (i < cs.length && !["\r", "\n"].includes(cs[i])) i++;
      add("comment", a, i);
    } else if (starts("/*")) {
      i += 2;
      let d = 1;
      while (i < cs.length && d) {
        if (starts("/*")) {
          d++;
          i += 2;
          if (d > l.commentDepth)
            fail("RESOURCE", "lex", "comment depth", at(a, i));
        } else if (starts("*/")) {
          d--;
          i += 2;
        } else i++;
      }
      if (d) err(a, i, "unclosed comment");
      add("comment", a, i);
    } else if (c === '"' || c === "'") {
      const delim = starts(c.repeat(3)) ? c.repeat(3) : c;
      i += delim.length;
      let text = "";
      while (i < cs.length && !starts(delim)) {
        let x = cs[i++];
        if (delim.length === 1 && x.codePointAt(0) < 32)
          err(i - 1, i, "control in string");
        if (c === '"' && x === "\\") {
          if (i === cs.length) break;
          const e = cs[i++],
            esc = {
              '"': '"',
              "\\": "\\",
              "/": "/",
              b: "\b",
              f: "\f",
              n: "\n",
              r: "\r",
              t: "\t",
            };
          if (Object.hasOwn(esc, e)) x = esc[e];
          else if (e === "u") {
            const h = cs.slice(i, i + 4).join("");
            if (!/^[0-9a-fA-F]{4}$/.test(h)) err(a, i, "invalid escape");
            let u = parseInt(h, 16);
            i += 4;
            if (u >= 0xd800 && u <= 0xdbff) {
              const h2 = cs.slice(i + 2, i + 6).join("");
              if (
                !starts("\\u") ||
                !/^[0-9a-fA-F]{4}$/.test(h2) ||
                parseInt(h2, 16) < 0xdc00 ||
                parseInt(h2, 16) > 0xdfff
              )
                err(a, i, "unpaired surrogate");
              u = 0x10000 + ((u - 0xd800) << 10) + parseInt(h2, 16) - 0xdc00;
              i += 6;
            } else if (u >= 0xdc00 && u <= 0xdfff)
              err(a, i, "unpaired surrogate");
            x = String.fromCodePoint(u);
          } else err(i - 2, i, "invalid escape");
        }
        text += x;
      }
      if (i === cs.length) err(a, i, "unclosed string");
      i += delim.length;
      add(delim.length === 3 ? "multi" : "str", a, i, text);
    } else if (starts(":=")) {
      i += 2;
      add(":=", a, i);
    } else if (starts("...")) {
      i += 3;
      add("...", a, i);
    } else if ("{}[]()=,;@$:.".includes(c)) {
      i++;
      add(c, a, i);
    } else if (idStart(c)) {
      i++;
      while (i < cs.length && idContinue(cs[i])) i++;
      add("id", a, i, cs.slice(a, i).join(""));
    } else if (/[0-9+-]/.test(c)) {
      i++;
      while (i < cs.length && /[a-zA-Z0-9_.+-]/.test(cs[i])) i++;
      const raw = cs.slice(a, i).join("");
      checkNumber(raw, l, at(a, i));
      add("num", a, i, raw);
    } else err(i, i + 1, "unexpected scalar");
  }
  add("eof", i, i);
  return out;
}
