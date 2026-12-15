import { describe, expect, it } from "vitest";
import { configJsonSchema } from "../../core/src/config/jsonschema.js";
import { contextAt, describeAt, mergeNames, namesIn, suggest, validate, type JsonSchema } from "../src/yamlSchema.js";

// the schema the daemon serves
const schema = configJsonSchema() as JsonSchema;

/** Problems as "text at the place: message". */
const problems = (text: string) => validate(text, schema).map((p) => `${text.slice(p.from, p.to)}: ${p.message}`);

/** The text with "|" where the cursor is. */
const at = (marked: string) => ({ text: marked.replace("|", ""), pos: marked.indexOf("|") });

describe("schema check of one file", () => {
  it("passes a valid file and an empty one, leaving ${VAR} values to the daemon", () => {
    expect(
      problems(`repos:
  a:
    path: /r/a
    password: \${PW}
    retention: { daily: "\${DAYS}", within: 30d }
sources:
  home: { include: [/home], one-file-system: true }
cascades:
  daily:
    schedule: "0 3 * * *"
    on-busy: wait
    wait-timeout: \${WAIT}
    steps:
      - backup: { source: home, repo: a }
      - name: dump
        run:
          command: [pg_dumpall]
          timeout: 10m
      - run: { command: "echo hi", shell: true }
notifications:
  ops: { url: "telegram://x@telegram?chats=1", events: [failed] }
`),
    ).toEqual([]);
    expect(problems("")).toEqual([]);
    expect(problems("# nothing yet\nrepos:\n")).toEqual([]);
  });

  it("finds unknown keys, missing fields, wrong types, values and forms", () => {
    expect(
      problems(`repos:
  a:
    pth: /r/a
    password: pw
    retention: { daily: -1 }
  bad/name: { path: /r, password: pw }
cascades:
  c:
    on-busy: later
    wait-timeout: soon
    schedule: []
    steps:
      - retain: { repo: a, extra: 1 }
      - bakup: { repo: a }
      - run: { command: 5 }
`),
    ).toEqual([
      'pth: unknown key "pth" (expected: group, path, password, from, retention, env, options)',
      "-1: must be at least 0",
      'a: missing required field "path"',
      'bad/name: invalid name "bad/name": use letters, digits, ".", "_" and "-"',
      "later: expected one of: wait, skip",
      'soon: expected a duration such as "30s", "10m" or "2h", got "soon"',
      "[]: must not be empty",
      'extra: unknown key "extra" (expected: repo)',
      'bakup: unknown key "bakup"',
      "bakup: { repo: a }: expected one of: backup, retain, prune, check, copy, run",
      "5: expected a list or a string",
    ]);
  });

  it("checks a source against the schema of its type", () => {
    expect(
      problems(`sources:
  db: { type: postgres, host: h, port: "\${P}", user: u, password: "\${PW}", databases: all, sslmode: require }
  db2: { type: postgres, host: h, user: u, databases: [a, b] }
  f: { include: [/x] }
`),
    ).toEqual([]);
    expect(
      problems(`sources:
  db: { type: postgres, host: h, user: u, databases: [a], include: [/x] }
  db3: { type: postgres, host: h, databases: [] }
  f: { include: [/x], host: h }
  g: { type: mysql }
  h: { type: postgres, host: h, user: u, databases: [a], sslmode: maybe, port: 0 }
  i: { type: postgres, host: h, user: u, databases: everything }
`),
    ).toEqual([
      'include: unknown key "include" (expected: type, host, port, user, password, databases, sslmode, tags)',
      "[]: must not be empty",
      'db3: missing required field "user"',
      'host: unknown key "host" (expected: type, include, exclude, tags, one-file-system, exclude-caches)',
      "mysql: expected one of: files, postgres",
      "maybe: expected one of: disable, allow, prefer, require, verify-ca, verify-full",
      "0: must be at least 1",
      "everything: expected one of: all",
    ]);
  });

  it("reports YAML syntax errors", () => {
    expect(validate("repos: [", schema)).toHaveLength(1);
  });
});

describe("where the cursor is", () => {
  it("finds the mapping of a key being typed, in block and flow style", () => {
    const ctx = (marked: string) => {
      const { text, pos } = at(marked);
      return contextAt(text, pos);
    };
    expect(ctx("|")).toEqual({ path: [], key: "", kind: "key", from: 0 });
    expect(ctx("repos:\n  a:\n    pa|")).toMatchObject({ path: ["repos", "a"], key: "pa", kind: "key" });
    expect(ctx("cascades:\n  c:\n    steps:\n      - ba|")).toMatchObject({ path: ["cascades", "c", "steps", "[]"], key: "ba" });
    expect(ctx("cascades:\n  c:\n    steps:\n      - run:\n          com|")).toMatchObject({
      path: ["cascades", "c", "steps", "[]", "run"],
    });
    expect(ctx("cascades:\n  c:\n    steps:\n      - run: {}\n        na|")).toMatchObject({ path: ["cascades", "c", "steps", "[]"] });
    expect(ctx("cascades:\n  c:\n    steps:\n      - backup: { source: home, re|")).toMatchObject({
      path: ["cascades", "c", "steps", "[]", "backup"],
      key: "re",
    });
    expect(ctx("cascades:\n  c:\n    on-busy: w|")).toMatchObject({ path: ["cascades", "c"], key: "on-busy", kind: "value" });
    expect(ctx('sources:\n  s: { include: ["/a|')).toBeUndefined();
  });

  it("suggests keys with their descriptions and the values of a key", () => {
    const keys = (marked: string) => {
      const { text, pos } = at(marked);
      return suggest(text, pos, schema)?.options.map((o) => o.label);
    };
    expect(keys("|")).toEqual(["repos", "sources", "cascades", "notifications"]);
    expect(keys("cascades:\n  c:\n    steps:\n      - |")).toEqual(["name", "backup", "retain", "prune", "check", "copy", "run"]);
    expect(keys("cascades:\n  c:\n    on-busy: |")).toEqual(["wait", "skip"]);
    expect(keys("sources:\n  s:\n    one-file-system: |")).toEqual(["true", "false"]);
    expect(keys("sources:\n  s:\n    type: |")).toEqual(["files", "postgres"]);
    // names of entries are the user's
    expect(keys("repos:\n  |")).toBeUndefined();
    const { text, pos } = at("repos:\n  a:\n    pa|");
    expect(suggest(text, pos, schema)).toMatchObject({ from: pos - 2, options: expect.arrayContaining([expect.objectContaining({ label: "path", apply: "path: " })]) });
  });

  it("describes the key under the cursor", () => {
    const text = "cascades:\n  c:\n    steps:\n      - backup: { source: home, repo: a }\n";
    expect(describeAt(text, text.indexOf("backup") + 2, schema)).toMatchObject({ key: "backup", text: "restic backup of a source into a repo" });
    expect(describeAt(text, text.indexOf("source:") + 1, schema)).toMatchObject({ key: "source", text: "The source to back up" });
    expect(describeAt(text, text.indexOf("home"), schema)).toBeUndefined();
  });

  it("suggests names of repos, sources and cascades where a field names one, from this file and the others", () => {
    const others = mergeNames(namesIn("repos:\n  nas: { path: /n, password: p }\nsources:\n  etc: { include: [/etc] }\n"), namesIn("cascades: { weekly: {} }"));
    const here = "repos:\n  local: { path: /l, password: p }\nsources:\n  home: { include: [/home] }\ncascades:\n  daily:\n";
    const labels = (marked: string, names = others) => {
      const { text, pos } = at(here + marked);
      return suggest(text, pos, schema, names)?.options.map((o) => o.label);
    };
    expect(labels("    steps:\n      - backup: { source: |")).toEqual(["home", "etc"]);
    expect(labels("    steps:\n      - backup: { source: home, repo: |")).toEqual(["local", "nas"]);
    expect(labels("    steps:\n      - backup:\n          repo: n|")).toEqual(["local", "nas"]);
    expect(labels("    steps:\n      - copy: { from: local, to: |")).toEqual(["local", "nas"]);
    expect(labels("    steps:\n      - run: { command: [x], lock: [local, |")).toEqual(["local", "nas"]);
    expect(labels("    steps:\n      - run:\n          lock:\n            - |")).toEqual(["local", "nas"]);
    expect(labels("    steps:\n      - retain: { repo: |", {})).toEqual(["local"]);
    // a repo is not made from itself
    const { text, pos } = at("repos:\n  a: { path: /a, password: p }\n  b:\n    from: |");
    expect(suggest(text, pos, schema)?.options.map((o) => o.label)).toEqual(["a"]);
    // lists of values from the schema and of cascades
    expect(labels("notifications:\n  ops:\n    cascades: [|")).toEqual(["daily", "weekly"]);
    expect(labels("notifications:\n  ops:\n    events:\n      - fa|")).toContain("failed");
    // other strings get no names
    expect(labels("    steps:\n      - run: { command: [x], cwd: |")).toBeUndefined();
  });

  it("takes names from what parses of a file", () => {
    expect(namesIn("repos:\n  a: {}\n  b:\nsources: [x]\ncascades:\n  c: {}\n")).toEqual({ repos: ["a", "b"], cascades: ["c"] });
    expect(namesIn("repos: [")).toEqual({});
    expect(namesIn("")).toEqual({});
    expect(mergeNames({ repos: ["a", "b"] }, { repos: ["b", "c"], sources: ["s"] })).toEqual({ repos: ["a", "b", "c"], sources: ["s"] });
  });
});
