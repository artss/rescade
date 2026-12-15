import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  resolveSnapshot,
  restoreStep,
  runCascade,
  runRestore,
  snapshotKind,
  type Config,
  type FilesSource,
  type PostgresSource,
  type RestoreRequest,
} from "../src/index.js";
import { overlap } from "../src/sources/files.js";
import { dropLines } from "../src/sources/pg.js";
import { baseConfig, FAKE_RESTIC, FakeState } from "./helpers/fake.js";
import { FakePg } from "./helpers/fake-pg.js";

let fake: FakeState;
beforeEach(async () => {
  fake = await FakeState.create();
  fake.writeRepo("/r/a", "pw-a");
});
afterEach(async () => {
  await fake.remove();
});

const hex = (c: string) => c.repeat(64);
const snap = (id: string, time: string, tags: string[] | undefined, paths = ["/x"]) => ({
  id,
  short_id: id.slice(0, 8),
  time,
  paths,
  hostname: "h",
  ...(tags === undefined ? {} : { tags }),
});
const ctx = () => ({ binary: FAKE_RESTIC, env: fake.env(), repos: baseConfig().repos });

describe("finding the snapshot", () => {
  beforeEach(() => {
    fake.writeSnapshots("/r/a", [
      snap(hex("1"), "2026-12-01T10:00:00Z", ["source:db", "type:postgres"]),
      snap(hex("2"), "2026-12-02T10:00:00Z", ["source:home", "type:files"]),
      snap(hex("3"), "2026-12-03T10:00:00Z", ["source:db", "type:postgres"]),
      snap(hex("4"), "2026-11-01T10:00:00Z", undefined),
    ]);
  });

  it("takes the newest snapshot of a source for latest", async () => {
    expect(await resolveSnapshot(ctx(), "a", "latest", "db")).toMatchObject({ ok: true, value: { id: hex("3") } });
    expect(await resolveSnapshot(ctx(), "a", "latest", "home")).toMatchObject({ ok: true, value: { id: hex("2") } });
    expect(await resolveSnapshot(ctx(), "a", "latest", "gone")).toEqual({
      ok: false,
      problem: "not-found",
      reason: 'no snapshots of source "gone" in repo "a"',
    });
  });

  it("refuses latest without a source when the repo holds several", async () => {
    expect(await resolveSnapshot(ctx(), "a", "latest")).toEqual({
      ok: false,
      problem: "not-found",
      reason: 'repo "a" has snapshots of several sources ((untagged), db, home): name one (--source)',
    });
  });

  it("takes the newest snapshot for latest when the repo holds one source", async () => {
    fake.writeSnapshots("/r/a", [snap(hex("5"), "2026-12-01T10:00:00Z", undefined), snap(hex("6"), "2026-12-05T10:00:00Z", undefined)]);
    expect(await resolveSnapshot(ctx(), "a", "latest")).toMatchObject({ ok: true, value: { id: hex("6") } });
  });

  it("finds an id by its prefix and checks its source when one is named", async () => {
    expect(await resolveSnapshot(ctx(), "a", "11111111")).toMatchObject({ ok: true, value: { id: hex("1"), tags: ["source:db", "type:postgres"] } });
    expect(await resolveSnapshot(ctx(), "a", "11111111", "home")).toMatchObject({
      ok: false,
      reason: 'snapshot 11111111 is not of source "home"',
    });
    expect(await resolveSnapshot(ctx(), "a", "99999999")).toMatchObject({ ok: false, problem: "not-found" });
    expect(await resolveSnapshot(ctx(), "a", "nope")).toMatchObject({ ok: false, problem: "not-found" });
  });

  it("takes a snapshot without a type tag for files", () => {
    expect(snapshotKind(["source:db", "type:postgres"])).toBe("postgres");
    expect(snapshotKind(["source:home"])).toBe("files");
    expect(snapshotKind(undefined)).toBe("files");
  });
});

describe("helpers", () => {
  it("restores what both the snapshot and the include paths cover", () => {
    expect(overlap(["/host"], ["/host/etc", "/host/home/"])).toEqual(["/host/etc", "/host/home"]);
    expect(overlap(["/host/etc", "/srv"], ["/host"])).toEqual(["/host/etc"]);
    expect(overlap(["/a"], ["/b"])).toEqual([]);
    expect(overlap(["/a", "/a/b"], ["/"])).toEqual(["/a"]);
  });

  it("drops whole lines from a stream, across chunks and characters cut in two", async () => {
    const t = dropLines((l) => l === "SET transaction_timeout = 0;");
    const out: Buffer[] = [];
    t.on("data", (c: Buffer) => out.push(c));
    const text = "-- ünïcode\nSET transaction_timeout = 0;\nSELECT 'ä';\nlast";
    const bytes = Buffer.from(text);
    const input = new PassThrough();
    input.pipe(t);
    for (let i = 0; i < bytes.length; i += 3) input.write(bytes.subarray(i, i + 3));
    input.end();
    await new Promise((r) => t.on("end", r));
    expect(Buffer.concat(out).toString()).toBe("-- ünïcode\nSELECT 'ä';\nlast");
  });
});

describe("restore into a files source", () => {
  let src: string;
  let config: Config;
  const ID = hex("a");
  beforeEach(async () => {
    src = path.join(fake.dir, "src");
    const nodes = [src, `${src}/etc`, `${src}/etc/hosts`, `${src}/home`, `${src}/home/notes`].map((p) => ({
      name: path.basename(p),
      type: p.endsWith("hosts") || p.endsWith("notes") ? "file" : "dir",
      path: p,
    }));
    fake.writeSnapshots("/r/a", [snap(ID, "2026-12-01T10:00:00Z", ["source:s", "type:files"], [src])], { [ID]: nodes });
    config = baseConfig();
    const s = config.sources.s as FilesSource;
    config.sources.s = { ...s, include: [`${src}/etc`] };
  });

  const restore = async (request: Partial<RestoreRequest> = {}) => {
    const logs: string[] = [];
    const step = restoreStep({ repo: "a", snapshot: "aaaaaaaa", toSource: "s", ...request }, { config });
    const result = await runRestore(config, step, {
      restic: FAKE_RESTIC,
      env: fake.env(),
      onEvent: (e) => e.kind === "log" && logs.push(`${e.stream}: ${e.line}`),
    });
    return { step, result, logs, restoreCalls: fake.calls().filter((c) => c.cmd === "restore") };
  };

  it("restores into / only what the source includes, and describes it so", async () => {
    const { step, result, restoreCalls } = await restore();
    expect(step).toMatchObject({ target: "/", toSource: "s", allowNonEmpty: false, paths: [] });
    expect(result.steps[0]).toMatchObject({ status: "success", label: "restore aaaaaaaa from a -> source s" });
    expect(restoreCalls[0]?.args).toEqual(["--json", "--target", "/", "--include", `${src}/etc`, "--", ID]);
    expect(readFileSync(`${src}/etc/hosts`, "utf8")).toBe(`${src}/etc/hosts`);
    expect(existsSync(`${src}/home`)).toBe(false);
  });

  it("refuses a place that holds something unless allowed", async () => {
    await mkdir(`${src}/etc`, { recursive: true });
    await writeFile(`${src}/etc/passwd`, "root");
    const refused = await restore();
    expect(refused.result.steps[0]).toMatchObject({
      status: "failed",
      reason: `${src}/etc not empty: restoring overwrites what is there (allow it with --allow-non-empty)`,
    });
    expect(refused.restoreCalls).toEqual([]);
    const allowed = await restore({ allowNonEmpty: true });
    expect(allowed.result.status).toBe("success");
    expect(readFileSync(`${src}/etc/passwd`, "utf8")).toBe("root");
  });

  it("restores the asked paths within the source, and nothing outside it", async () => {
    const some = await restore({ paths: [`${src}/etc/hosts`] });
    expect(some.restoreCalls[0]?.args).toContain(`${src}/etc/hosts`);
    const outside = await restore({ paths: [`${src}/home`] });
    expect(outside.result.steps[0]).toMatchObject({ status: "failed", reason: 'nothing of the given paths is within the include paths of source "s"' });
  });

  it("refuses a snapshot of another type", async () => {
    fake.writeSnapshots("/r/a", [snap(ID, "2026-12-01T10:00:00Z", ["source:db", "type:postgres"], ["/db/app.sql"])]);
    const { result } = await restore();
    expect(result.steps[0]).toMatchObject({ status: "failed", reason: 'snapshot aaaaaaaa is of type postgres, source "s" is files' });
  });
});

describe("restore into a postgres source", () => {
  let pg: FakePg;
  beforeEach(async () => {
    pg = await FakePg.create();
  });
  afterEach(async () => {
    await pg.remove();
  });

  const source = (databases: string[] | "all", over: Partial<PostgresSource> = {}): PostgresSource => ({
    type: "postgres",
    host: "db.local",
    port: 5432,
    user: "app",
    password: "pw",
    databases,
    tags: [],
    ...over,
  });
  const configWith = (sources: Record<string, PostgresSource>): Config => {
    const config = baseConfig({
      c: { schedule: [], onBusy: "skip", steps: Object.keys(sources).map((s) => ({ type: "backup", source: s, repo: "a", tags: [] })) },
    });
    config.sources = { ...config.sources, ...sources };
    return config;
  };
  const tools = () => ({ pgBinDir: pg.binDir, stagingDir: path.join(fake.dir, "staging") });

  /** Backs the sources up (with the fakes), then restores the newest snapshot of `from` into `into`. */
  async function backupThenRestore(
    sources: Record<string, PostgresSource>,
    from: string,
    into: string,
    request: Partial<RestoreRequest> = {},
    env: Record<string, string> = {},
  ) {
    const config = configWith(sources);
    const pgEnv = pg.env({ FAKE_PG_DATABASES: "postgres,app,wiki", ...env });
    const backup = await runCascade(config, "c", { restic: FAKE_RESTIC, env: { ...fake.env(), ...pg.env({ FAKE_PG_DATABASES: "postgres,app,wiki" }) }, tools: tools() });
    expect(backup.status).toBe("success");
    const found = await resolveSnapshot({ ...ctx(), repos: config.repos }, "a", "latest", from);
    if (!found.ok) throw new Error(found.reason);
    const logs: string[] = [];
    const step = restoreStep({ repo: "a", snapshot: found.value.shortId, toSource: into, ...request }, { config });
    const result = await runRestore(config, step, {
      restic: FAKE_RESTIC,
      env: { ...fake.env(), ...pgEnv },
      killGraceMs: 500,
      tools: tools(),
      onEvent: (e) => e.kind === "log" && logs.push(`${e.stream}: ${e.line}`),
    });
    const loads = pg.calls().filter((c) => c.program === "psql" && !c.args.some((a) => a === "--command"));
    return { step, result, logs, loads, outcome: result.steps[0]! };
  }

  it("loads one database in one transaction, the password only in the environment", async () => {
    const { step, outcome, loads, logs } = await backupThenRestore({ db: source(["app"]) }, "db", "db");
    expect(step.target).toBe("app@db.local:5432");
    expect(outcome).toMatchObject({ status: "success", label: expect.stringMatching(/^restore \w{8} from a -> source db$/) });
    expect(loads).toHaveLength(1);
    expect(loads[0]).toMatchObject({ password: "pw" });
    expect(loads[0]?.args).toEqual([
      "--no-psqlrc",
      "--quiet",
      "--output=/dev/null",
      "--set=ON_ERROR_STOP=1",
      "--single-transaction",
      "--host=db.local",
      "--port=5432",
      "--username=app",
      "--no-password",
      "--dbname=app",
    ]);
    expect(pg.loaded("app")).toMatch(/^-- dump of app at db\.local\nSET transaction_timeout = 0;\n/);
    expect(logs).toContain("info: loading /db/app.sql into database \"app\" (1 of 1)");
  });

  it("leaves transaction_timeout out for a server before 17", async () => {
    const { outcome, logs } = await backupThenRestore({ db: source(["app"]) }, "db", "db", {}, { FAKE_PG_SERVER_VERSION_NUM: "100023" });
    expect(outcome.status).toBe("success");
    expect(pg.loaded("app")).toMatch(/^-- dump of app at db\.local\n-- --format=plain\n/);
    expect(logs).toContain('info: PostgreSQL 10 does not know transaction_timeout: the dumps go in without "SET transaction_timeout = 0;"');
  });

  it("loads several databases one after another, or only the asked ones", async () => {
    const all = await backupThenRestore({ db: source(["app", "wiki"]) }, "db", "db");
    expect(all.outcome.status).toBe("success");
    expect(all.loads.map((c) => c.args.at(-1))).toEqual(["--dbname=app", "--dbname=wiki"]);
    const one = await backupThenRestore({ db: source(["app", "wiki"]) }, "db", "db", { paths: ["/db/wiki.sql"] });
    expect(one.loads.slice(2).map((c) => c.args.at(-1))).toEqual(["--dbname=wiki"]);
    const unknown = await backupThenRestore({ db: source(["app", "wiki"]) }, "db", "db", { paths: ["/db/nope.sql"] });
    expect(unknown.outcome).toMatchObject({ status: "failed", reason: expect.stringMatching(/^no dump \/db\/nope\.sql in snapshot \w{8} \(it has \/db\/app\.sql, \/db\/wiki\.sql\)$/) });
  });

  it("refuses a database that holds something unless allowed, before loading anything", async () => {
    const refused = await backupThenRestore({ db: source(["app", "wiki"]) }, "db", "db", {}, { FAKE_PG_RELATIONS: "wiki=4" });
    expect(refused.outcome).toMatchObject({
      status: "failed",
      reason: 'database "wiki" (4 tables, views and sequences) not empty: the dump drops and creates its objects there (allow it with --allow-non-empty)',
    });
    expect(refused.loads).toEqual([]);
    const allowed = await backupThenRestore({ db: source(["app", "wiki"]) }, "db", "db", { allowNonEmpty: true }, { FAKE_PG_RELATIONS: "wiki=4" });
    expect(allowed.outcome.status).toBe("success");
  });

  it("restores a snapshot of one source into another of the same type", async () => {
    const { outcome, logs } = await backupThenRestore({ prod: source(["app"]), staging: source(["app"], { host: "staging.local" }) }, "prod", "staging");
    expect(outcome.status).toBe("success");
    expect(logs).toContainEqual(expect.stringMatching(/^info: snapshot \w{8} is of source "prod", restoring it into source "staging"$/));
    expect(pg.calls().filter((c) => c.program === "psql").at(-1)?.args).toContain("--host=staging.local");
  });

  it("refuses databases the source does not cover or the server does not have", async () => {
    const other = await backupThenRestore({ prod: source(["wiki"]), small: source(["app"]) }, "prod", "small");
    expect(other.outcome).toMatchObject({ status: "failed", reason: 'database "wiki" is not one of source "small"' });
    const missing = await backupThenRestore({ db: source(["app"]) }, "db", "db", {}, { FAKE_PG_DATABASES: "postgres" });
    expect(missing.outcome).toMatchObject({ status: "failed", reason: expect.stringContaining("cannot connect") });
    const gone = await backupThenRestore({ any: source("all", { user: "postgres" }), db: source(["wiki"]) }, "db", "any", {}, { FAKE_PG_DATABASES: "postgres,app" });
    expect(gone.outcome).toMatchObject({
      status: "failed",
      reason: 'no database "wiki" at db.local:5432: create it first (the dump of one database does not create it)',
    });
  });

  it("fails with psql's error when a dump does not load, and says what was loaded before", async () => {
    const { outcome, logs } = await backupThenRestore({ db: source(["app", "wiki"]) }, "db", "db", {}, { FAKE_PG_LOAD_FAIL: "wiki" });
    expect(outcome).toMatchObject({
      status: "failed",
      exitCode: 3,
      reason: 'loading /db/wiki.sql into database "wiki" failed (psql exit code 3): relation "items" already exists',
    });
    expect(logs).toContain("info: 1 of 2 dumps were loaded before this one");
    expect(logs).toContain('stderr: psql:<stdin>:2: ERROR:  relation "items" already exists');
  });

  it("stops psql before it commits a dump that restic could not read to the end", async () => {
    const { outcome } = await backupThenRestore({ db: source(["app"]) }, "db", "db", {}, { FAKE_RESTIC_DUMP_CUT: "1" });
    expect(outcome).toMatchObject({ status: "failed", reason: expect.stringMatching(/^restic dump failed \(exit code 1\): .*unexpected EOF; nothing of \/db\/app\.sql was committed$/) });
    expect(pg.loaded("app")).toBeUndefined();
  });

  it("loads the cluster past the errors about its own login, and warns about others", async () => {
    const sources = { all: source("all", { user: "postgres" }) };
    const ok = await backupThenRestore(sources, "all", "all", { allowNonEmpty: true });
    expect(ok.outcome.status).toBe("success");
    expect(ok.loads.at(-1)?.args).toEqual([
      "--no-psqlrc",
      "--quiet",
      "--output=/dev/null",
      "--host=db.local",
      "--port=5432",
      "--username=postgres",
      "--no-password",
      "--dbname=postgres",
    ]);
    expect(ok.logs).toContain("info: expected: ERROR: current user cannot be dropped");
    expect(pg.loaded("postgres")).toMatch(/^-- dump of the cluster/);
    const more = await backupThenRestore(sources, "all", "all", { allowNonEmpty: true }, { FAKE_PG_CLUSTER_ERROR: "1" });
    expect(more.outcome).toMatchObject({
      status: "warning",
      reason: '1 error while loading the cluster, the first: database "app" is being accessed by other users',
    });
  });

  it("refuses the cluster into a server before 15, a source that names databases, or a cluster that holds databases", async () => {
    const old = await backupThenRestore({ all: source("all") }, "all", "all", { allowNonEmpty: true }, { FAKE_PG_SERVER_VERSION_NUM: "100023" });
    expect(old.outcome).toMatchObject({ status: "failed", reason: expect.stringMatching(/^the dump of a whole cluster cannot be loaded into PostgreSQL 10 /) });
    const named = await backupThenRestore({ all: source("all"), db: source(["app"]) }, "all", "db");
    expect(named.outcome).toMatchObject({ status: "failed", reason: expect.stringContaining("is the dump of a whole cluster") });
    const full = await backupThenRestore({ all: source("all") }, "all", "all");
    expect(full.outcome).toMatchObject({ status: "failed", reason: expect.stringMatching(/^the cluster at db\.local:5432 \(databases app, wiki\) not empty/) });
    expect(full.loads).toEqual([]);
  });

  it("stops psql and restic when cancelled", async () => {
    const config = configWith({ db: source(["app"]) });
    await runCascade(config, "c", { restic: FAKE_RESTIC, env: { ...fake.env(), ...pg.env({ FAKE_PG_DATABASES: "postgres,app" }) }, tools: tools() });
    const ac = new AbortController();
    const step = restoreStep({ repo: "a", snapshot: "latest", toSource: "db" }, { config });
    const done = runRestore(config, step, {
      restic: FAKE_RESTIC,
      env: { ...fake.env(), ...pg.env({ FAKE_PG_DATABASES: "postgres,app", FAKE_PG_HANG: "load" }) },
      killGraceMs: 500,
      tools: tools(),
      signal: ac.signal,
    });
    const loading = () => pg.calls().some((c) => c.program === "psql" && !c.args.includes("--command"));
    while (!loading()) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 200));
    ac.abort();
    const result = await done;
    expect(result.status).toBe("cancelled");
    expect(pg.sigterm()).toBe(true);
  });
});
