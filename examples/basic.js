import {
  read,
  canonical,
  formatSource,
  validate,
  nameKey,
} from "../src/index.js";

const [value, schemas] = read("server { port = 8080 }");
console.log(
  value.data.get(nameKey(["", "server"])).data.get(nameKey(["", "port"])).data,
);
console.log(canonical(value));
console.log(formatSource("server { port = 8080 }", "inline"));
const diagnostics = validate(value, schemas, {
  associations: [
    { format: "kivo", inline: 'properties { server { type = "object" } }' },
  ],
});
if (diagnostics.length) throw diagnostics[0];
