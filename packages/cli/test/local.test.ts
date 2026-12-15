import { execFile, spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_RESTIC, FakeState } from "../../core/test/helpers/fake.js";
import { FakePg } from "../../core/test/helpers/fake-pg.js";

const ROOT = path.join(import.meta.dirname, "..", "..", "..");
const CLI = path.join(ROOT, "packages", "cli", "src", "index.ts");

let fake: FakeState;
let configFile: string;

beforeEach(async () => {
  fake = await FakeState.create();
  configFile = path.join(fake.dir, "rescade.yaml");
  await writeFile(
    configFile,
    `
repos:
  a: { path: /r/a, password: pw-a, retention: { daily: 7 } }
cascades:
  daily:
    steps:
      - retain: { repo: a }
`,
  );
});
afterEach(async () => {
  await fake.remove();
});

function runLocal(env: Record<string, string> = {}) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(
      process.execPath,
      ["--conditions=source", "--import", "tsx", CLI, "run", "--local", "daily", "--config-dir", configFile, "--restic", FAKE_RESTIC],
      { cwd: ROOT, env: { ...fake.env(env), HOME: fake.dir } },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

describe("run --local", () => {
  it("runs a cascade without the daemon and says nothing about a suitable restic", async () => {
    const r = await runLocal();
    expect(r.stderr).not.toContain("warning");
    expect(r.code).toBe(0);
    expect(r.stdout.trim().split("\n").at(-1)).toMatch(/^cascade "daily": success in /);
  });

  it("warns about a restic older than 0.17 and still runs", async () => {
    const r = await runLocal({ FAKE_RESTIC_VERSION: "0.16.4" });
    expect(r.stderr).toMatch(/^rescade: warning: restic 0\.16\.4 \(".*fake-restic\.mjs"\) is older than 0\.17\.0: /);
    expect(r.code).toBe(0);
  });
});

describe("validate --online", () => {
  let pg: FakePg;
  beforeEach(async () => {
    pg = await FakePg.create();
    await writeFile(
      configFile,
      `
sources:
  files: { include: [/x] }
  db:
    type: postgres
    host: db.local
    user: app
    password: \${PGPW}
    databases: [app]
`,
    );
  });
  afterEach(async () => {
    await pg.remove();
  });

  function validate(args: string[], env: Record<string, string> = {}) {
    return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      execFile(
        process.execPath,
        ["--conditions=source", "--import", "tsx", CLI, "validate", "--config-dir", configFile, ...args],
        { cwd: ROOT, env: { ...pg.env({ PGPW: "pw", ...env }), HOME: pg.dir } },
        (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout, stderr }),
      );
    });
  }

  it("does not connect without --online", async () => {
    const r = await validate([]);
    expect(r.code).toBe(0);
    expect(pg.calls()).toEqual([]);
  });

  it("connects to the sources and reports their versions", async () => {
    const r = await validate(["--online", "--pg-bin-dir", pg.binDir]);
    expect(r.stderr).toBe("");
    expect(r.stdout).toMatch(/^source "db": PostgreSQL 18\.1 \(fake\), pg_dump 19\nok: 0 repos, 2 sources/);
    expect(r.code).toBe(0);
  });

  it("fails on a source that answers but cannot be backed up, at the source's place in the config", async () => {
    const r = await validate(["--online"], { RESCADE_PG_BIN_DIR: pg.binDir, FAKE_PG_SERVER_VERSION_NUM: "200000" });
    expect(r.stderr).toMatch(/rescade\.yaml:4:3: error: source "db": server 20, bundled pg_dump 19; .*update the image/);
    expect(r.code).toBe(1);
  });

  it("only warns about a source that does not answer", async () => {
    const r = await validate(["--online", "--pg-bin-dir", pg.binDir], { FAKE_PG_DOWN: "1" });
    expect(r.stderr).toMatch(/rescade\.yaml:4:3: warning: source "db": cannot connect to postgres at db\.local:5432: .*Connection refused/);
    expect(r.code).toBe(0);
  });

  it("does not go with --allow-missing-env", async () => {
    const r = await validate(["--online", "--allow-missing-env"]);
    expect(r.code).toBe(2);
  });
});

describe("--version", () => {
  it("prints the version of the package", async () => {
    const { version } = JSON.parse(await readFile(path.join(ROOT, "packages", "cli", "package.json"), "utf8")) as { version: string };
    for (const flag of ["--version", "-V"]) {
      const stdout = await new Promise<string>((resolve, reject) =>
        execFile(process.execPath, ["--conditions=source", "--import", "tsx", CLI, flag], { cwd: ROOT }, (err, out) =>
          err ? reject(err) : resolve(out),
        ),
      );
      expect(stdout).toBe(`rescade ${version}\n`);
    }
  });
});
