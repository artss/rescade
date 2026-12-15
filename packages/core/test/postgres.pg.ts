// Postgres sources against real servers and a real restic. Run through scripts/pg-test.sh (`pnpm test:pg`): it starts
// the servers (postgres:10, 16, 19 by default) and runs this in a container with the PostgreSQL clients 17 and 19.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkSources, runCascade, type Config, type PostgresSource, type Step } from "../src/index.js";
import { repo } from "./helpers/fake.js";

const RESTIC = process.env.RESCADE_RESTIC ?? "restic";
const BIN = process.env.RESCADE_PG_BIN_DIR!;
const OLD_BIN = process.env.RESCADE_PG_OLD_BIN_DIR!;
const SUPER_PASSWORD = process.env.RESCADE_PG_PASSWORD ?? "postgres";
/** "10=pg10,16=pg16,19=pg19": server major -> host name. */
const SERVERS = (process.env.RESCADE_PG_SERVERS ?? "")
  .split(",")
  .filter(Boolean)
  .map((s) => {
    const [major, host] = s.split("=") as [string, string];
    return { major: Number(major), host };
  });

let dir: string;
let env: Record<string, string>;

/** psql as the superuser, or as `user` with `password`; throws with psql's stderr on failure. */
function psql(host: string, db: string, sql: string, user = "postgres", password = SUPER_PASSWORD): string {
  const r = spawnSync(path.join(BIN, "psql"), ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-h", host, "-U", user, "-d", db], {
    input: sql,
    env: { ...process.env, PGPASSWORD: password, PGCONNECT_TIMEOUT: "5" },
  });
  if (r.status !== 0) throw new Error(`psql on ${host}/${db} failed: ${r.stderr.toString()}`);
  return r.stdout.toString();
}

async function waitFor(host: string): Promise<void> {
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      psql(host, "postgres", "SELECT 1");
      return;
    } catch (e) {
      // the image's entrypoint restarts the server once after initdb: keep asking until a minute and a half is gone
      if (Date.now() > deadline) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

beforeAll(async () => {
  if (SERVERS.length === 0) throw new Error("no servers: run this through scripts/pg-test.sh");
  dir = await mkdtemp(path.join(os.tmpdir(), "rescade-pg-"));
  env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, RESTIC_CACHE_DIR: path.join(dir, "cache") };
  for (const { host } of SERVERS) {
    await waitFor(host);
    psql(
      host,
      "postgres",
      `DROP DATABASE IF EXISTS app; DROP DATABASE IF EXISTS wiki; DROP DATABASE IF EXISTS app_copy; DROP ROLE IF EXISTS app;
       CREATE ROLE app LOGIN PASSWORD 'apppw';
       CREATE DATABASE app OWNER app; CREATE DATABASE wiki OWNER app;`,
    );
    psql(host, "app", "CREATE TABLE items (id int PRIMARY KEY, name text); INSERT INTO items SELECT g, 'item ' || g FROM generate_series(1, 1000) g;", "app", "apppw");
    psql(host, "wiki", "CREATE TABLE pages (title text); INSERT INTO pages VALUES ('Home'), ('About');", "app", "apppw");
  }
});
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

function source(host: string, databases: string[] | "all", over: Partial<PostgresSource> = {}): PostgresSource {
  return { type: "postgres", host, port: 5432, user: "app", password: "apppw", databases, tags: [], ...over };
}

function config(sources: Record<string, PostgresSource>, steps: Step[]): Config {
  return {
    repos: { r: repo(path.join(dir, "repo"), { retention: { last: 1 } }) },
    sources,
    cascades: { c: { schedule: [], onBusy: "skip", steps } },
    notifications: {},
  };
}

const tools = (bin = BIN) => ({ pgBinDir: bin, stagingDir: path.join(dir, "staging") });

function restic(args: string[]): string {
  return execFileSync(RESTIC, args, {
    env: { ...env, RESTIC_REPOSITORY: path.join(dir, "repo"), RESTIC_PASSWORD: "pw-repo" },
    maxBuffer: 64 * 1024 * 1024,
  }).toString();
}

describe.each(SERVERS)("PostgreSQL $major", ({ major, host }) => {
  const name = `pg${major}`;

  it("passes the online check with the bundled client, and names the server's version", async () => {
    const cfg = config(
      { one: source(host, ["app", "wiki"]), all: source(host, "all", { user: "postgres", password: SUPER_PASSWORD }) },
      [],
    );
    const r = await checkSources(cfg, { tools: tools(), env: process.env });
    expect(r.fatal).toEqual([]);
    expect(r.unreachable).toEqual([]);
    expect(r.warnings).toEqual([]);
    for (const n of ["one", "all"]) {
      const res = r.results.get(n);
      expect(res).toMatchObject({ ok: true });
      expect(res?.ok && res.info).toMatch(new RegExp(`^PostgreSQL ${major}\\.\\d+ .*, pg_dump(all)? 19$`));
    }
  });

  it("refuses a wrong password, a missing database, and dumping all without a superuser only warns", async () => {
    const cfg = config(
      {
        badpw: source(host, ["app"], { password: "nope" }),
        gone: source(host, ["app", "nosuch"]),
        notsuper: source(host, "all"),
      },
      [],
    );
    const r = await checkSources(cfg, { tools: tools(), env: process.env });
    expect(r.results.get("badpw")).toMatchObject({ ok: false, problem: "error", reason: expect.stringContaining("password authentication failed") });
    expect(r.results.get("gone")).toMatchObject({ ok: false, problem: "error", reason: expect.stringContaining('no database "nosuch"') });
    expect(r.results.get("notsuper")).toMatchObject({ ok: true, warnings: [expect.stringContaining("superuser")] });
  });

  it("backs up one database, the cluster and two databases, and the dumps load into a new database", async () => {
    const sources = {
      [`${name}-app`]: source(host, ["app"]),
      [`${name}-both`]: source(host, ["app", "wiki"]),
      [`${name}-all`]: source(host, "all", { user: "postgres", password: SUPER_PASSWORD }),
    };
    const steps: Step[] = Object.keys(sources).map((s) => ({ type: "backup", source: s, repo: "r", tags: [] }));
    const logs: string[] = [];
    const result = await runCascade(config(sources, steps), "c", {
      restic: RESTIC,
      env,
      tools: tools(),
      onEvent: (e) => {
        if (e.kind === "log") logs.push(`${e.index} ${e.stream}: ${e.line}`);
      },
    });
    expect(result.steps.map((s) => [s.status, s.reason])).toEqual([
      ["success", undefined],
      ["success", undefined],
      ["success", undefined],
    ]);
    expect(await readdir(path.join(dir, "staging", "r"))).toEqual([]);

    const files = (s: string) =>
      restic(["ls", "latest", "--tag", `source:${s}`]).trim().split("\n").slice(1);
    expect(files(`${name}-app`)).toEqual([`/${name}-app`, `/${name}-app/app.sql`]);
    expect(files(`${name}-both`)).toEqual([`/${name}-both`, `/${name}-both/app.sql`, `/${name}-both/wiki.sql`]);
    expect(files(`${name}-all`)).toEqual([`/${name}-all`, `/${name}-all/all.sql`]);

    const all = restic(["dump", "latest", `/${name}-all/all.sql`, "--tag", `source:${name}-all`]);
    expect(all).toContain("CREATE ROLE app;");
    expect(all).toContain("CREATE DATABASE wiki");

    // what restore will have to do (stage 5): pg_dump 19 sets transaction_timeout, which servers before 17 do not know
    let dump = restic(["dump", "latest", `/${name}-app/app.sql`, "--tag", `source:${name}-app`]);
    expect(dump).toContain("SET transaction_timeout = 0;");
    if (major < 17) dump = dump.replace(/^SET transaction_timeout = 0;\n/m, "");
    psql(host, "postgres", "CREATE DATABASE app_copy OWNER app");
    psql(host, "app_copy", dump, "app", "apppw");
    expect(psql(host, "app_copy", "SELECT count(*), max(name) FROM items").trim()).toBe("1000|item 999");
  });

  it("fails with pg_dump's own error and saves no snapshot when a table cannot be read", async () => {
    psql(host, "app", "CREATE TABLE IF NOT EXISTS secret (x int); REVOKE ALL ON secret FROM app;", "postgres");
    psql(host, "app", "ALTER TABLE secret OWNER TO postgres;", "postgres");
    const before = restic(["snapshots", "--json", "--tag", `source:${name}-locked`]);
    const result = await runCascade(
      config({ [`${name}-locked`]: source(host, ["app"]) }, [{ type: "backup", source: `${name}-locked`, repo: "r", tags: [] }]),
      "c",
      { restic: RESTIC, env, tools: tools() },
    );
    psql(host, "app", "DROP TABLE secret;", "postgres");
    expect(result.steps[0]).toMatchObject({
      status: "failed",
      exitCode: 1,
      reason: expect.stringMatching(/^pg_dump failed \(exit code 1\): .*permission denied for (table|relation) secret/),
    });
    expect(restic(["snapshots", "--json", "--tag", `source:${name}-locked`])).toBe(before);
  });
});

describe("the client older than the server", () => {
  const newest = SERVERS.filter((s) => s.major > 17);
  it.skipIf(newest.length === 0)("is refused before dumping, with both versions named", async () => {
    const { major, host } = newest[0]!;
    const r = await checkSources(config({ db: source(host, ["app"]) }, []), { tools: tools(OLD_BIN), env: process.env });
    expect(r.results.get("db")).toMatchObject({
      ok: false,
      problem: "error",
      reason: expect.stringMatching(new RegExp(`^server ${major}, bundled pg_dump 17;`)),
    });
  });
});

describe("a server that does not answer", () => {
  it("is unreachable, not an error", async () => {
    const r = await checkSources(config({ db: source("pg-nowhere.invalid", ["app"]) }, []), { tools: tools(), env: process.env });
    expect(r.fatal).toEqual([]);
    expect(r.unreachable).toEqual([expect.stringMatching(/^source "db": cannot connect to postgres at pg-nowhere\.invalid:5432: /)]);
  });
});
