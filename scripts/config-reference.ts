// The config reference of the docs site (docs/reference/config.md and its translations), built from the JSON Schema of a config file,
// so the field tables follow the zod schemas and their descriptions (DESCRIPTIONS in core's jsonschema.ts).
// scripts/config-reference.test.ts keeps the files in step: `pnpm vitest run -u scripts/config-reference.test.ts`.
import { configJsonSchema, type JsonSchema } from "../packages/core/src/config/jsonschema.js";
import { DURATION_RE } from "../packages/core/src/config/schema.js";

/** The words of one language of the reference; the English ones are below, others in config-reference.<lang>.ts. */
export interface Strings {
  /** Everything above the first section, Markdown. */
  header: string;
  /** Heading of the steps section; its anchor stays #steps in every language. */
  stepsHeading: string;
  stepsIntro: string;
  /** What each type of source is, above its table. */
  sourceIntros: Record<string, string>;
  /** The header row of a table of fields. */
  tableHead: string;
  yes: string;
  types: {
    steps: string;
    /** A field naming one entry of the section. */
    ref: Record<string, string>;
    /** A list of names of the section's entries. */
    refs: Record<string, string>;
    mappingSee: (link: string) => string;
    mapping: string;
    mappingOfStrings: string;
    or: string;
    oneOf: (values: string) => string;
    listOf: (item: string) => string;
    duration: string;
    string: string;
    strings: string;
    integer: string;
    integerMin0: string;
    boolean: string;
  };
  /** Translations of the descriptions in the schema, keyed by the English text; none for English. */
  descriptions?: Record<string, string>;
}

/** The schema without its `null` alternative (a section may be left empty in YAML). */
function nonNull(s: JsonSchema): JsonSchema {
  const alternatives = s.anyOf as JsonSchema[] | undefined;
  if (!alternatives) return s;
  const rest = alternatives.filter((a) => a.type !== "null");
  return rest.length === 1 ? { ...rest[0], description: s.description } : s;
}

/** A link to the table of a nested mapping, by its heading. */
function anchor(heading: string): string {
  return heading.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** The type of a field; `inList` for the items of a list, which name plurals and drop "one of". */
function typeOf(s: JsonSchema, nested: Map<JsonSchema, string>, t: Strings["types"], inList = false): string {
  if (s["x-steps"]) return t.steps;
  const ref = s["x-ref"] as string | undefined;
  if (ref) return (inList ? t.refs : t.ref)[ref]!;
  const link = nested.get(s);
  if (link) return t.mappingSee(`[\`${link}\`](#${anchor(link)})`);
  const alternatives = s.anyOf as JsonSchema[] | undefined;
  if (alternatives) return alternatives.map((a) => typeOf(a, nested, t, inList)).join(` ${t.or} `);
  if (s.enum) {
    const values = (s.enum as string[]).map((v) => `\`${v}\``);
    if (values.length <= 2) return values.join(` ${t.or} `);
    return inList ? values.join(", ") : t.oneOf(values.join(", "));
  }
  const type = s.type;
  if (Array.isArray(type)) return inList ? t.strings : t.string;
  switch (type) {
    case "string":
      if (s.pattern === DURATION_RE.source) return t.duration;
      return inList ? t.strings : t.string;
    case "integer":
      return s.minimum === 0 ? t.integerMin0 : t.integer;
    case "boolean":
      return t.boolean;
    case "array":
      return t.listOf(typeOf(s.items as JsonSchema, nested, t, true));
    case "object":
      return typeof s.additionalProperties === "object" ? t.mappingOfStrings : t.mapping;
    default:
      return String(type);
  }
}

/** Table cells may not hold a bare `|`. */
function cell(text: string): string {
  return text.replace(/\|/g, "\\|");
}

/** The words of the page being made, and the English descriptions it has not translated. */
interface Page {
  strings: Strings;
  missing: Set<string>;
  used: Set<string>;
}

/** Markdown for the description, in the page's language: quoted examples and ${VAR} as code. */
function prose(text: string | undefined, page: Page): string {
  if (!text) return "";
  const translations = page.strings.descriptions;
  let translated = text;
  if (translations) {
    const t = translations[text];
    if (t === undefined) page.missing.add(text);
    else {
      page.used.add(text);
      translated = t;
    }
  }
  const withCode = translated.replace(/"([^"]+)"/g, "`$1`").replace(/(?<!`)\$\{VAR\}/g, "`${VAR}`");
  return cell(/[.!?]$/.test(withCode) ? withCode : `${withCode}.`);
}

interface Table {
  heading: string;
  intro: string;
  schema: JsonSchema;
}

/** The table of a mapping's fields, with the tables of mappings nested in it after it. */
function render(table: Table, out: string[], page: Page): void {
  const props = (table.schema.properties ?? {}) as Record<string, JsonSchema>;
  const required = new Set((table.schema.required ?? []) as string[]);
  const nested = new Map<JsonSchema, string>();
  const later: Table[] = [];
  for (const [key, raw] of Object.entries(props)) {
    const s = nonNull(raw);
    if (s.type === "object" && s.properties) {
      const heading = `${table.heading}.${key}`;
      nested.set(raw, heading);
      later.push({ heading, intro: prose(s.description as string, page), schema: s });
    }
  }
  const { strings } = page;
  out.push(`### \`${table.heading}\``, "");
  if (table.intro) out.push(table.intro, "");
  out.push(strings.tableHead, "| --- | --- | --- | --- |");
  for (const [key, s] of Object.entries(props)) {
    const description = prose(s.description as string | undefined, page);
    const type = cell(typeOf(s, nested, strings.types));
    out.push(`| \`${key}\` | ${type} | ${required.has(key) ? strings.yes : ""} | ${description} |`);
  }
  out.push("");
  for (const t of later) render(t, out, page);
}

export const EN: Strings = {
  header: `---
outline: [2, 3]
---

# Config reference

<!-- Generated from the config schema by scripts/config-reference.ts; do not edit by hand. -->

Every key a config file may hold. A key not listed here is an error. The [configuration guide](../guide/configuration)
explains how the pieces fit together; [examples/config](https://github.com/artss/rescade/tree/main/examples/config)
is a complete example.

A config file has up to four sections: \`repos\`, \`sources\`, \`cascades\` and \`notifications\`. Each is a mapping
from names to entries; the entries of all files are merged by name, and the same name in two files is an error.
Names start with a letter or a digit and hold letters, digits, \`.\`, \`_\` and \`-\`.

Any value can use \`\${VAR}\` or \`\${VAR:-default}\` to take it from the daemon's environment; \`$$\` is a literal \`$\`.

### Durations

Durations are a number and a unit: \`250ms\`, \`30s\`, \`10m\`, \`2h\`, \`1d\`.
`,
  stepsHeading: "## Steps",
  stepsIntro: `Each step is a mapping with exactly one action key (\`backup\`, \`retain\`, \`prune\`, \`check\`, \`copy\`
or \`run\`) and an optional \`name\`:

\`\`\`yaml
steps:
  - backup: { source: home, repo: home-local }
  - name: Dump databases
    run:
      command: [/usr/local/bin/dump-databases.sh]
\`\`\`

| Key | Type | Required | Description |
| --- | --- | --- | --- |
| \`name\` | string | | Name of the step in runs and logs. |
`,
  sourceIntros: {
    files: "Files and directories on disk; the default type, so `type` may be left out.",
    postgres:
      "A PostgreSQL server reached over the network: each run dumps the databases in plain SQL (pg_dump, or pg_dumpall " +
      "for `all`) into one snapshot. The password goes to the client programs as `PGPASSWORD`, never as an argument.",
  },
  tableHead: "| Key | Type | Required | Description |",
  yes: "yes",
  types: {
    steps: "list of [steps](#steps)",
    ref: { repos: "repo name", sources: "source name", cascades: "cascade name" },
    refs: { repos: "repo names", sources: "source names", cascades: "cascade names" },
    mappingSee: (link) => `mapping, see ${link}`,
    mapping: "mapping",
    mappingOfStrings: "mapping of strings",
    or: "or",
    oneOf: (values) => `one of ${values}`,
    listOf: (item) => `list of ${item}`,
    duration: "[duration](#durations)",
    string: "string",
    strings: "strings",
    integer: "integer",
    integerMin0: "integer ≥ 0",
    boolean: "boolean",
  },
};

/**
 * The config reference in one language: docs/reference/config.md, or docs/<lang>/reference/config.md. Throws when
 * a translation lacks a description of the schema (so a changed description gets translated) or holds one the schema
 * no longer has.
 */
export function configReference(strings: Strings = EN): string {
  const page: Page = { strings, missing: new Set(), used: new Set() };
  const root = configJsonSchema();
  const sections = root.properties as Record<string, JsonSchema>;
  const out = [strings.header];
  for (const [name, raw] of Object.entries(sections)) {
    const section = nonNull(raw);
    const entry = section.additionalProperties as JsonSchema;
    out.push(`## ${name}`, "", prose(raw.description as string, page), "");
    if (name === "cascades") {
      const props = entry.properties as Record<string, JsonSchema>;
      const steps = props.steps!;
      const items = (steps.items as JsonSchema).anyOf as JsonSchema[];
      // the steps get a section of their own, linked from the cascade's table
      const linked = { ...entry, properties: { ...props, steps: { description: steps.description, "x-steps": true } } };
      render({ heading: `${name}.<name>`, intro: prose(entry.description as string, page), schema: linked }, out, page);
      out.push(strings.stepsHeading, "", strings.stepsIntro);
      for (const item of items) {
        const [action, body] = Object.entries(item.properties as Record<string, JsonSchema>).find(([k]) => k !== "name")!;
        render({ heading: action, intro: prose(body.description as string, page), schema: body }, out, page);
      }
      continue;
    }
    const kinds = entry.anyOf as JsonSchema[] | undefined;
    if (kinds) {
      // sources: a table for each type, told apart by `type`
      if (entry.description) out.push(prose(entry.description as string, page), "");
      for (const kind of kinds) {
        const type = ((kind.properties as Record<string, JsonSchema>).type!.enum as string[])[0]!;
        const intro = strings.sourceIntros[type] ?? "";
        render({ heading: `${name}.<name>, type: ${type}`, intro, schema: kind }, out, page);
      }
      continue;
    }
    render({ heading: `${name}.<name>`, intro: prose(entry.description as string, page), schema: entry }, out, page);
  }
  if (page.missing.size > 0) {
    throw new Error(`no translation of these descriptions:\n${[...page.missing].map((d) => `  ${JSON.stringify(d)}`).join("\n")}`);
  }
  const unused = Object.keys(strings.descriptions ?? {}).filter((d) => !page.used.has(d));
  if (unused.length > 0) {
    throw new Error(`translations of descriptions the schema does not have:\n${unused.map((d) => `  ${JSON.stringify(d)}`).join("\n")}`);
  }
  return `${out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}
