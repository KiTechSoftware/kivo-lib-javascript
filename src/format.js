import { parse } from "./resolve.js";
import { limitsWith, fail } from "./syntax.js";
export function formatSource(source, mode = "standard", limits = {}) {
  if (!["standard", "inline", "compact"].includes(mode))
    throw new RangeError("unknown format mode");
  const l = limitsWith(limits),
    [, ts] = parse(source, l),
    data = Buffer.from(source);
  const open = (k) => ["{", "[", "("].includes(k),
    close = (k) => ["}", "]", ")"].includes(k);
  const line = (t) => t.kind === "comment" && /^(\/\/|#)/.test(t.raw);
  const sig = ts
    .map((t, i) => [i, t])
    .filter(([, t]) => !["nl", "eof", "comment", ",", ";"].includes(t.kind));
  const selector = new Set(),
    multi = new Map();
  let path = false;
  sig.forEach(([, t], j) => {
    if (j && sig[j - 1][1].end !== t.start) path = false;
    if (["$", "..."].includes(t.kind)) {
      path = true;
      return;
    }
    if (path) {
      if (t.kind === "[") selector.add(j);
      else if (!["]", ".", "@", ":", "id", "str", "num"].includes(t.kind))
        path = false;
    }
  });
  const opens = [];
  sig.forEach(([i, t], j) => {
    if (open(t.kind)) opens.push(j);
    else if (close(t.kind) && opens.length) {
      const k = opens.pop(),
        inner = ts.slice(sig[k][0] + 1, i);
      multi.set(
        k,
        !selector.has(k) &&
          (mode === "standard" ||
            (mode === "inline" &&
              inner.some(
                (x) =>
                  x.kind === "multi" ||
                  line(x) ||
                  (x.kind === "comment" && x.raw.includes("\n")),
              ))),
      );
    }
  });
  const out = [],
    stack = [];
  const nl = (d, n) => out.push("\n".repeat(n) + "    ".repeat(d));
  function comments(start, end, first, last, d, force) {
    let cursor = start,
      wrote = false;
    for (const c of ts.slice(first, last)) {
      if (c.kind !== "comment") continue;
      const gap = data.subarray(cursor, c.start).toString(),
        lines = (gap.match(/\n/g) || []).length;
      if (lines) {
        if (cursor !== start || out.length) nl(d, lines);
      } else if (out.length && (gap || mode !== "compact")) out.push(" ");
      out.push(c.raw);
      cursor = c.end;
      wrote = true;
    }
    if (!wrote) return;
    const lines = (data.subarray(cursor, end).toString().match(/\n/g) || [])
      .length;
    if (lines || force) nl(d, lines || 1);
    else if (end < data.length) out.push(" ");
  }
  if (!sig.length) comments(0, data.length, 0, ts.length, 0, false);
  else {
    comments(0, sig[0][1].start, 0, sig[0][0], 0, false);
    sig.forEach(([i, t], j) => {
      if (j) {
        const [pi, p] = sig[j - 1],
          gap = ts.slice(pi + 1, i),
          boundary = gap.some((x) => ["nl", ",", ";"].includes(x.kind)),
          has = gap.some((x) => x.kind === "comment");
        const depth = stack.length - Number(close(t.kind) && !!stack.length),
          m = !!stack.at(-1),
          items = !open(p.kind) && !close(t.kind);
        if (has) {
          if (boundary && items) {
            if (stack.length) out.push(",");
            else if (mode === "compact" && !gap.some(line)) out.push(";");
          }
          comments(
            p.end,
            t.start,
            pi + 1,
            i,
            depth,
            (m && (open(p.kind) || close(t.kind) || boundary)) ||
              (!stack.length && boundary && mode !== "compact"),
          );
        } else if (close(t.kind)) {
          if (!open(p.kind) && m) nl(depth, 1);
        } else if (open(p.kind)) {
          if (m) nl(depth, 1);
        } else if (boundary) {
          if (!depth) {
            if (mode === "compact") out.push(";");
            else nl(0, 1);
          } else if (m) {
            out.push(",");
            nl(depth, 1);
          } else out.push(mode === "compact" ? "," : ", ");
        } else {
          let space = true;
          if (t.kind === "[" && selector.has(j)) space = false;
          else if (
            ["=", ":="].includes(t.kind) ||
            ["=", ":="].includes(p.kind) ||
            ["(", "{", "["].includes(t.kind)
          )
            space = mode !== "compact";
          else if (
            [":", "."].includes(t.kind) ||
            [":", ".", "@", "$", "..."].includes(p.kind)
          )
            space = false;
          if (space) out.push(" ");
        }
      }
      if (close(t.kind) && stack.length) stack.pop();
      out.push(t.raw);
      if (open(t.kind)) stack.push(multi.get(j) || false);
    });
    const [i, t] = sig.at(-1);
    comments(t.end, data.length, i + 1, ts.length, 0, false);
  }
  let result = out.join("");
  if (!result.endsWith("\n")) result += "\n";
  if (Buffer.byteLength(result) > l.expansionBytes)
    fail("RESOURCE", "format", "output budget");
  return result;
}
