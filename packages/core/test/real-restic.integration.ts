import { execFileSync, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkResticVersion,
  ensureRepo,
  listDir,
  listSnapshots,
  restoreStep,
  runCascade,
  runRestore,
  type Cascade,
  type Config,
  type RunEvent,
  type Step,
} from "../src/index.js";
import { repo } from "./helpers/fake.js";
import { FakePg } from "./helpers/fake-pg.js";

const RESTIC = process.env.RESCADE_RESTIC ?? "restic";
const isRoot = process.getuid?.() === 0;

let dir: string;
let src: string;
let env: Record<string, string>;

beforeAll(async () => {
  // fail early and clearly when restic is missing or too old
  const version = await checkResticVersion(RESTIC, process.env);
  if (version.warning !== undefined) throw new Error(version.warning);
  dir = await mkdtemp(path.join(os.tmpdir(), "rescade-real-"));
  src = path.join(dir, "src");
  await mkdir(path.join(src, "sub"), { recursive: true });
  await writeFile(path.join(src, "a.txt"), "hello\n");
  await writeFile(path.join(src, "sub", "b.txt"), "world\n");
  await writeFile(path.join(src, "skip.bak"), "excluded\n");
  env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, RESTIC_CACHE_DIR: path.join(dir, "cache") };
});
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true }); // unset when beforeAll stopped early
});

function config(steps: Step[], overrides: Partial<Config["repos"]> = {}): Config {
  const cascade: Cascade = { schedule: [], onBusy: "skip", steps };
  return {
    repos: {
      a: repo(path.join(dir, "a"), { retention: { last: 1 } }),
      b: repo(path.join(dir, "b"), { from: "a", retention: { last: 1 } }),
      c: repo(path.join(dir, "c")),
      ...overrides,
    } as Config["repos"],
    sources: { s: { type: "files", include: [src], exclude: ["*.bak"], tags: ["it"], oneFileSystem: false, excludeCaches: true } },
    cascades: { c: cascade },
    notifications: {},
  };
}

async function run(steps: Step[], overrides: Partial<Config["repos"]> = {}) {
  const logs: string[] = [];
  const result = await runCascade(config(steps, overrides), "c", {
    restic: RESTIC,
    env,
    onEvent: (e: RunEvent) => {
      if (e.kind === "log") logs.push(`${e.index} ${e.stream}: ${e.line}`);
    },
  });
  return { result, logs, statuses: result.steps.map((s) => s.status) };
}

function snapshots(name: "a" | "b" | "c"): Array<{ paths: string[]; tags?: string[] }> {
  const out = execFileSync(RESTIC, ["snapshots", "--json"], {
    env: { ...env, RESTIC_REPOSITORY: path.join(dir, name), RESTIC_PASSWORD: `pw-${name}` },
  });
  return JSON.parse(out.toString());
}

function polynomial(name: "a" | "b" | "c"): string {
  const out = execFileSync(RESTIC, ["cat", "config"], {
    env: { ...env, RESTIC_REPOSITORY: path.join(dir, name), RESTIC_PASSWORD: `pw-${name}` },
  });
  return (JSON.parse(out.toString()) as { chunker_polynomial: string }).chunker_polynomial;
}

describe("with real restic", () => {
  it("initializes repos, backs up, forgets, checks, copies and prunes", async () => {
    const backup: Step = { type: "backup", source: "s", repo: "a", tags: ["manual"] };
    const { result, logs } = await run([
      backup,
      backup,
      { type: "retain", repo: "a" },
      { type: "check", repo: "a", readDataSubset: "10%" },
      { type: "copy", from: "a", to: "b" },
      { type: "prune", repo: "a", maxUnused: "0%" },
    ]);

    expect(result.steps.map((s) => [s.label, s.status, s.reason])).toEqual([
      ["backup s -> a", "success", undefined],
      ["backup s -> a", "success", undefined],
      ["retain a", "success", undefined],
      ["check a", "success", undefined],
      ["copy a -> b", "success", undefined],
      ["prune a", "success", undefined],
    ]);
    expect(logs).toContain('0 info: repo "a" does not exist, initializing it');
    expect(logs).toContain('4 info: repo "b" does not exist, initializing it with the chunker parameters of "a"');
    expect(result.steps[0]?.summary).toMatchObject({ message_type: "summary", files_new: 2 });
    expect(result.steps[1]?.summary).toMatchObject({ files_new: 0, files_unmodified: 2 });

    const snaps = snapshots("a");
    expect(snaps).toHaveLength(1); // retention: last 1
    expect(snaps[0]?.tags?.sort()).toEqual(["it", "manual", "source:s", "type:files"]);
    expect(snapshots("b")).toHaveLength(1);
    expect(polynomial("b")).toBe(polynomial("a"));
  });

  it("lists snapshots and browses one a directory at a time", async () => {
    const { result } = await run([{ type: "backup", source: "s", repo: "c", tags: [] }]);
    const id = result.steps[0]?.summary?.snapshot_id as string;
    const ctx = { binary: RESTIC, env, repos: config([]).repos };

    const list = await listSnapshots(ctx, "c");
    if (!list.ok) throw new Error(list.reason);
    expect(list.value[0]).toMatchObject({ id, shortId: id.slice(0, 8), paths: [src], tags: ["source:s", "type:files", "it"], files: 2 });
    expect(list.value[0]?.size).toBeGreaterThan(0);

    const top = await listDir(ctx, "c", id.slice(0, 8), src);
    if (!top.ok) throw new Error(top.reason);
    expect(top.value.entries.map((e) => [e.name, e.type]).sort()).toEqual([["a.txt", "file"], ["sub", "dir"]]);
    expect(top.value.entries.find((e) => e.name === "a.txt")).toMatchObject({ size: 6, permissions: expect.stringMatching(/^-rw/), uid: process.getuid?.(), gid: process.getgid?.() });
    const sub = await listDir(ctx, "c", id, `${src}/sub/`);
    expect(sub.ok && sub.value.entries.map((e) => e.path)).toEqual([path.join(src, "sub", "b.txt")]);
    const root = await listDir(ctx, "c", id, "/");
    expect(root.ok && root.value.entries.map((e) => e.type)).toEqual(["dir"]);

    expect(await listDir(ctx, "c", id, path.join(src, "nope"))).toMatchObject({ ok: false, problem: "not-found" });
    expect(await listDir(ctx, "c", "0123456789abcdef", "/")).toMatchObject({ ok: false, problem: "not-found" });
  });

  it("restores a whole snapshot or literal paths, names with pattern characters included", async () => {
    const odd = path.join(dir, "odd");
    const names = ["a[1].txt", "a1.txt", "st*r", "q?", "back\\slash", "!neg", "$HOME"];
    await mkdir(path.join(odd, "d"), { recursive: true });
    for (const n of names) await writeFile(path.join(odd, n), n);
    await writeFile(path.join(odd, "d", "inner"), "inner");
    const cfg = config([]);
    cfg.sources.odd = { type: "files", include: [odd], exclude: [], tags: [], oneFileSystem: false, excludeCaches: false };
    cfg.cascades.c = { schedule: [], onBusy: "skip", steps: [{ type: "backup", source: "odd", repo: "c", tags: [] }] };
    const backup = await runCascade(cfg, "c", { restic: RESTIC, env });
    const id = backup.steps[0]?.summary?.snapshot_id as string;
    const restoreDir = path.join(dir, "restore");
    await mkdir(restoreDir);
    const target = path.join(restoreDir, id.slice(0, 8));
    const restore = (paths: string[]) => runRestore(cfg, restoreStep({ repo: "c", snapshot: id.slice(0, 8), paths }, { restoreDir }), { restic: RESTIC, env });
    const files = async () =>
      (await readdir(target, { recursive: true, withFileTypes: true }))
        .filter((e) => e.isFile())
        .map((e) => path.relative(target, path.join(e.parentPath, e.name)))
        .sort();

    // each odd name alone restores exactly that file, not what its pattern would match
    for (const n of names) {
      await rm(target, { recursive: true, force: true });
      const r = await restore([path.join(odd, n)]);
      expect(r.status, `${n}: ${r.reason}`).toBe("success");
      expect(await files()).toEqual([path.join(odd, n).slice(1)]);
    }

    // a directory with everything below; again into the same place, files already there are skipped
    await rm(target, { recursive: true, force: true });
    expect((await restore([path.join(odd, "d")])).status).toBe("success");
    const again = await restore([path.join(odd, "d")]);
    expect(again.status).toBe("success");
    expect(again.steps[0]?.summary).toMatchObject({ files_skipped: 1 });
    expect(await files()).toEqual([path.join(odd, "d", "inner").slice(1)]);

    const whole = await restore([]);
    expect(whole.status).toBe("success");
    expect((await files()).length).toBe(names.length + 1);
    expect(await readFile(path.join(target, odd, "st*r"), "utf8")).toBe("st*r");

    expect(await restore([path.join(odd, "nope")])).toMatchObject({
      status: "failed",
      reason: expect.stringMatching(/has none of the given paths$/),
    });
    const unknown = await runRestore(cfg, restoreStep({ repo: "c", snapshot: "0123456789abcdef" }, { restoreDir }), { restic: RESTIC, env });
    expect(unknown.reason).toMatch(/no matching ID found for prefix "0123456789abcdef"/);
  });

  it.skipIf(isRoot)("reports unreadable files as a warning and goes on", async () => {
    const locked = path.join(src, "locked.txt");
    await writeFile(locked, "secret\n");
    await chmod(locked, 0o000);
    try {
      const { result, logs } = await run([
        { type: "backup", source: "s", repo: "a", tags: [] },
        { type: "check", repo: "a" },
      ]);
      expect(result.steps.map((s) => s.status)).toEqual(["warning", "success"]);
      expect(result.steps[0]).toMatchObject({ exitCode: 3, summary: expect.objectContaining({ message_type: "summary" }) });
      expect(logs.some((l) => /^0 stderr: error: .*locked\.txt: .*permission denied$/.test(l))).toBe(true);
      expect(logs).toContain("0 stderr: Warning: at least one source file could not be read");
    } finally {
      await rm(locked, { force: true });
    }
  });

  it("gives up on a REST server that does not answer instead of waiting for restic's retries", async () => {
    const cfg = config([{ type: "check", repo: "a" }], { a: repo("rest:http://127.0.0.1:1/") });
    const started = Date.now();
    const result = await runCascade(cfg, "c", { restic: RESTIC, env, repoCheckTimeoutMs: 3000 });
    expect(result.steps[0]?.status).toBe("failed");
    expect(result.steps[0]?.reason).toMatch(/^repo "a" did not respond within 3s: .*connection refused/);
    expect(Date.now() - started).toBeLessThan(20_000);
  });

  it("fails on a wrong password and does not touch the repo", async () => {
    const { result } = await run([{ type: "check", repo: "a" }], { a: repo(path.join(dir, "a"), { password: "wrong" }) });
    expect(result.steps[0]).toMatchObject({ status: "failed", reason: 'wrong password for repo "a"' });
  });

  it("warns before copying into a repo with other chunker parameters", async () => {
    const { result } = await run([{ type: "copy", from: "a", to: "c" }]);
    expect(result.steps[0]?.status).toBe("warning");
    expect(result.steps[0]?.reason).toMatch(/^chunker parameters differ: "a" has \w+, "c" has \w+/);
    expect(snapshots("c").length).toBeGreaterThan(0);
  });

  it("finds the lock left by a killed restic", async () => {
    const repos = config([]).repos;
    const a = repos.a!;
    const child = spawn(RESTIC, ["backup", "-q", "--stdin-from-command", "--", "sleep", "30"], {
      env: { ...env, RESTIC_REPOSITORY: a.path, RESTIC_PASSWORD: a.password },
      stdio: "ignore",
    });
    const locksDir = path.join(a.path, "locks");
    const deadline = Date.now() + 10_000;
    while ((await readdir(locksDir)).length === 0) {
      if (Date.now() > deadline) throw new Error("restic did not take a lock");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    child.kill("SIGKILL");
    await new Promise((resolve) => child.once("close", resolve));

    const r = await ensureRepo({ binary: RESTIC, env, repos }, "a", () => {});
    expect(r).toMatchObject({ ok: true, locks: { count: 1, locks: [{ exclusive: false, pid: child.pid, stale: false }] } });
    execFileSync(RESTIC, ["unlock", "--remove-all"], { env: { ...env, RESTIC_REPOSITORY: a.path, RESTIC_PASSWORD: a.password } });
  });

  it("reports a failing backup with restic's own message, not JSON", async () => {
    const cfg = config([{ type: "backup", source: "gone", repo: "a", tags: [] }]);
    cfg.sources.gone = { type: "files", include: [path.join(dir, "does-not-exist")], exclude: [], tags: [], oneFileSystem: false, excludeCaches: false };
    const result = await runCascade(cfg, "c", { restic: RESTIC, env });
    expect(result.steps[0]?.status).toBe("failed");
    expect(result.steps[0]?.reason).toMatch(/^restic backup failed \(exit code 1\): Fatal: /);
    expect(result.steps[0]?.reason).not.toContain("{");
  });

  describe("postgres sources, with stand-ins for pg_dump", () => {
    let pg: FakePg;
    beforeAll(async () => {
      pg = await FakePg.create();
    });
    afterAll(async () => {
      await pg?.remove();
    });

    async function dumpRun(databases: string[] | "all", extraEnv: Record<string, string> = {}, signal?: AbortSignal) {
      const cfg = config([{ type: "backup", source: "db", repo: "c", tags: [] }]);
      cfg.sources.db = { type: "postgres", host: "db.local", port: 5432, user: "app", password: "pgpw", databases, tags: [] };
      return runCascade(cfg, "c", {
        restic: RESTIC,
        env: { ...env, ...pg.env({ FAKE_PG_DATABASES: "postgres,app,wiki", ...extraEnv }) },
        killGraceMs: 2000,
        tools: { pgBinDir: pg.binDir, stagingDir: path.join(dir, "staging") },
        ...(signal === undefined ? {} : { signal }),
      });
    }
    const resticC = (args: string[]) =>
      execFileSync(RESTIC, args, { env: { ...env, RESTIC_REPOSITORY: path.join(dir, "c"), RESTIC_PASSWORD: "pw-c" } }).toString();

    it("streams one database into /<source>/<db>.sql", async () => {
      const result = await dumpRun(["app"]);
      expect(result.steps[0]).toMatchObject({ status: "success" });
      const latest = JSON.parse(resticC(["snapshots", "--json", "--latest", "1", "--tag", "source:db"])) as Array<{ paths: string[]; tags: string[] }>;
      expect(latest[0]).toMatchObject({ paths: ["/db/app.sql"], tags: ["source:db", "type:postgres"] });
      expect(resticC(["ls", "latest"]).trim().split("\n").slice(1)).toEqual(["/db", "/db/app.sql"]);
      expect(resticC(["dump", "latest", "/db/app.sql"])).toMatch(/^-- dump of app at db\.local\n/);
    });

    it("fails with pg_dump's error and saves no snapshot when the dump fails", async () => {
      const before = snapshots("c").length;
      const result = await dumpRun(["app"], { FAKE_PG_DUMP_FAIL: "app" });
      expect(result.status).toBe("failed");
      expect(result.steps[0]).toMatchObject({
        status: "failed",
        exitCode: 1,
        reason: "pg_dump failed (exit code 1): query failed: ERROR:  permission denied for table secret",
      });
      expect(snapshots("c")).toHaveLength(before);
    });

    it("backs up several databases from the staging directory, with the parent snapshot the next time", async () => {
      const first = await dumpRun(["app", "wiki"]);
      expect(first.steps[0]).toMatchObject({ status: "success" });
      expect(resticC(["ls", "latest"]).trim().split("\n").slice(1)).toEqual(["/db", "/db/app.sql", "/db/wiki.sql"]);
      const second = await dumpRun(["app", "wiki"]);
      // the dumps are new files every time: "changed" against the parent snapshot, not "new"
      expect(second.steps[0]?.summary).toMatchObject({ files_new: 0, files_changed: 2 });
    });

    it("stops pg_dump and restic when cancelled mid-dump", async () => {
      const before = snapshots("c").length;
      const dumpsOf = () => pg.calls().filter((c) => c.program === "pg_dump" && c.args[0] !== "--version");
      const earlier = dumpsOf().length;
      const ac = new AbortController();
      const started = (async () => {
        while (dumpsOf().length === earlier) await new Promise((r) => setTimeout(r, 20));
        await new Promise((r) => setTimeout(r, 300));
        ac.abort();
      })();
      const result = await dumpRun(["app"], { FAKE_PG_HANG: "pg_dump" }, ac.signal);
      await started;
      expect(result.status).toBe("cancelled");
      // restic kills its dump command itself (SIGKILL), so it may never see SIGTERM; it must be gone either way
      expect(dumpsOf().slice(earlier).map((c) => FakePg.alive(c.pid))).toEqual([false]);
      expect(snapshots("c")).toHaveLength(before);
    });

    it("retains by source and treats snapshots without the tag as before", async () => {
      const cRepo = { RESTIC_REPOSITORY: path.join(dir, "k"), RESTIC_PASSWORD: "pw-k" };
      const k = (args: string[]) => execFileSync(RESTIC, args, { env: { ...env, ...cRepo } }).toString();
      k(["init", "-q"]);
      // from before the tags: two of src, one of another directory
      k(["backup", "-q", src]);
      k(["backup", "-q", src]);
      k(["backup", "-q", path.join(src, "sub")]);
      const cfg = config([
        { type: "backup", source: "s", repo: "k", tags: [] },
        { type: "backup", source: "s", repo: "k", tags: ["extra"] },
        { type: "retain", repo: "k" },
      ], { k: repo(path.join(dir, "k"), { retention: { last: 1 } }) });
      const result = await runCascade(cfg, "c", { restic: RESTIC, env });
      expect(result.status).toBe("success");
      const left = JSON.parse(k(["snapshots", "--json"])) as Array<{ paths: string[]; tags?: string[] }>;
      // the source keeps one, whatever its other tags; the untagged ones of src went with the tagged src ones,
      // as they would have before; the one of src/sub stays, alone in its group
      expect(left.map((s) => [s.paths, s.tags ?? []])).toEqual([
        [[path.join(src, "sub")], []],
        [[src], ["source:s", "type:files", "it", "extra"]],
      ]);
    });
  });
});
