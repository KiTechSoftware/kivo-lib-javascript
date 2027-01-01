# Kivo for JavaScript and TypeScript

Native Kivo 1.0 processing for Node.js 20 and later. The [language standard](https://github.com/daijingroup/kivo/blob/main/spec/kivo-1.0.md) defines the language. External format conversions are outside this package's scope.

## Installation

From the repository root

```sh
npm ci
```

Use the local package in a Node project with `npm install /absolute/path/to/kivo-lib-javascript`. The package provides ESM exports and TypeScript declarations.

## Usage

```js
import { read, canonical, formatSource, validate, nameKey } from '@kivo/core';

const [value, schemas] = read('server { port = 8080 }');
const server = value.data.get(nameKey(['', 'server']));
console.log(server.data.get(nameKey(['', 'port'])).data);
console.log(canonical(value));
console.log(formatSource('server { port = 8080 }', 'inline'));
const diagnostics = validate(value, schemas, {
  associations: [{ format: 'kivo', inline: 'properties { server { type = "object" } }' }]
});
```

`read` returns a native `Value` and declared schema associations. Object and attribute maps use `nameKey` to encode namespace and local name pairs. Numbers retain their exact canonical spelling. Arrays retain element names and metadata. `parseSource` checks syntax without resource access and `resolveSource` resolves the result. `envelope` exposes the lossless native representation.

TypeScript consumers can use `isKind(value, "object")` or another native kind to narrow the value's data type.

Imports and external schema resources are denied by default. Supply a resolver with signature `(from, path, kind) => [identity, content]` to authorize access. Return text or UTF-8 bytes and throw for denied resources. Import paths receive the standard `.kivo` suffix when absent.

Pass partial `limits` in the options to bound processing. Processing failures throw `KivoError` with a code, phase and path. Validation returns ordered diagnostics for invalid data. Formatting supports `standard`, `inline` and `compact`.

Select JSON Schema mapping explicitly

```js
import { read, validate } from '@kivo/core';

const [value, schemas] = read('port = 8080', { limits: { sourceBytes: 2097152 } });
const errors = validate(value, schemas, {
  mapping: 'json-compatible',
  associations: [{ format: 'json', inline: '{"properties":{"port":{"type":"integer"}}}' }]
});
```

## Development

```sh
npm test
npm exec -- tsc --noEmit --strict --module nodenext --moduleResolution nodenext --target es2022 tests/types.ts
```

Unicode identifier tables use the pinned Unicode 18.0.0 UCD.
