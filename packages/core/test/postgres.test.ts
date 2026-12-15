import { existsSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Config, PostgresSource, RunOptions } from "../src/index.js";
import { checkSources, runCascade } from "../src/index.js";
import {
  isFatalConnectionError,
  parseCheckOutput,
  parseClientMajor,
  pgConnectionArgs,
  pgFailure,
  pgEnv,
  psqlCheckArgs,
  serverMajor,
} from "../src/sources/pg.js";
import { checkPostgres } from "../src/sources/postgres.js";
import { baseConfig, FAKE_RESTIC, FakeState } from "./helpers/fake.js";
import { FakePg } from "./helpers/fake-pg.js";

const pg = (extra: Partial<PostgresSource> = {}): PostgresSource => ({
  type: "postgres",
  host: "db.local",
  port: 5432,
  user: "app",
  password: "s3cret",
  databases: ["app"],
  tags: [],
  ...extra,
});

describe("client arguments and environment", () => {
  it("sets the connection itself and keeps other PG variables", () => {
    const env = pgEnv(
      { PATH: "/bin", PGHOST: "other", PGPASSWORD: "theirs", PGSERVICE: "x", PGSSLROOTCERT: "/ca.pem", UNSET: undefined },
      pg({ sslmode: "verify-full" }),
    );
    expect(env).toEqual({
      PATH: "/bin",
      PGSSLROOTCERT: "/ca.pem",
      PGCONNECT_TIMEOUT: "10",
      PGAPPNAME: "rescade",
      PGPASSWORD: "s3cret",
      PGSSLMODE: "verify-full",
    });
    expect(pgEnv({ PGCONNECT_TIMEOUT: "3" }, pg({ password: undefined }))).toEqual({ PGCONNECT_TIMEOUT: "3", PGAPPNAME: "rescade" });
  });

  it("never puts the password into the arguments and never waits for one", () => {
    const args = psqlCheckArgs(pg());
    expect(args.join(" ")).not.toContain("s3cret");
    expect(args).toContain("--no-password");
    expect(pgConnectionArgs(pg({ host: "-h" }), "app")).toEqual(["--host=-h", "--port=5432", "--username=app", "--no-password", "--dbname=app"]);
    expect(psqlCheckArgs(pg({ databases: "all" }))).toContain("--dbname=postgres");
    expect(psqlCheckArgs(pg({ databases: ["b", "a"] }))).toContain("--dbname=b");
  });

  it("reads versions", () => {
    expect(serverMajor(180001)).toBe(18);
    expect(serverMajor(100023)).toBe(10);
    expect(serverMajor(90624)).toBe(9.6);
    expect(parseClientMajor("pg_dump (PostgreSQL) 18.1")).toBe(18);
    expect(parseClientMajor("pg_dump (PostgreSQL) 19beta2")).toBe(19);
    expect(parseClientMajor("pg_dump (PostgreSQL) 17.6 (Debian 17.6-0+deb13u1)")).toBe(17);
    expect(parseClientMajor("something else")).toBeUndefined();
    expect(parseCheckOutput(["180001|18.1 (Debian)|f", "app", "postgres"])).toEqual({
      versionNum: 180001,
      version: "18.1 (Debian)",
      superuser: false,
      databases: ["app", "postgres"],
    });
    expect(parseCheckOutput(["nonsense"])).toBeUndefined();
  });

  it("takes the error line of a client program, not libpq's hint after it", () => {
    expect(pgFailure(['psql: error: connection to server at "db" failed: Connection refused', "\tIs the server running on that host?"])).toBe(
      'connection to server at "db" failed: Connection refused',
    );
    expect(pgFailure(["pg_dump: error: query failed: ERROR:  permission denied for table t"])).toBe("query failed: ERROR:  permission denied for table t");
    expect(pgFailure(["something", ""])).toBe("something");
    expect(pgFailure([])).toBeUndefined();
  });

  it("tells a wrong login from a server that is down", () => {
    expect(isFatalConnectionError('FATAL:  password authentication failed for user "app"')).toBe(true);
    expect(isFatalConnectionError('FATAL:  database "x" does not exist')).toBe(true);
    expect(isFatalConnectionError("FATAL:  no pg_hba.conf entry for host")).toBe(true);
    expect(isFatalConnectionError("Connection refused")).toBe(false);
    expect(isFatalConnectionError('could not translate host name "db" to address')).toBe(false);
    expect(isFatalConnectionError("FATAL:  the database system is starting up")).toBe(false);
  });
});

describe("online check", () => {
  let fake: FakePg;
  beforeEach(async () => {
    fake = await FakePg.create();
  });
  afterEach(async () => {
    await fake.remove();
  });

  const check = (source: PostgresSource, env: Record<string, string> = {}, timeoutMs?: number) =>
    checkPostgres({ name: "db", source, tools: { pgBinDir: fake.binDir }, env: fake.env(env), ...(timeoutMs ? { timeoutMs, killGraceMs: 200 } : {}) });

  it("connects with the password in the environment", async () => {
    const r = await check(pg(), { FAKE_PG_PASSWORD: "s3cret" });
    expect(r).toEqual({ ok: true, info: "PostgreSQL 18.1 (fake), pg_dump 19", warnings: [] });
    const calls = fake.calls();
    expect(calls.map((c) => c.program)).toEqual(["pg_dump", "psql"]);
    expect(calls[1]!.password).toBe("s3cret");
    expect(JSON.stringify(calls.map((c) => c.args))).not.toContain("s3cret");
  });

  it("refuses a server newer than the bundled pg_dump", async () => {
    const r = await check(pg(), { FAKE_PG_SERVER_VERSION_NUM: "190000", FAKE_PG_CLIENT_VERSION: "18.1" });
    expect(r).toEqual({
      ok: false,
      problem: "error",
      reason: "server 19, bundled pg_dump 18; pg_dump cannot dump a newer server, update the image (or the PostgreSQL client)",
    });
  });

  it("asks pg_dumpall for its version when it dumps the whole cluster, and warns about a login that is not a superuser", async () => {
    const r = await check(pg({ databases: "all" }), { FAKE_PG_SUPERUSER: "f" });
    expect(r).toEqual({
      ok: true,
      info: "PostgreSQL 18.1 (fake), pg_dumpall 19",
      warnings: ['"app" is not a superuser; pg_dumpall of the whole cluster will likely fail'],
    });
    expect(fake.calls()[0]!.program).toBe("pg_dumpall");
  });

  it("reports databases that are not there", async () => {
    const r = await check(pg({ databases: ["app", "wiki", "blog"] }));
    expect(r).toMatchObject({ ok: false, problem: "error", reason: 'no database "wiki", "blog" at db.local:5432 (or it does not allow connections)' });
    const first = await check(pg({ databases: ["wiki"] }));
    expect(first).toMatchObject({ ok: false, problem: "error", reason: expect.stringMatching(/database "wiki" does not exist/) });
  });

  it("calls a wrong password an error and a refused connection unreachable", async () => {
    expect(await check(pg(), { FAKE_PG_PASSWORD: "other" })).toMatchObject({
      ok: false,
      problem: "error",
      reason: expect.stringMatching(/^cannot connect to postgres at db\.local:5432: connection to server .*password authentication failed for user "app"$/),
    });
    expect(await check(pg(), { FAKE_PG_DOWN: "1" })).toMatchObject({ ok: false, problem: "unreachable" });
  });

  it("gives up on a server that does not answer", async () => {
    const r = await check(pg(), { FAKE_PG_HANG: "psql" }, 300);
    expect(r).toEqual({ ok: false, problem: "unreachable", reason: "postgres at db.local:5432 did not respond within 300ms" });
    expect(fake.sigterm()).toBe(true);
  });

  it("says how to find the client programs when they are missing", async () => {
    const r = await checkPostgres({ name: "db", source: pg(), tools: { pgBinDir: "/nonexistent" }, env: fake.env() });
    expect(r).toMatchObject({ ok: false, problem: "error", reason: expect.stringMatching(/^\/nonexistent\/pg_dump could not be started .*RESCADE_PG_BIN_DIR$/) });
  });

  it("checks every source that can be checked and sorts out the problems", async () => {
    const config: Config = {
      repos: {},
      cascades: {},
      notifications: {},
      sources: {
        files: { type: "files", include: ["/x"], exclude: [], tags: [], oneFileSystem: false, excludeCaches: false },
        good: pg(),
        missing: pg({ databases: ["nope"] }),
        all: pg({ databases: "all" }),
      },
    };
    const r = await checkSources(config, { tools: { pgBinDir: fake.binDir }, env: fake.env({ FAKE_PG_SUPERUSER: "f" }) });
    expect([...r.results.keys()].sort()).toEqual(["all", "good", "missing"]);
    expect(r.fatal).toEqual([expect.stringMatching(/^source "missing": cannot connect .*database "nope" does not exist$/)]);
    expect(r.unreachable).toEqual([]);
    expect(r.warnings).toEqual([expect.stringMatching(/^source "all": "app" is not a superuser/)]);
  });
});

describe("backup", () => {
  let fakePg: FakePg;
  let restic: FakeState;
  let staging: string;
  beforeEach(async () => {
    fakePg = await FakePg.create();
    restic = await FakeState.create();
    restic.writeRepo("/r/a", "pw-a");
    staging = path.join(restic.dir, "staging");
  });
  afterEach(async () => {
    await fakePg.remove();
    await restic.remove();
  });

  async function backup(source: PostgresSource, env: Record<string, string> = {}, extra: Partial<RunOptions> = {}) {
    const config: Config = {
      ...baseConfig({ c: { schedule: [], onBusy: "skip", steps: [{ type: "backup", source: "db", repo: "a", tags: ["nightly"] }] } }),
    };
    config.sources = { db: source };
    const logs: string[] = [];
    const result = await runCascade(config, "c", {
      restic: FAKE_RESTIC,
      env: { ...restic.env(), ...fakePg.env(env) },
      killGraceMs: 500,
      tools: { pgBinDir: fakePg.binDir, stagingDir: staging },
      onEvent: (e) => e.kind === "log" && logs.push(`${e.stream}: ${e.line}`),
      ...extra,
    });
    const snapshots = restic.readSnapshots("/r/a") as Array<{ id: string; paths: string[]; tags: string[] }>;
    return { result, step: result.steps[0]!, logs, snapshots };
  }

  const backupCalls = () => restic.calls().filter((c) => c.cmd === "backup");
  const dumpCalls = () => fakePg.calls().filter((c) => c.program !== "psql" && c.args[0] !== "--version");

  it("streams the dump of one database into one snapshot, the password only in the environment", async () => {
    const { result, step, logs, snapshots } = await backup(pg(), { FAKE_PG_PASSWORD: "s3cret" });
    expect(result.status).toBe("success");
    expect(step.summary).toMatchObject({ files_new: 2 });
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({ paths: ["/db/app.sql"], tags: ["source:db", "type:postgres", "nightly"] });
    expect(restic.readContents("/r/a", snapshots[0]!.id)).toEqual({
      "/db/app.sql": "-- dump of app at db.local\nSET transaction_timeout = 0;\n-- --format=plain\n-- --clean\n-- --if-exists\nSELECT 1;\n",
    });
    expect(backupCalls()[0]!.args).toEqual([
      "--json", "--stdin-from-command", "--stdin-filename", "db/app.sql",
      "--tag", "source:db", "--tag", "type:postgres", "--tag", "nightly",
      "--", path.join(fakePg.binDir, "pg_dump"), "--format=plain", "--clean", "--if-exists",
      "--host=db.local", "--port=5432", "--username=app", "--no-password", "--dbname=app",
    ]);
    expect(JSON.stringify(restic.calls().map((c) => c.args))).not.toContain("s3cret");
    expect(dumpCalls()).toMatchObject([{ program: "pg_dump", password: "s3cret" }]);
    expect(logs).toContain("info: db.local:5432: PostgreSQL 18.1 (fake), pg_dump 19");
    expect(logs).toContain('info: pg_dump of database "app" into /db/app.sql');
  });

  it("dumps the whole cluster with pg_dumpall into all.sql", async () => {
    const { result, snapshots } = await backup(pg({ databases: "all", user: "postgres" }));
    expect(result.status).toBe("success");
    expect(snapshots[0]).toMatchObject({ paths: ["/db/all.sql"] });
    expect(restic.readContents("/r/a", snapshots[0]!.id)?.["/db/all.sql"]).toMatch(/^-- dump of the cluster at db\.local\nSET transaction_timeout = 0;\n-- --clean\n-- --if-exists\n/);
    expect(dumpCalls().map((c) => c.program)).toEqual(["pg_dumpall"]);
    expect(backupCalls()[0]!.args).toContain(path.join(fakePg.binDir, "pg_dumpall"));
  });

  it("dumps several databases into the staging directory and backs them up as one snapshot", async () => {
    const source = pg({ databases: ["app", "wiki"] });
    const env = { FAKE_PG_DATABASES: "postgres,app,wiki" };
    const first = await backup(source, env);
    expect(first.result.status).toBe("success");
    const [snap] = first.snapshots;
    expect(snap).toMatchObject({ paths: [path.join(staging, "a", "db")], tags: ["source:db", "type:postgres", "nightly"] });
    expect(restic.readNodes("/r/a", snap!.id).map((n) => n.path)).toEqual(["/db", "/db/app.sql", "/db/wiki.sql"]);
    expect(Object.keys(restic.readContents("/r/a", snap!.id)!)).toEqual(["/db/app.sql", "/db/wiki.sql"]);
    expect(backupCalls()[0]!.args).toEqual(["--json", "--tag", "source:db", "--tag", "type:postgres", "--tag", "nightly", "--", "db"]);
    expect(dumpCalls().map((c) => [c.program, c.args.find((a) => a.startsWith("--file="))])).toEqual([
      ["pg_dump", `--file=${path.join(staging, "a", "db", "app.sql")}`],
      ["pg_dump", `--file=${path.join(staging, "a", "db", "wiki.sql")}`],
    ]);
    // the dumps are gone, the path in the snapshot is the same next time (restic finds the parent by it)
    expect(existsSync(path.join(staging, "a", "db"))).toBe(false);
    const second = await backup(source, env);
    expect(second.snapshots.map((s) => s.paths)).toEqual([snap!.paths, snap!.paths]);
  });

  it("fails without a snapshot when pg_dump fails, with pg_dump's error as the reason", async () => {
    const { result, step, logs, snapshots } = await backup(pg(), { FAKE_PG_DUMP_FAIL: "app" });
    expect(result.status).toBe("failed");
    expect(step).toMatchObject({
      status: "failed",
      exitCode: 1,
      reason: "pg_dump failed (exit code 1): query failed: ERROR:  permission denied for table secret",
    });
    expect(snapshots).toEqual([]);
    expect(logs).toContain(`stderr: subprocess ${path.join(fakePg.binDir, "pg_dump")}: pg_dump: error: query failed: ERROR:  permission denied for table secret`);
  });

  it("fails without a snapshot when one of several dumps fails, and cleans up", async () => {
    const { step, snapshots } = await backup(pg({ databases: ["app", "wiki"] }), { FAKE_PG_DATABASES: "postgres,app,wiki", FAKE_PG_DUMP_FAIL: "wiki" });
    expect(step).toMatchObject({
      status: "failed",
      exitCode: 1,
      reason: 'pg_dump of database "wiki" failed (exit code 1): query failed: ERROR:  permission denied for table secret',
    });
    expect(snapshots).toEqual([]);
    expect(backupCalls()).toEqual([]);
    expect(existsSync(path.join(staging, "a", "db"))).toBe(false);
  });

  it("does not dump a server newer than pg_dump", async () => {
    const { step } = await backup(pg(), { FAKE_PG_SERVER_VERSION_NUM: "200001" });
    expect(step).toMatchObject({ status: "failed", reason: expect.stringMatching(/^server 20, bundled pg_dump 19; /) });
    expect(backupCalls()).toEqual([]);
  });

  it("needs a staging directory for several databases", async () => {
    const { step } = await backup(pg({ databases: ["app", "wiki"] }), { FAKE_PG_DATABASES: "postgres,app,wiki" }, { tools: { pgBinDir: fakePg.binDir } });
    expect(step).toMatchObject({ status: "failed", reason: expect.stringMatching(/need a staging directory/) });
  });

  for (const databases of [["app"], ["app", "wiki"]]) {
    it(`stops pg_dump and restic when cancelled mid-dump (${databases.length} database${databases.length === 1 ? "" : "s"})`, async () => {
      const ac = new AbortController();
      const dumping = (async () => {
        while (!dumpCalls().length) await new Promise((r) => setTimeout(r, 20));
        ac.abort();
      })();
      const { result, snapshots } = await backup(pg({ databases }), { FAKE_PG_DATABASES: "postgres,app,wiki", FAKE_PG_HANG: "pg_dump" }, { signal: ac.signal });
      await dumping;
      expect(result.status).toBe("cancelled");
      expect(fakePg.sigterm()).toBe(true);
      expect(snapshots).toEqual([]);
      expect(existsSync(path.join(staging, "a", "db"))).toBe(false);
    });
  }
});
