import {
  read,
  canonical,
  validate,
  formatSource,
  nameKey,
  isKind,
  type Resolver,
  type Limits,
} from "../src/index.js";

const resolver: Resolver = (_from, path, _kind) => [
  path,
  "pub define port = 8080",
];
const limits: Partial<Limits> = { visits: 1000 };
const [root, schemas] = read('import "defaults" as d\nport = $d:port', {
  resolver,
  limits,
});
const text: string = canonical(root, limits);
const diagnostics = validate(root, schemas, { limits });
root.data;
if (isKind(root, "object")) root.data.get(nameKey(["", "port"]));
nameKey(["", "port"]);
formatSource(text, "inline", limits);
diagnostics.forEach((d) => d.diagnostic());
