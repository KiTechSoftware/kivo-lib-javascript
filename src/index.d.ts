export type Name = readonly [namespace: string, local: string];
export type Limits = {
  sourceBytes: number;
  nesting: number;
  tokens: number;
  visits: number;
  expansionBytes: number;
  numericDigits: number;
  decimalExponent: number;
  commentDepth: number;
  importedDocuments: number;
  importDepth: number;
  aggregateBytes: number;
  aggregateTokens: number;
  patternLength: number;
  patternRepetition: number;
  patternWork: number;
  schemaApplications: number;
};
export type Diagnostic = {
  code: string;
  phase: string;
  message: string;
  path: object[];
  source?: string;
  span?: { start: number; end: number };
  constraint?: string;
};
export class KivoError extends Error {
  code: string;
  phase: string;
  path: object[];
  diagnostic(): Diagnostic;
}
export type ValueKind =
  "object" | "array" | "string" | "number" | "boolean" | "null";
export type ValueData<K extends ValueKind> = K extends "object"
  ? Map<string, Value>
  : K extends "array"
    ? Array<[Name | null, Value]>
    : K extends "string" | "number"
      ? string
      : K extends "boolean"
        ? boolean
        : null;
export class Value<K extends ValueKind = ValueKind> {
  constructor(
    kind: K,
    data?: ValueData<K>,
    attrs?: Map<string, Value>,
    namespaces?: Map<string, string>,
  );
  kind: K;
  data: ValueData<K>;
  attrs: Map<string, Value>;
  namespaces: Map<string, string>;
}
export function isKind<K extends ValueKind>(
  value: Value,
  kind: K,
): value is Value<K>;
export type Resolver = (
  from: string,
  path: string,
  kind: "import" | "schema",
) => [identity: string, content: string | Uint8Array];
export type Association = {
  format: "kivo" | "json";
  resource?: string;
  inline?: unknown;
};
export type Options = {
  resolver?: Resolver | null;
  identity?: string;
  limits?: Partial<Limits>;
  version?: string;
};
export type DeclaredSchema = ["kivo", Value] | ["external", string];
export function read(
  source: string | Uint8Array,
  options?: Options,
): [Value, DeclaredSchema[]];
export type Source = Readonly<{ text: string; limits: Readonly<Limits> }>;
export function parseSource(
  source: string | Uint8Array,
  limits?: Partial<Limits>,
): Source;
export function resolveSource(
  source: Source,
  options?: Options,
): [Value, DeclaredSchema[]];
export function validateValue(value: Value, limits?: Partial<Limits>): Value;
export function validate(
  value: Value,
  schemas?: DeclaredSchema[],
  options?: Options & {
    associations?: Association[];
    mapping?: "json-compatible" | null;
  },
): KivoError[];
export function canonical(value: Value, limits?: Partial<Limits>): string;
export function envelope(value: Value, limits?: Partial<Limits>): object;
export function formatSource(
  source: string | Uint8Array,
  mode?: "standard" | "inline" | "compact",
  limits?: Partial<Limits>,
): string;
export const defaults: Readonly<Limits>;
export function limitsWith(overrides?: Partial<Limits>): Limits;
export function nameKey(name: Name): string;
export function parseNameKey(key: string): Name;
