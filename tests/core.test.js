import test from "node:test";
import assert from "node:assert/strict";
import {
  read,
  validate,
  canonical,
  envelope,
  formatSource,
  nameKey,
  KivoError,
  limitsWith,
  Value,
} from "../src/index.js";
import { idStart, idContinue } from "../src/syntax.js";
import { Pattern } from "../src/pattern.js";

test("colon overrides", () => {
  const [value] = read("x = 1\nx := (@tag = true) 2");
  assert.equal(value.data.get(nameKey(["", "x"])).data, "2");
  for (const source of ["x := 2", "a = [x := 2]", "x = 1\nx (@tag = true) := 2"])
    assert.throws(() => read(source), KivoError);
});

test("externally constructed values are bounded before serialization", () => {
  const value = new Value(
    "array",
    Array(10).fill([null, new Value("string", "abcd")]),
  );
  assert.throws(
    () => canonical(value, { expansionBytes: 20 }),
    (e) => e.code === "KIVO_RESOURCE",
  );
});

test("native composition, attributes and namespaced elements", () => {
  const source =
    'namespace n = "urn:example"\ndefine base = { a = 1 }\nserver { ...base\n override a = 2\n n:host (@tag = "x") = "local" }\nlist = [n:item = 1, 2]';
  const [v] = read(source);
  const server = v.data.get(nameKey(["", "server"]));
  assert.equal(server.data.get(nameKey(["", "a"])).data, "2");
  assert.equal(
    server.data
      .get(nameKey(["urn:example", "host"]))
      .attrs.get(nameKey(["", "tag"])).data,
    "x",
  );
  assert.deepEqual(envelope(read(canonical(v))[0]), envelope(v));
});
test("imports require explicit authority and append the suffix", () => {
  assert.throws(
    () => read('import "defaults" as d\nx = $d:a'),
    (e) => e instanceof KivoError && e.code === "KIVO_AUTHORITY",
  );
  const [v] = read('import "defaults.conf" as d\nx = $d:a', {
    resolver: (_, p, k) => {
      assert.equal(p, "defaults.conf.kivo");
      assert.equal(k, "import");
      return [p, "pub define a = 3"];
    },
  });
  assert.equal(v.data.get(nameKey(["", "x"])).data, "3");
});
test("limits, cycles and schema failures are explicit", () => {
  assert.throws(
    () => read("define x = $x\ny = $x"),
    (e) => e.code === "KIVO_CYCLE",
  );
  assert.throws(
    () => read("x = 1", { limits: { tokens: 1 } }),
    (e) => e.code === "KIVO_RESOURCE",
  );
  assert.throws(() => limitsWith({ nesting: 129 }), RangeError);
  assert.throws(() => limitsWith({ unknownLimit: 1 }), RangeError);
  const [v] = read("x = 1");
  const ds = validate(v, [], {
    associations: [
      { format: "kivo", inline: 'properties { x { type = "string" } }' },
    ],
  });
  assert.equal(ds[0].constraint, "type");
});
test("format modes preserve literal spelling and are idempotent", () => {
  const s = 'server { a = 0x10, b = "hello" }';
  for (const mode of ["standard", "inline", "compact"]) {
    const f = formatSource(s, mode);
    assert.equal(formatSource(f, mode), f);
    assert.deepEqual(envelope(read(f)[0]), envelope(read(s)[0]));
  }
});
test("Unicode identifier boundaries", () => {
  for (const c of ["a", "_", "\u00e9", "\u4e2d"]) assert.equal(idStart(c), true);
  assert.equal(idStart("0"), false);
  assert.equal(idContinue("0"), true);
  assert.equal(idContinue("-"), true);
});

test("portable patterns use bounded state matching", () => {
  const l = limitsWith();
  assert.equal(new Pattern("(a+)+$", l).search("a".repeat(10000) + "!"), false);
  assert.equal(new Pattern("^[^a]+$", l).search("ba"), false);
  assert.equal(new Pattern("(ab|c){2,3}", l).search("xxabc"), true);
});
test("JSON Schema budget and external references", () => {
  const [v] = read("x = 1");
  assert.throws(
    () =>
      validate(v, [], {
        associations: [
          { format: "json", inline: '{"anyOf":[true,true,true]}' },
        ],
        mapping: "json-compatible",
        limits: { schemaApplications: 2 },
      }),
    (e) => e.code === "KIVO_RESOURCE",
  );
  const resolver = (from, path) => {
    if (path === "root.json") return ["root.json", '{"$ref":"shared.json"}'];
    if (path === "shared.json" && from === "root.json")
      return ["shared.json", '{"$ref":"leaf.json"}'];
    if (path === "leaf.json" && from === "shared.json")
      return ["leaf.json", '{"type":"object"}'];
    throw Object.assign(new Error("denied"), { code: "DENIED" });
  };
  assert.deepEqual(
    validate(v, [], {
      associations: [{ format: "json", resource: "root.json" }],
      mapping: "json-compatible",
      resolver,
    }),
    [],
  );
});

test("JSON Schema decimal divisibility is exact", () => {
  const [value] = read("x = 0.3");
  assert.deepEqual(
    validate(value, [], {
      associations: [
        { format: "json", inline: '{"properties":{"x":{"multipleOf":0.1}}}' },
      ],
      mapping: "json-compatible",
    }),
    [],
  );
});

test("schema resources are snapshotted per validation", () => {
  const [value] = read("x = 1");
  let calls = 0;
  const association = { format: "json", resource: "schema.json" };
  assert.deepEqual(
    validate(value, [], {
      associations: [association, association],
      mapping: "json-compatible",
      resolver: () => [
        "schema.json",
        ++calls === 1 ? '{"type":"object"}' : "false",
      ],
    }),
    [],
  );
  assert.equal(calls, 1);
});

test("deep reference chains and RFC 3986 namespace identities", () => {
  const source = Array.from(
    { length: 1500 },
    (_, i) => `define a${i} = $a${i + 1}`,
  ).join("\n");
  const [value] = read(source + "\ndefine a1500 = 1\nx = $a0");
  assert.equal(value.data.get(nameKey(["", "x"])).data, "1");
  for (const uri of ["urn:bad%ZZ", "urn:é", "https://[broken]/"]) {
    assert.throws(
      () => read(`namespace p = "${uri}"\np:x = 1`),
      (e) => e.code === "KIVO_NAMESPACE",
    );
  }
  read('namespace p = "https://[::1]/a%20b"\np:x = 1');
});

test("dynamic schema references charge the application budget", () => {
  const [value] = read("x = {}");
  const schema = {
    $dynamicAnchor: "node",
    type: "object",
    properties: { x: { $dynamicRef: "#node" } },
  };
  const options = {
    mapping: "json-compatible",
    associations: [{ format: "json", inline: schema }],
  };
  assert.throws(
    () =>
      validate(value, [], { ...options, limits: { schemaApplications: 2 } }),
    (e) => e.code === "KIVO_RESOURCE",
  );
  assert.deepEqual(
    validate(value, [], { ...options, limits: { schemaApplications: 3 } }),
    [],
  );
});

test("unevaluated schema applications are charged after annotations", () => {
  const [value] = read("x = 1");
  const options = {
    mapping: "json-compatible",
    associations: [{ format: "json", inline: { unevaluatedProperties: true } }],
  };
  assert.throws(
    () =>
      validate(value, [], { ...options, limits: { schemaApplications: 1 } }),
    (e) => e.code === "KIVO_RESOURCE",
  );
  assert.deepEqual(
    validate(value, [], { ...options, limits: { schemaApplications: 2 } }),
    [],
  );
  options.associations[0].inline = {
    anyOf: [{ properties: { x: true } }],
    unevaluatedProperties: false,
  };
  assert.deepEqual(
    validate(value, [], { ...options, limits: { schemaApplications: 3 } }),
    [],
  );
});
