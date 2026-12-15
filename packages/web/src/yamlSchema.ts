import { isMap, isScalar, isSeq, parseDocument, type Node, type YAMLMap } from "yaml";

/** The part of JSON Schema the config's schema uses (`GET /api/config/schema`). */
export interface JsonSchema {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  additionalProperties?: boolean | JsonSchema;
  propertyNames?: JsonSchema;
  required?: string[];
  enum?: unknown[];
  pattern?: string;
  minLength?: number;
  minItems?: number;
  minimum?: number;
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  /** The field names an entry of this section (rescade's own mark). */
  "x-ref"?: RefSection;
}

export type RefSection = "repos" | "sources" | "cascades";
const REF_SECTIONS: RefSection[] = ["repos", "sources", "cascades"];

/** Entry names by section, in the order they appear. */
export type Names = Partial<Record<RefSection, string[]>>;

/** A problem found by the schema, as offsets in the text. */
export interface SchemaProblem {
  from: number;
  to: number;
  message: string;
}

type Range = [number, number];

const NAMES: Record<string, string> = { object: "a mapping", array: "a list", string: "a string", integer: "an integer", number: "a number", boolean: "true or false", null: "nothing" };

const alternativesOf = (s: JsonSchema): JsonSchema[] | undefined => s.anyOf ?? s.oneOf;
const typesOf = (s: JsonSchema): string[] => (s.type === undefined ? [] : Array.isArray(s.type) ? s.type : [s.type]);

function typeOf(node: Node | null): string | undefined {
  if (node === null) return "null";
  if (isMap(node)) return "object";
  if (isSeq(node)) return "array";
  if (isScalar(node)) {
    const v = node.value;
    if (v === null) return "null";
    if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
    if (typeof v === "boolean") return "boolean";
    if (typeof v === "string") return "string";
  }
  return undefined; // an alias or something else: not checked
}

const typeMatches = (actual: string, schema: JsonSchema): boolean => {
  const types = typesOf(schema);
  return types.length === 0 || types.includes(actual) || (actual === "integer" && types.includes("number"));
};

/** A value with ${VAR} is known only after the daemon expands it. */
const hasVar = (node: Node | null): boolean => isScalar(node) && typeof node.value === "string" && node.value.includes("${");

function patternHint(pattern: string, value: string): string {
  if (pattern.includes("(ms|s|m|h|d)")) return `expected a duration such as "30s", "10m" or "2h", got "${value}"`;
  if (pattern.includes("[ymdh]")) return `expected a restic duration such as "2y6m" or "30d", got "${value}"`;
  return `"${value}" does not match ${pattern}`;
}

class Checker {
  readonly problems: SchemaProblem[] = [];

  constructor(private readonly text: string) {}

  /** The first line of a range: a mapping is pointed at by its start, not as a whole block. */
  private firstLine(range: Range): Range {
    const nl = this.text.indexOf("\n", range[0]);
    return [range[0], nl === -1 ? range[1] : Math.min(range[1], nl)];
  }

  /** `at` is where to point when the node itself has no place (an empty value): its key. */
  check(node: Node | null, schema: JsonSchema, at: Range): void {
    const where: Range = node?.range ? [node.range[0], Math.max(node.range[1], node.range[0] + 1)] : at;
    const alternatives = alternativesOf(schema);
    if (alternatives) return this.oneOf(node, alternatives, where, at);
    const actual = typeOf(node);
    if (actual === undefined) return;
    if (!typeMatches(actual, schema)) {
      if (hasVar(node)) return;
      return this.add(where, `expected ${typesOf(schema).map((t) => NAMES[t] ?? t).join(" or ")}`);
    }
    if (isMap(node)) return this.object(node, schema, at);
    if (isSeq(node)) {
      if (schema.minItems !== undefined && node.items.length < schema.minItems) this.add(where, "must not be empty");
      if (schema.items) {
        for (const item of node.items as Node[]) this.check(item, schema.items, item?.range ? this.firstLine([item.range[0], item.range[1]]) : where);
      }
      return;
    }
    if (!isScalar(node) || hasVar(node)) return;
    const v = node.value;
    if (schema.enum && !schema.enum.includes(v)) return this.add(where, `expected one of: ${schema.enum.join(", ")}`);
    if (typeof v === "string") {
      if (schema.minLength !== undefined && v.length < schema.minLength) return this.add(where, "must not be empty");
      if (schema.pattern !== undefined && !new RegExp(schema.pattern, "u").test(v)) return this.add(where, patternHint(schema.pattern, v));
    }
    if (typeof v === "number" && schema.minimum !== undefined && v < schema.minimum) this.add(where, `must be at least ${schema.minimum}`);
  }

  /** `where` is the mapping's key, or its first line. */
  private object(node: Node & { items: unknown[] }, schema: JsonSchema, where: Range): void {
    const seen = new Set<string>();
    for (const pair of (node as unknown as { items: Array<{ key: Node | null; value: Node | null }> }).items) {
      const keyNode = pair.key;
      if (!isScalar(keyNode)) continue;
      const key = String(keyNode.value);
      seen.add(key);
      const keyAt: Range = keyNode.range ? [keyNode.range[0], keyNode.range[1]] : where;
      const property = schema.properties?.[key];
      if (property) {
        this.check(pair.value, property, keyAt);
      } else if (typeof schema.additionalProperties === "object") {
        const pattern = schema.propertyNames?.pattern;
        if (pattern !== undefined && !new RegExp(pattern, "u").test(key)) {
          this.add(keyAt, `invalid name "${key}": use letters, digits, ".", "_" and "-"`);
        }
        this.check(pair.value, schema.additionalProperties, keyAt);
      } else if (schema.additionalProperties === false) {
        const known = Object.keys(schema.properties ?? {});
        this.add(keyAt, `unknown key "${key}"${known.length > 0 ? ` (expected: ${known.join(", ")})` : ""}`);
      }
    }
    for (const r of schema.required ?? []) if (!seen.has(r)) this.add(where, `missing required field "${r}"`);
  }

  /** The alternative that fits best: no problems, or the fewest. A tie between mappings names what was expected. */
  private oneOf(node: Node | null, alternatives: JsonSchema[], where: Range, at: Range): void {
    const actual = typeOf(node);
    if (actual === undefined) return;
    let fitting = alternatives.filter((a) => typeMatches(actual, a));
    if (actual === "object" && fitting.length > 1) {
      const picked = this.discriminate(node as YAMLMap, fitting);
      if (picked === "reported") return;
      fitting = picked;
    }
    if (fitting.length === 0) {
      if (hasVar(node)) return;
      const names = [...new Set(alternatives.flatMap((a) => typesOf(a).map((t) => NAMES[t] ?? t)))];
      return this.add(where, `expected ${names.join(" or ")}`);
    }
    const tries = fitting.map((a) => {
      const c = new Checker(this.text);
      c.check(node, a, at);
      return c.problems;
    });
    const fewest = Math.min(...tries.map((t) => t.length));
    const best = tries.flatMap((t, i) => (t.length === fewest ? [i] : []));
    if (fewest === 0) return;
    if (best.length > 1 && actual === "object") {
      // e.g. a step without a known action: say which keys would do
      const keys = best.flatMap((i) => fitting[i]!.required ?? []);
      const known = new Set(best.flatMap((i) => Object.keys(fitting[i]!.properties ?? {})));
      for (const pair of (node as unknown as { items: Array<{ key: Node | null }> }).items) {
        const k = pair.key;
        if (isScalar(k) && !known.has(String(k.value)) && k.range) this.add([k.range[0], k.range[1]], `unknown key "${String(k.value)}"`);
      }
      return this.add(at, `expected one of: ${[...new Set(keys)].join(", ")}`);
    }
    this.problems.push(...tries[best[0]!]!);
  }

  /**
   * Mappings that tell their kind by a key with one value in each alternative (`type: postgres`) are checked
   * against that alternative only; an unknown value is the one problem then. Alternatives without such a key
   * (steps) stay as they are.
   */
  private discriminate(node: YAMLMap, alternatives: JsonSchema[]): JsonSchema[] | "reported" {
    const single = (a: JsonSchema, key: string): unknown[] | undefined => {
      const p = a.properties?.[key];
      return p?.enum?.length === 1 ? p.enum : undefined;
    };
    const keys = Object.keys(alternatives[0]!.properties ?? {}).filter((k) => alternatives.every((a) => single(a, k)));
    for (const key of keys) {
      const pair = node.items.find((p) => isScalar(p.key) && p.key.value === key);
      if (pair === undefined) {
        const optional = alternatives.filter((a) => !(a.required ?? []).includes(key));
        if (optional.length > 0) return optional;
        continue;
      }
      if (!isScalar(pair.value) || hasVar(pair.value as Node)) continue;
      const value = pair.value.value;
      const chosen = alternatives.filter((a) => single(a, key)!.includes(value));
      if (chosen.length > 0) return chosen;
      const range = pair.value.range;
      if (range) this.add([range[0], range[1]], `expected one of: ${alternatives.flatMap((a) => single(a, key)!).join(", ")}`);
      return "reported";
    }
    return alternatives;
  }

  private add([from, to]: Range, message: string): void {
    this.problems.push({ from, to, message });
  }
}

/** Problems of one config file against the schema; YAML syntax errors too. */
export function validate(text: string, schema: JsonSchema): SchemaProblem[] {
  const doc = parseDocument(text, { uniqueKeys: false, keepSourceTokens: false });
  if (doc.errors.length > 0) {
    return doc.errors.map((e) => ({ from: e.pos[0], to: Math.max(e.pos[1], e.pos[0] + 1), message: e.message.split("\n")[0]! }));
  }
  if (doc.contents === null) return [];
  const c = new Checker(text);
  const top = doc.contents as Node;
  c.check(top, schema, top.range ? [top.range[0], Math.min(top.range[1], top.range[0] + 1)] : [0, 1]);
  return c.problems;
}

/* ---------- where the cursor is ---------- */

/** "[]" stands for an item of a list. */
export type SchemaPath = string[];

const KEY = /^([\w.-]+|"[^"]*"|'[^']*')\s*:(?:\s|$)/;
const unquote = (k: string) => k.replace(/^["']|["']$/g, "");

/** The mappings and lists that lead to a block-style line whose key or item starts at column `col`. */
function blockPath(lines: string[], col: number): SchemaPath {
  const path: SchemaPath = [];
  let c = col;
  for (let i = lines.length - 1; i >= 0 && c > 0; i--) {
    const line = lines[i]!;
    if (/^\s*(#.*)?$/.test(line)) continue;
    const m = /^(\s*)((?:-\s+)*)(.*)$/.exec(line)!;
    const indent = m[1]!.length;
    const content = indent + m[2]!.length;
    const key = KEY.exec(m[3]!)?.[1];
    if (m[2]) {
      if (content < c && key !== undefined) {
        path.unshift("[]", unquote(key));
        c = indent;
      } else if (indent < c) {
        path.unshift("[]");
        c = indent;
      }
    } else if (indent < c && key !== undefined) {
      path.unshift(unquote(key));
      c = indent;
    }
  }
  return path;
}

export interface Context {
  /** The mapping the cursor is in. */
  path: SchemaPath;
  /** A key being typed, or the key whose value is being typed. */
  key: string;
  kind: "key" | "value";
  /** Where the typed word starts. */
  from: number;
}

/** What is being typed at `pos`: a key of some mapping, or a value of a key; undefined in other places. */
export function contextAt(text: string, pos: number): Context | undefined {
  const lineStart = text.lastIndexOf("\n", pos - 1) + 1;
  const before = text.slice(lineStart, pos);
  const lines = text.slice(0, lineStart).split("\n");
  const m = /^(\s*)((?:-\s+)*)(.*)$/.exec(before)!;
  const indent = m[1]!.length;
  let path = m[2] ? [...blockPath(lines, indent), "[]"] : blockPath(lines, indent);
  let rest = m[3]!;

  // inside a flow mapping on this line: `backup: { source: home, re`
  const stack: string[] = [];
  let segment = 0;
  let quote: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i]!;
    if (quote) {
      if (ch === quote) quote = undefined;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "{" || ch === "[") {
      const k = /([\w.-]+|"[^"]*"|'[^']*')\s*:\s*$/.exec(rest.slice(segment, i))?.[1];
      stack.push(ch === "[" ? (k === undefined ? "[]" : `${unquote(k)}\u0000[]`) : (k === undefined ? "" : unquote(k)));
      segment = i + 1;
    } else if (ch === "}" || ch === "]") {
      stack.pop();
      segment = i + 1;
    } else if (ch === ",") segment = i + 1;
  }
  if (quote) return undefined;
  if (stack.length > 0) {
    for (const s of stack) path = [...path, ...s.split("\u0000").filter((p) => p !== "")];
    rest = rest.slice(segment);
  }

  const word = /^\s*([\w.-]*)$/.exec(rest);
  if (word) return { path, key: word[1]!, kind: "key", from: pos - word[1]!.length };
  const value = /^\s*([\w.-]+|"[^"]*"|'[^']*')\s*:\s*([\w.-]*)$/.exec(rest);
  if (value) return { path, key: unquote(value[1]!), kind: "value", from: pos - value[2]!.length };
  return undefined;
}

/** The schemas a path leads to, alternatives spread out. */
export function schemasAt(schema: JsonSchema, path: SchemaPath): JsonSchema[] {
  const spread = (s: JsonSchema): JsonSchema[] => {
    const alternatives = alternativesOf(s);
    return alternatives ? alternatives.flatMap(spread) : typesOf(s).includes("null") && typesOf(s).length === 1 ? [] : [s];
  };
  let nodes = spread(schema);
  for (const segment of path) {
    nodes = nodes.flatMap((n) => {
      if (segment === "[]") return n.items ? spread(n.items) : [];
      const p = n.properties?.[segment] ?? (typeof n.additionalProperties === "object" ? n.additionalProperties : undefined);
      return p ? spread(p) : [];
    });
  }
  return nodes;
}

export interface Suggestion {
  label: string;
  /** What goes into the text. */
  apply: string;
  type: "property" | "enum" | "keyword" | "variable";
  info?: string;
}

/** The names of the entries a file has, sections that are not mappings left out; text that does not parse gives what it can. */
export function namesIn(text: string): Names {
  const names: Names = {};
  const doc = parseDocument(text);
  if (!isMap(doc.contents)) return names;
  for (const section of REF_SECTIONS) {
    const entries = doc.contents.get(section, true);
    if (!isMap(entries)) continue;
    const keys = entries.items.flatMap((p) => (isScalar(p.key) && typeof p.key.value === "string" ? [p.key.value] : []));
    if (keys.length > 0) names[section] = keys;
  }
  return names;
}

/** All names of several files, each once. */
export function mergeNames(...all: Names[]): Names {
  const merged: Names = {};
  for (const section of REF_SECTIONS) {
    const list = [...new Set(all.flatMap((n) => n[section] ?? []))];
    if (list.length > 0) merged[section] = list;
  }
  return merged;
}

/** Values a schema takes: from its list, true/false, or names of the entries it refers to (except the entry itself). */
function valuesOf(s: JsonSchema, names: Names, path: SchemaPath): Suggestion[] {
  const ref = s["x-ref"];
  if (ref) {
    const own = path[0] === ref ? path[1] : undefined;
    return (names[ref] ?? []).filter((n) => n !== own).map((n) => ({ label: n, apply: n, type: "variable" as const }));
  }
  if (s.enum) return s.enum.map((v) => ({ label: String(v), apply: String(v), type: "enum" as const }));
  if (typesOf(s).includes("boolean")) return ["true", "false"].map((v) => ({ label: v, apply: v, type: "keyword" as const }));
  return [];
}

/**
 * Keys a mapping can have, or values a key or a list item can take, at `pos`. Where a field names another entry,
 * the names are those in `text` and in `names` (the other files).
 */
export function suggest(text: string, pos: number, schema: JsonSchema, names: Names = {}): { from: number; options: Suggestion[] } | undefined {
  const ctx = contextAt(text, pos);
  if (!ctx) return undefined;
  const options: Suggestion[] = [];
  const seen = new Set<string>();
  const add = (o: Suggestion) => {
    if (seen.has(o.label)) return;
    seen.add(o.label);
    options.push(o);
  };
  let all: Names | undefined;
  const values = (path: SchemaPath) => {
    for (const s of schemasAt(schema, path)) valuesOf(s, (all ??= mergeNames(namesIn(text), names)), path).forEach(add);
  };
  if (ctx.kind === "key") {
    for (const s of schemasAt(schema, ctx.path)) {
      for (const [key, p] of Object.entries(s.properties ?? {})) {
        add({ label: key, apply: `${key}: `, type: "property", ...(descriptionOf(p) && { info: descriptionOf(p) }) });
      }
    }
    // a list item: `- ho` or `[a, ho`
    if (ctx.path.at(-1) === "[]") values(ctx.path);
  } else {
    values([...ctx.path, ctx.key]);
  }
  return options.length > 0 ? { from: ctx.from, options } : undefined;
}

function descriptionOf(s: JsonSchema): string | undefined {
  return s.description ?? alternativesOf(s)?.find((a) => a.description)?.description;
}

/** The key under `pos` and its description, for a tooltip. */
export function describeAt(text: string, pos: number, schema: JsonSchema): { from: number; to: number; key: string; text: string } | undefined {
  const lineStart = text.lastIndexOf("\n", pos - 1) + 1;
  const lineEnd = text.indexOf("\n", pos) === -1 ? text.length : text.indexOf("\n", pos);
  const line = text.slice(lineStart, lineEnd);
  const keyRe = /([\w.-]+)\s*:(?=\s|$)/g;
  for (let m = keyRe.exec(line); m; m = keyRe.exec(line)) {
    const from = lineStart + m.index;
    const to = from + m[1]!.length;
    if (pos < from || pos > to) continue;
    const ctx = contextAt(text, to);
    if (!ctx || ctx.kind !== "key") return undefined;
    const description = schemasAt(schema, [...ctx.path, ctx.key]).map(descriptionOf).find((d) => d !== undefined);
    return description === undefined ? undefined : { from, to, key: m[1]!, text: description };
  }
  return undefined;
}
