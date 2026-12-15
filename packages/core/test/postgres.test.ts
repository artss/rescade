import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Config, PostgresSource } from "../src/index.js";
import { checkSources } from "../src/index.js";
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
