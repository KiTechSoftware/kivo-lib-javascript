import { fail } from "./syntax.js";
const meta = "\\.[](){}?*+|^$-";
export class Pattern {
  constructor(source, l) {
    this.s = Array.from(source);
    this.i = 0;
    this.l = l;
    if (this.s.length > l.patternLength)
      fail("RESOURCE", "schema", "pattern length exceeded");
    this.root = this.s.length ? this.expression(0) : ["seq", []];
    if (this.i !== this.s.length) this.bad();
  }
  bad() {
    fail("SCHEMA", "schema", "invalid portable pattern");
  }
  peek() {
    return this.s[this.i] || "";
  }
  take() {
    const c = this.peek();
    if (!c) this.bad();
    this.i++;
    return c;
  }
  literal() {
    let c = this.take();
    if (c === "\\") {
      c = this.take();
      if (!meta.includes(c)) this.bad();
    }
    return c;
  }
  integer() {
    const start = this.i;
    while (this.peek() && /^[0-9]$/.test(this.peek())) this.i++;
    if (start === this.i) this.bad();
    const n = Number(this.s.slice(start, this.i).join(""));
    if (!Number.isSafeInteger(n) || n > this.l.patternRepetition)
      fail("RESOURCE", "schema", "pattern repetition exceeded");
    return n;
  }
  expression(depth) {
    if (depth > this.l.nesting)
      fail("RESOURCE", "schema", "pattern nesting exceeded");
    const branches = [];
    while (true) {
      const seq = [];
      while (this.peek() && !")|".includes(this.peek())) {
        const c = this.peek();
        let node;
        if (c === "(") {
          this.take();
          node = this.expression(depth + 1);
          if (this.take() !== ")") this.bad();
        } else if (c === "[") {
          this.take();
          const neg = this.peek() === "^";
          if (neg) this.take();
          const ranges = [];
          while (this.peek() && this.peek() !== "]") {
            if (this.peek() === "-") this.bad();
            const a = this.literal();
            let b = a;
            if (this.peek() === "-") {
              this.take();
              if (!this.peek() || ["]", "-"].includes(this.peek())) this.bad();
              b = this.literal();
              if (b.codePointAt(0) < a.codePointAt(0)) this.bad();
            }
            ranges.push([a.codePointAt(0), b.codePointAt(0)]);
          }
          if (!ranges.length || this.take() !== "]") this.bad();
          node = ["class", neg, ranges];
        } else if (c === ".") {
          this.take();
          node = ["any"];
        } else if (c === "^" || c === "$") node = ["anchor", this.take()];
        else {
          if (c !== "\\" && meta.includes(c)) this.bad();
          node = ["literal", this.literal()];
        }
        const q = this.peek();
        if (q && "?*+{".includes(q)) {
          if (node[0] === "anchor") this.bad();
          this.take();
          let lo = q === "+" ? 1 : 0,
            hi = q === "?" ? 1 : null;
          if (q === "{") {
            lo = this.integer();
            hi = lo;
            if (this.peek() === ",") {
              this.take();
              hi = this.peek() === "}" ? null : this.integer();
            }
            if (this.take() !== "}" || (hi !== null && hi < lo)) this.bad();
          }
          node = ["repeat", node, lo, hi];
        }
        seq.push(node);
      }
      if (!seq.length) this.bad();
      branches.push(["seq", seq]);
      if (this.peek() !== "|") break;
      this.take();
    }
    return branches.length === 1 ? branches[0] : ["alt", branches];
  }
  search(source) {
    const s = Array.from(source),
      code = [["match"]];
    let calls = 0;
    const overflow = Symbol();
    function emit(op) {
      if (code.length >= 8192) throw overflow;
      code.push(op);
      return code.length - 1;
    }
    function compile(node, end) {
      if (++calls > 32768) throw overflow;
      switch (node[0]) {
        case "seq":
          for (const sub of [...node[1]].reverse()) end = compile(sub, end);
          return end;
        case "alt": {
          const starts = node[1].map((sub) => compile(sub, end));
          let start = starts.pop();
          for (const other of starts.reverse())
            start = emit(["split", other, start]);
          return start;
        }
        case "repeat": {
          const [, sub, lo, hi] = node;
          if (hi === null) {
            const loop = emit(["pending"]);
            code[loop] = ["split", compile(sub, loop), end];
            end = loop;
          } else
            for (let i = lo; i < hi; i++)
              end = emit(["split", compile(sub, end), end]);
          for (let i = 0; i < lo; i++) end = compile(sub, end);
          return end;
        }
        default:
          return emit(["test", node, end]);
      }
    }
    let start;
    try {
      start = compile(this.root, 0);
    } catch (e) {
      if (e === overflow) return this.searchPositions(source);
      throw e;
    }
    function closure(seeds, pos) {
      const seen = new Set(),
        pending = [...seeds];
      while (pending.length) {
        const i = pending.pop();
        if (seen.has(i)) continue;
        seen.add(i);
        const op = code[i];
        if (op[0] === "split") pending.push(op[1], op[2]);
        else if (
          op[0] === "test" &&
          op[1][0] === "anchor" &&
          pos === (op[1][1] === "^" ? 0 : s.length)
        )
          pending.push(op[2]);
      }
      return seen;
    }
    let active = new Set();
    for (let pos = 0; pos <= s.length; pos++) {
      active.add(start);
      active = closure(active, pos);
      if (active.has(0)) return true;
      if (pos === s.length) break;
      const next = new Set(),
        c = s[pos],
        cp = c.codePointAt(0);
      for (const i of active) {
        const op = code[i];
        if (op[0] !== "test") continue;
        const n = op[1];
        if (
          (n[0] === "literal" && c === n[1]) ||
          (n[0] === "any" && c !== "\n") ||
          (n[0] === "class" &&
            n[2].some(([a, b]) => a <= cp && cp <= b) !== n[1])
        )
          next.add(op[2]);
      }
      active = next;
    }
    return false;
  }
  searchPositions(source) {
    const s = Array.from(source),
      memo = new Map();
    function union(out, values) {
      for (const v of values) out.add(v);
      return out;
    }
    function ends(n, p) {
      let m = memo.get(n);
      if (!m) {
        m = new Map();
        memo.set(n, m);
      }
      if (m.has(p)) return m.get(p);
      let out = new Set();
      switch (n[0]) {
        case "literal":
          if (s[p] === n[1]) out.add(p + 1);
          break;
        case "any":
          if (p < s.length && s[p] !== "\n") out.add(p + 1);
          break;
        case "anchor":
          if (p === (n[1] === "^" ? 0 : s.length)) out.add(p);
          break;
        case "class":
          if (
            p < s.length &&
            n[2].some(
              ([a, b]) => a <= s[p].codePointAt(0) && s[p].codePointAt(0) <= b,
            ) !== n[1]
          )
            out.add(p + 1);
          break;
        case "alt":
          for (const a of n[1]) union(out, ends(a, p));
          break;
        case "seq": {
          let ps = new Set([p]);
          for (const a of n[1]) {
            const next = new Set();
            for (const i of ps) union(next, ends(a, i));
            ps = next;
            if (!ps.size) break;
          }
          out = ps;
          break;
        }
        case "repeat": {
          let ps = new Set([p]),
            count = 0;
          if (n[2] === 0) out.add(p);
          while (ps.size && (n[3] === null || count < n[3])) {
            const next = new Set();
            for (const i of ps) union(next, ends(n[1], i));
            count++;
            if (count >= n[2]) union(out, next);
            if (next.size === ps.size && [...next].every((i) => ps.has(i))) {
              if (count < n[2]) union(out, next);
              break;
            }
            ps = next;
          }
          break;
        }
      }
      m.set(p, out);
      return out;
    }
    for (let p = 0; p <= s.length; p++)
      if (ends(this.root, p).size) return true;
    return false;
  }
}
