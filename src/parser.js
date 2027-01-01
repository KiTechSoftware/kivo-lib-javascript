import { fail } from "./syntax.js";
export class Parser {
  constructor(tokens, limits) {
    this.ts = tokens.filter((t) => t.kind !== "comment");
    this.limits = limits;
    this.i = this.depth = 0;
  }
  peek(n = 0) {
    return this.ts[Math.min(this.i + n, this.ts.length - 1)];
  }
  take() {
    const t = this.peek();
    if (t.kind !== "eof") this.i++;
    return t;
  }
  is(k) {
    return this.peek().kind === k;
  }
  word(w, n = 0) {
    const t = this.peek(n);
    return t.kind === "id" && t.text === w;
  }
  accept(k) {
    if (this.is(k)) {
      this.take();
      return true;
    }
    return false;
  }
  need(k) {
    if (!this.accept(k)) fail("SYNTAX", "parse", "expected " + k, this.peek());
  }
  enter() {
    if (++this.depth > this.limits.nesting)
      fail("RESOURCE", "parse", "nesting limit", this.peek());
  }
  lines() {
    while (this.accept("nl")) {}
  }
  boundary(p) {
    let found = false;
    while (this.accept("nl")) found = true;
    if (p.includes(this.peek().kind) && this.peek().kind.length === 1) {
      this.take();
      this.lines();
      found = true;
    }
    if (!found) fail("SYNTAX", "parse", "expected separator", this.peek());
  }
  name() {
    const t = this.take();
    if (!["id", "str"].includes(t.kind))
      fail("SYNTAX", "parse", "expected name", t);
    if (t.kind === "id" && this.accept(":")) {
      const u = this.take();
      if (!["id", "str"].includes(u.kind))
        fail("SYNTAX", "parse", "expected qualified name", u);
      return [t.text, u.text];
    }
    return ["", t.text];
  }
  reference(start) {
    const t = this.take();
    if (t.kind !== "id" || t.start !== start.end)
      fail("SYNTAX", "parse", "reference must be contiguous", t);
    let alias = "",
      name = t.text,
      end = t.end;
    const steps = [];
    if (this.is(":") && this.peek().start === end) {
      this.take();
      const u = this.take();
      if (u.kind !== "id" || u.start !== end + 1)
        fail("SYNTAX", "parse", "invalid imported reference", u);
      alias = name;
      name = u.text;
      end = u.end;
    }
    while (this.peek().start === end && [".", "["].includes(this.peek().kind)) {
      const p = this.take(),
        attr = this.accept("@"),
        u = this.take();
      if (p.kind === ".") {
        if (u.kind !== "id") fail("SYNTAX", "parse", "invalid selector", u);
        let n = ["", u.text];
        end = u.end;
        if (this.is(":") && this.peek().start === end) {
          this.take();
          const v = this.take();
          if (!["id", "str"].includes(v.kind) || v.start !== end + 1)
            fail("SYNTAX", "parse", "invalid selector", v);
          n = [u.text, v.text];
          end = v.end;
        }
        steps.push([attr ? "attribute" : "property", n]);
      } else {
        if (u.start !== p.end + Number(attr))
          fail("SYNTAX", "parse", "selector must be contiguous", u);
        if (u.kind === "str")
          steps.push([attr ? "attribute" : "property", ["", u.text]]);
        else if (
          !attr &&
          u.kind === "num" &&
          /^(0|[1-9][0-9]*)$/.test(u.raw) &&
          Number.isSafeInteger(Number(u.raw))
        )
          steps.push(["index", Number(u.raw)]);
        else fail("SYNTAX", "parse", "invalid selector", u);
        const close = this.take();
        if (close.kind !== "]" || close.start !== u.end)
          fail("SYNTAX", "parse", "invalid selector closing", close);
        end = close.end;
      }
    }
    return [alias, name, steps];
  }
  attrs() {
    this.need("(");
    this.enter();
    try {
      this.lines();
      const out = [];
      while (!this.is(")")) {
        this.need("@");
        const n = this.name(),
          a = this.is("(") ? this.attrs() : [];
        this.need("=");
        const v = this.value();
        v.attrs = [...a, ...v.attrs];
        out.push([n, v]);
        if (!this.is(")")) this.boundary(",");
      }
      if (!out.length) fail("SYNTAX", "parse", "empty attributes", this.peek());
      this.take();
      return out;
    } finally {
      this.depth--;
    }
  }
  namedAhead() {
    let i = 0;
    if (!["id", "str"].includes(this.peek(i).kind)) return false;
    i++;
    if (this.peek(i).kind === ":") {
      i++;
      if (!["id", "str"].includes(this.peek(i).kind)) return false;
      i++;
    }
    if (this.peek(i).kind === "(") {
      let d = 0;
      while (this.peek(i).kind !== "eof") {
        const k = this.peek(i++).kind;
        d += Number(k === "(") - Number(k === ")");
        if (!d) break;
      }
    }
    return ["=", ":=", "{"].includes(this.peek(i).kind);
  }
  selective() {
    if (this.peek(1).kind !== "{") return false;
    let i = 1,
      d = 0;
    while (this.peek(i).kind !== "eof") {
      const k = this.peek(i++).kind;
      d += Number(k === "{") - Number(k === "}");
      if (!d) return this.word("from", i);
    }
    return false;
  }
  value() {
    const attrs = this.is("(") ? this.attrs() : [],
      t = this.peek();
    let kind, value;
    if (this.accept("{")) {
      this.enter();
      try {
        value = this.statements("}", false);
        this.need("}");
      } finally {
        this.depth--;
      }
      kind = "object";
    } else if (this.accept("[")) {
      this.enter();
      try {
        this.lines();
        value = [];
        while (!this.is("]")) {
          if (this.is("...")) {
            const p = this.take();
            value.push(["spread", this.reference(p)]);
          } else if (this.namedAhead()) {
            const n = this.name(),
              a = this.is("(") ? this.attrs() : [];
            if (this.is(":="))
              fail(
                "SYNTAX",
                "parse",
                "override requires an object member",
                this.peek(),
              );
            this.accept("=");
            const v = this.value();
            v.attrs = [...a, ...v.attrs];
            value.push([n, v]);
          } else value.push([null, this.value()]);
          if (!this.is("]")) this.boundary(",");
        }
        this.take();
      } finally {
        this.depth--;
      }
      kind = "array";
    } else if (this.accept("$")) {
      kind = "ref";
      value = this.reference(t);
    } else if (
      ["str", "multi", "num"].includes(t.kind) ||
      (t.kind === "id" && ["true", "false", "null"].includes(t.text))
    ) {
      this.take();
      kind = "scalar";
      value = [t.kind, t.text];
    } else fail("SYNTAX", "parse", "expected value", t);
    return { kind, value, attrs, token: t };
  }
  statements(end = "eof", root = true) {
    const out = [];
    this.lines();
    while (!this.is(end)) {
      let t = this.peek(),
        pub = false,
        kind,
        data;
      if (
        this.word("pub") &&
        root &&
        (this.word("define", 1) || this.word("import", 1))
      ) {
        this.take();
        pub = true;
        if (this.word("import") && !this.selective())
          fail(
            "SYNTAX",
            "parse",
            "only selective imports may be re-exported",
            t,
          );
      }
      t = this.peek();
      const next = this.peek(1);
      if (t.kind === "eof") fail("SYNTAX", "parse", "unexpected end", t);
      if (this.word("define") && next.kind === "id") {
        this.take();
        const n = this.take().text;
        if (!this.accept("=") && !this.is("{"))
          fail("SYNTAX", "parse", "expected definition value", this.peek());
        kind = "define";
        data = [n, this.value(), pub];
      } else if (this.word("namespace") && next.kind === "id") {
        this.take();
        const n = this.take().text;
        this.need("=");
        const u = this.take();
        if (u.kind !== "str") fail("SYNTAX", "parse", "expected URI string", u);
        kind = "namespace";
        data = [n, u.text];
      } else if (
        this.word("import") &&
        (next.kind === "str" || this.selective())
      ) {
        this.take();
        const names = [];
        let alias = "";
        if (this.accept("{")) {
          while (true) {
            const u = this.take();
            if (u.kind !== "id")
              fail("SYNTAX", "parse", "expected imported name", u);
            names.push(u.text);
            if (!this.accept(",")) break;
          }
          this.need("}");
          if (!this.word("from"))
            fail("SYNTAX", "parse", "expected from", this.peek());
          this.take();
        }
        const u = this.take();
        if (u.kind !== "str")
          fail("SYNTAX", "parse", "expected import path", u);
        if (!names.length) {
          if (!this.word("as"))
            fail("SYNTAX", "parse", "expected alias", this.peek());
          this.take();
          const a = this.take();
          if (a.kind !== "id") fail("SYNTAX", "parse", "expected alias", a);
          alias = a.text;
        }
        kind = "import";
        data = [u.text, alias, names, pub];
      } else if (
        root &&
        this.word("schema") &&
        ["{", "str"].includes(next.kind)
      ) {
        this.take();
        kind = "schema";
        data = this.is("str") ? this.take().text : this.value();
      } else if (this.accept("...")) {
        kind = "spread";
        data = this.reference(t);
      } else if (!root && this.accept("@")) {
        const n = this.name(),
          a = this.is("(") ? this.attrs() : [];
        this.need("=");
        const v = this.value();
        v.attrs = [...a, ...v.attrs];
        kind = "attribute";
        data = [n, v];
      } else if (this.word("override") && ["id", "str"].includes(next.kind)) {
        this.take();
        const n = this.name();
        this.need("=");
        kind = "override";
        data = [n, this.value()];
      } else if (this.namedAhead()) {
        const n = this.name(),
          a = this.is("(") ? this.attrs() : [];
        const replace = this.is(":=");
        if (replace && a.length)
          fail(
            "SYNTAX",
            "parse",
            "override cannot have header attributes",
            this.peek(),
          );
        if (replace) this.take();
        else this.accept("=");
        const v = this.value();
        v.attrs = [...a, ...v.attrs];
        kind = replace ? "override" : "property";
        data = [n, v];
      } else if (
        root &&
        out.every(([k]) => !["property", "spread", "override"].includes(k))
      ) {
        kind = "root";
        data = this.value();
      } else fail("SYNTAX", "parse", "expected declaration", t);
      out.push([kind, data, t]);
      if (kind === "root") {
        this.lines();
        if (!this.is(end))
          fail("SYNTAX", "parse", "unexpected root content", this.peek());
        break;
      }
      if (!this.is(end)) this.boundary(root ? ";" : ",;");
    }
    return out;
  }
}
