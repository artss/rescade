// The config reference of the docs site (docs/reference/config.md), built from the JSON Schema of a config file,
// so the field tables follow the zod schemas and their descriptions (DESCRIPTIONS in core's jsonschema.ts).
// scripts/config-reference.test.ts keeps the file in step: `pnpm vitest run -u scripts/config-reference.test.ts`.
import { configJsonSchema, type JsonSchema } from "../packages/core/src/config/jsonschema.js";
import { DURATION_RE } from "../packages/core/src/config/schema.js";

const REF_NAMES: Record<string, string> = { repos: "repo", sources: "source", cascades: "cascade" };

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

function typeOf(s: JsonSchema, nested: Map<JsonSchema, string>): string {
  if (s["x-steps"]) return "list of [steps](#steps)";
  const ref = s["x-ref"] as string | undefined;
  if (ref) return `${REF_NAMES[ref]} name`;
  const link = nested.get(s);
  if (link) return `mapping, see [\`${link}\`](#${anchor(link)})`;
  const alternatives = s.anyOf as JsonSchema[] | undefined;
  if (alternatives) return alternatives.map((a) => typeOf(a, nested)).join(" or ");
  if (s.enum) {
    const values = (s.enum as string[]).map((v) => `\`${v}\``);
    return values.length > 2 ? `one of ${values.join(", ")}` : values.join(" or ");
  }
  const type = s.type;
  if (Array.isArray(type)) return "string";
  switch (type) {
    case "string":
      if (s.pattern === DURATION_RE.source) return "[duration](#durations)";
      return "string";
    case "integer":
      return s.minimum === 0 ? "integer ≥ 0" : "integer";
    case "boolean":
      return "boolean";
    case "array": {
      const item = typeOf(s.items as JsonSchema, nested).replace(/^one of /, "");
      return `list of ${item.replace(/^(repo|source|cascade|string) name$/, "$1 names").replace(/^string$/, "strings")}`;
    }
    case "object":
      return typeof s.additionalProperties === "object" ? "mapping of strings" : "mapping";
    default:
      return String(type);
  }
}

/** Table cells may not hold a bare `|`. */
function cell(text: string): string {
  return text.replace(/\|/g, "\\|");
}

/** Markdown for the description: quoted examples and ${VAR} as code. */
function prose(text: string | undefined): string {
  if (!text) return "";
  const withCode = text.replace(/"([^"]+)"/g, "`$1`").replace(/(?<!`)\$\{VAR\}/g, "`${VAR}`");
  return cell(/[.!?]$/.test(withCode) ? withCode : `${withCode}.`);
}

interface Table {
  heading: string;
  intro: string;
  schema: JsonSchema;
}

/** The table of a mapping's fields, with the tables of mappings nested in it after it. */
function render(table: Table, out: string[]): void {
  const props = (table.schema.properties ?? {}) as Record<string, JsonSchema>;
  const required = new Set((table.schema.required ?? []) as string[]);
  const nested = new Map<JsonSchema, string>();
  const later: Table[] = [];
  for (const [key, raw] of Object.entries(props)) {
    const s = nonNull(raw);
    if (s.type === "object" && s.properties) {
      const heading = `${table.heading}.${key}`;
      nested.set(raw, heading);
      later.push({ heading, intro: prose(s.description as string), schema: s });
    }
  }
  out.push(`### \`${table.heading}\``, "");
  if (table.intro) out.push(table.intro, "");
  out.push("| Key | Type | Required | Description |", "| --- | --- | --- | --- |");
  for (const [key, s] of Object.entries(props)) {
    const description = prose(s.description as string | undefined);
    out.push(`| \`${key}\` | ${cell(typeOf(s, nested))} | ${required.has(key) ? "yes" : ""} | ${description} |`);
  }
  out.push("");
  for (const t of later) render(t, out);
}

const HEADER = `---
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
`;

const STEPS_INTRO = `Each step is a mapping with exactly one action key (\`backup\`, \`retain\`, \`prune\`, \`check\`, \`copy\`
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
`;

/** What each type of source is, above its table. */
const SOURCE_INTROS: Record<string, string> = {
  files: "Files and directories on disk; the default type, so `type` may be left out.",
  postgres:
    "A PostgreSQL server reached over the network: each run dumps the databases in plain SQL (pg_dump, or pg_dumpall " +
    "for `all`) into one snapshot. The password goes to the client programs as `PGPASSWORD`, never as an argument.",
};

/** docs/reference/config.md */
export function configReference(): string {
  const root = configJsonSchema();
  const sections = root.properties as Record<string, JsonSchema>;
  const out = [HEADER];
  for (const [name, raw] of Object.entries(sections)) {
    const section = nonNull(raw);
    const entry = section.additionalProperties as JsonSchema;
    out.push(`## ${name}`, "", prose(raw.description as string), "");
    if (name === "cascades") {
      const props = entry.properties as Record<string, JsonSchema>;
      const steps = props.steps!;
      const items = (steps.items as JsonSchema).anyOf as JsonSchema[];
      // the steps get a section of their own, linked from the cascade's table
      const linked = { ...entry, properties: { ...props, steps: { description: steps.description, "x-steps": true } } };
      render({ heading: `${name}.<name>`, intro: prose(entry.description as string), schema: linked }, out);
      out.push("## Steps", "", STEPS_INTRO);
      for (const item of items) {
        const [action, body] = Object.entries(item.properties as Record<string, JsonSchema>).find(([k]) => k !== "name")!;
        render({ heading: action, intro: prose(body.description as string), schema: body }, out);
      }
      continue;
    }
    const kinds = entry.anyOf as JsonSchema[] | undefined;
    if (kinds) {
      // sources: a table for each type, told apart by `type`
      if (entry.description) out.push(prose(entry.description as string), "");
      for (const kind of kinds) {
        const type = ((kind.properties as Record<string, JsonSchema>).type!.enum as string[])[0]!;
        render({ heading: `${name}.<name>, type: ${type}`, intro: SOURCE_INTROS[type] ?? "", schema: kind }, out);
      }
      continue;
    }
    render({ heading: `${name}.<name>`, intro: prose(entry.description as string), schema: entry }, out);
  }
  return `${out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}
