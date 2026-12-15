// Postgres sources against real servers and a real restic. Run through scripts/pg-test.sh (`pnpm test:pg`): it starts
// the servers (postgres:10, 16, 19 by default) and runs this in a container with the PostgreSQL clients 17 and 19.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkSources,
  restoreStep,
  runCascade,
  runRestore,
  type Config,
  type PostgresSource,
  type RestoreRequest,
  type Step,
} from "../src/index.js";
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

/** Restores into a source of `sources`, with the snapshots the backups above made in the repo. */
async function restore(sources: Record<string, PostgresSource>, request: Omit<RestoreRequest, "repo">) {
  const cfg = config(sources, []);
  const logs: string[] = [];
  const result = await runRestore(cfg, restoreStep({ repo: "r", ...request }, { config: cfg }), {
    restic: RESTIC,
    env,
    tools: tools(),
    onEvent: (e) => {
      if (e.kind === "log") logs.push(`${e.stream}: ${e.line}`);
    },
  });
  return { step: result.steps[0]!, logs };
}
const latest = (source: string) =>
  (JSON.parse(restic(["snapshots", "--json", "--latest", "1", "--tag", `source:${source}`])) as Array<{ id: string }>)[0]!.id;
const items = (host: string) => psql(host, "app", "SELECT count(*) FROM items", "app", "apppw").trim();

describe.each(SERVERS)("restore into PostgreSQL $major", ({ major, host }) => {
  const name = `pg${major}`;

  it("puts a database back over the one there only when allowed", async () => {
    const sources = { [`${name}-app`]: source(host, ["app"]) };
    psql(host, "app", "DELETE FROM items WHERE id > 10", "app", "apppw");
    const refused = await restore(sources, { snapshot: latest(`${name}-app`), toSource: `${name}-app` });
    expect(refused.step).toMatchObject({ status: "failed", reason: expect.stringMatching(/^database "app" \(1 tables, views and sequences\) not empty/) });
    expect(items(host)).toBe("10");

    const { step, logs } = await restore(sources, { snapshot: latest(`${name}-app`), toSource: `${name}-app`, allowNonEmpty: true });
    expect(step).toMatchObject({ status: "success" });
    expect(items(host)).toBe("1000");
    if (major < 17) expect(logs).toContainEqual(expect.stringContaining("does not know transaction_timeout"));
  });

  it("puts two databases back one after another", async () => {
    const sources = { [`${name}-both`]: source(host, ["app", "wiki"]) };
    psql(host, "wiki", "DELETE FROM pages", "app", "apppw");
    const { step } = await restore(sources, { snapshot: latest(`${name}-both`), toSource: `${name}-both`, allowNonEmpty: true });
    expect(step).toMatchObject({ status: "success" });
    expect(psql(host, "wiki", "SELECT string_agg(title, ',' ORDER BY title) FROM pages", "app", "apppw").trim()).toBe("About,Home");
  });

  it(major >= 15 ? "loads the whole cluster past the errors about its own login" : "refuses the whole cluster", async () => {
    const sources = { [`${name}-all`]: source(host, "all", { user: "postgres", password: SUPER_PASSWORD }) };
    // a database made after the dump (app_copy, owned by app) would keep its owner from being dropped: a warning
    psql(host, "postgres", "DROP DATABASE IF EXISTS app_copy; DROP DATABASE wiki");
    const { step, logs } = await restore(sources, { snapshot: latest(`${name}-all`), toSource: `${name}-all`, allowNonEmpty: true });
    if (major < 15) {
      expect(step).toMatchObject({ status: "failed", reason: expect.stringMatching(new RegExp(`^the dump of a whole cluster cannot be loaded into PostgreSQL ${major} `)) });
      psql(host, "postgres", "CREATE DATABASE wiki OWNER app");
      expect(psql(host, "template1", "SELECT 1").trim()).toBe("1");
      return;
    }
    expect(step.reason ?? "").toBe("");
    expect(step).toMatchObject({ status: "success" });
    expect(logs).toContain("info: expected: ERROR: current user cannot be dropped");
    expect(psql(host, "wiki", "SELECT count(*) FROM pages", "app", "apppw").trim()).toBe("2");
    expect(items(host)).toBe("1000");
  });
});

describe("moving a database to a newer server", () => {
  const [oldest, newest] = [SERVERS[0], SERVERS.at(-1)];
  const moving = oldest !== undefined && newest !== undefined && oldest.major < 15 && newest.major >= 15;
  it.skipIf(!moving)("loads a dump of a server before 15 into a newer one as a superuser, not as the owner", async () => {
    const from = `pg${oldest!.major}-app`;
    const into = `pg${newest!.major}-app`;
    const sources = {
      [from]: source(oldest!.host, ["app"]),
      [into]: source(newest!.host, ["app"]),
      [`${into}-su`]: source(newest!.host, ["app"], { user: "postgres", password: SUPER_PASSWORD }),
    };
    psql(newest!.host, "app", "DROP TABLE items", "app", "apppw");
    // before 15 the schema public belonged to postgres, and the dump says so; since 15 it is the database owner's
    const asOwner = await restore(sources, { snapshot: latest(from), toSource: into });
    expect(asOwner.step).toMatchObject({
      status: "failed",
      reason: `loading /${from}/app.sql into database "app" failed (psql exit code 3): must be able to SET ROLE "postgres"`,
    });
    expect(asOwner.logs).toContain(`info: snapshot ${latest(from).slice(0, 8)} is of source "${from}", restoring it into source "${into}"`);

    const { step } = await restore(sources, { snapshot: latest(from), toSource: `${into}-su` });
    expect(step.reason ?? "").toBe("");
    expect(items(newest!.host)).toBe("1000");
    expect(psql(newest!.host, "app", "SELECT tableowner FROM pg_tables WHERE tablename = 'items'").trim()).toBe("app");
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
