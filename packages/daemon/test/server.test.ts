import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_RUN_TIMEOUT_MS, loadConfig, type Config, type LogRecord, type RunRecord, type StepRecord } from "@rescade/core";
import { ConfigFiles, versionOf } from "../src/configfiles.js";
import { RepoStates } from "../src/repos.js";
import { FAKE_RESTIC, FakeState } from "../../core/test/helpers/fake.js";
import { buildServer, DOCS_PATH, HEALTH_PATH, OPENAPI_PATH, type DaemonStatus, type ServerDeps } from "../src/server.js";

const TOKEN = "test-token-0123456789";
const HOST = "localhost:8765";

// every optional field filled in, so a field missing from a response schema shows up as dropped
const run: RunRecord = {
  id: 7,
  cascade: "daily",
  trigger: "manual",
  status: "failed",
  reason: "step 0 failed",
  startedAt: 1000,
  finishedAt: 2000,
};
const restoreRun: RunRecord = {
  id: 8,
  restore: { repo: "a", snapshot: "c8b33f97", paths: ["/home/f"], target: "/", toSource: "home", allowNonEmpty: true },
  trigger: "manual",
  status: "running",
  startedAt: 3000,
};
const rerunRun: RunRecord = { ...run, id: 9, rerunOf: 7, fromStep: 0, status: "running", startedAt: 4000 };
delete rerunRun.reason;
delete rerunRun.finishedAt;
const restoreRequests: unknown[] = [];
const step: StepRecord = {
  runId: 7,
  index: 0,
  type: "backup",
  label: "backup home -> a",
  status: "failed",
  exitCode: 1,
  startedAt: 1000,
  durationMs: 900,
  reason: "restic exited with code 1",
  stderrTail: ["Fatal: oops"],
  summary: { files_new: 3, nested: { list: [1, 2] } },
  repo: "a",
};
const SNAP = "5".repeat(64);
const snapshot = {
  time: "2026-11-01T10:00:00Z",
  paths: ["/home"],
  hostname: "box",
  username: "root",
  tags: ["auto"],
  parent: "4".repeat(64),
  summary: { total_bytes_processed: 5000, total_files_processed: 3, data_added: 1200 },
  id: SNAP,
  short_id: SNAP.slice(0, 8),
};
const node = { name: "f", type: "file", path: "/home/f", size: 3, permissions: "-rw-r--r--", mtime: "2026-11-01T10:00:00Z", uid: 0, gid: 0 };
const log: LogRecord = { id: 3, step: 0, ts: 1500, stream: "stderr", line: "Fatal: oops" };
const status: DaemonStatus = {
  version: "1.2.3",
  startedAt: 500,
  config: {
    path: "/etc/rescade/config",
    loadedAt: 600,
    lastReload: { at: 700, ok: false, errors: ["a.yaml:1:1: error: x"] },
    editable: true,
  },
  restoreDir: "/restore",
  restoreToSource: true,
};

let dir: string;
let fake: FakeState;
let deps: ServerDeps;
let app: FastifyInstance;
let serialized: unknown;

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "rescade-server-"));
  const file = path.join(dir, "rescade.yaml");
  await writeFile(
    file,
    `
repos:
  a: { path: "rest:https://user:secret@host/a", password: pw, retention: { daily: 7, within: 1m } }
  b: { path: /r/b, password: pw, from: a, group: offsite }
sources:
  home: { include: [/home] }
  docs:
    include: [/srv/docs, /srv/wiki]
    exclude: ["**/.cache"]
    tags: [docs, srv]
    one-file-system: true
    exclude-caches: true
  db: { type: postgres, host: db.local, user: app, password: hunter3, databases: [app, wiki], tags: [pg] }
cascades:
  daily:
    group: nightly
    description: Home to a
    schedule: "0 3 * * *"
    timezone: Europe/Berlin
    on-busy: wait
    wait-timeout: 10m
    steps:
      - backup: { source: home, repo: a }
  full:
    steps:
      - name: dump
        run: { command: [/bin/dump, --all], cwd: /tmp, env: { PGPASSWORD: hunter2 }, timeout: 5m, lock: [a] }
      - run: { command: "echo done", shell: true }
      - backup: { source: docs, repo: b, tags: [srv, nightly] }
      - retain: { repo: a }
      - prune: { repo: a, max-unused: 5% }
      - check: { repo: a, read-data-subset: 1/10 }
      - copy: { from: a, to: b }
      - backup: { source: db, repo: a }
notifications:
  ops: { url: "telegram://1:x@telegram?chats=1" }
  broken: { url: "telegram://1:x@telegram?chats=nowhere" }
`,
  );
  const loaded = await loadConfig({ path: file });
  if (!loaded.ok) throw new Error("test config has errors");
  const config: Config = loaded.config;
  fake = await FakeState.create();
  fake.writeRepo("rest:https://user:secret@host/a", "pw");
  fake.writeSnapshots("rest:https://user:secret@host/a", [snapshot], { [SNAP]: [{ ...node, path: "/home", name: "home", type: "dir" }, node] });

  const repos = new RepoStates();
  const lock = { id: "f".repeat(64), time: 1200, exclusive: true, hostname: "h", username: "u", pid: 42, stale: true };
  repos.update(
    "a",
    {
      ok: true,
      config: { id: "abc", chunkerPolynomial: "3f" },
      initialized: false,
      locks: { count: 11, locks: [lock], error: "partly read" },
    },
    1100,
  );
  repos.update("b", { ok: false, problem: "unreachable", reason: "no route to host" }, 1100);

  deps = {
    config: () => config,
    status: () => status,
    reload: async () => ({
      at: 800,
      ok: false,
      errors: ["a.yaml:2:3: error: y"],
      diagnostics: [
        { severity: "error", message: "y", file: "a.yaml", line: 2, col: 3 },
        { severity: "error", message: "no .yaml or .yml files found" },
      ],
    }),
    runner: {
      running: () => [run],
      trigger: () => run,
      rerun: () => rerunRun,
      restore: (request: unknown) => {
        restoreRequests.push(request);
        return restoreRun;
      },
      restoreDir: "/restore",
      cancel: () => true,
      isStopping: false,
      locks: { holder: (repo: string) => (repo === "b" ? { runId: 7, cascade: "daily" } : undefined) },
      subscribe: () => () => {},
    },
    scheduler: { nextRun: () => new Date(5000) },
    store: { runs: () => [run], countRuns: () => 1, run: () => ({ ...run, steps: [step] }), log: () => [log] },
    repos,
    notifier: {
      test: async (n: { url: string }) => {
        if (n.url.endsWith("nowhere")) throw new Error("shoutrrr: failed to send: Bad Request: chat not found");
      },
    },
    restic: { binary: FAKE_RESTIC, env: fake.env() },
    token: TOKEN,
    allowedHosts: new Set([HOST]),
    corsOrigins: new Set<string>(),
    logger: pino({ level: "silent" }),
    configFiles: new ConfigFiles(path.join(dir, "config")),
  } as unknown as ServerDeps;
  await mkdir(path.join(dir, "config"));

  app = await buildServer(deps);
  app.addHook("preSerialization", async (_request, _reply, payload) => {
    serialized = payload;
    return payload;
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await rm(dir, { recursive: true, force: true });
  await fake.remove();
});

async function call(method: "GET" | "POST" | "PUT" | "DELETE", url: string, headers: Record<string, string> = {}, payload?: object) {
  serialized = undefined;
  const res = await app.inject({
    method,
    url,
    headers: { host: HOST, authorization: `Bearer ${TOKEN}`, ...headers },
    ...(payload === undefined ? {} : { payload }),
  });
  return { status: res.statusCode, body: res.json() };
}

describe("response schemas", () => {
  it.each([
    ["GET", "/api/status", 200],
    ["POST", "/api/reload", 200],
    ["POST", "/api/notifications/ops/test", 200],
    ["GET", "/api/cascades", 200],
    ["POST", "/api/cascades/daily/run", 202],
    ["GET", "/api/runs", 200],
    ["GET", "/api/runs/7", 200],
    ["GET", "/api/runs/7/log", 200],
    ["POST", "/api/runs/7/cancel", 202],
    ["POST", "/api/runs/7/rerun", 202],
    ["GET", "/api/repos", 200],
    ["GET", "/api/summary", 200],
    ["GET", "/api/repos/a/snapshots", 200],
    ["GET", `/api/repos/a/snapshots/${SNAP}/ls?path=/home`, 200],
    ["POST", "/api/repos/a/snapshots/c8b33f97/restore", 202],
  ] as const)("%s %s keeps every field", async (method, url, status) => {
    const res = await call(method, url);
    expect(res.status).toBe(status);
    expect(serialized).toBeDefined();
    expect(res.body).toEqual(JSON.parse(JSON.stringify(serialized)));
  });

  it("keeps nested values of a backup summary and the repo state", async () => {
    expect((await call("GET", "/api/runs/7")).body.steps[0].summary).toEqual(step.summary);
    expect((await call("GET", "/api/repos")).body).toMatchObject([
      { location: "rest:https://user:***@host/a", locks: { count: 11, error: "partly read" } },
      { state: "unreachable", lockedBy: { runId: 7 }, group: "offsite" },
    ]);
    expect((await call("GET", "/api/repos")).body[0].group).toBeUndefined();
    const groups = (await call("GET", "/api/cascades")).body.map((c: { group: string | null }) => c.group);
    expect(groups).toEqual(["nightly", null]);
  });

  it("shows the settings of every step, env without values", async () => {
    const full = (await call("GET", "/api/cascades")).body.find((c: { name: string }) => c.name === "full");
    expect(full.steps).toEqual([
      {
        type: "run",
        label: "dump",
        name: "dump",
        shell: false,
        argv: ["/bin/dump", "--all"],
        cwd: "/tmp",
        env: ["PGPASSWORD"],
        timeoutMs: 300_000,
        lock: ["a"],
      },
      {
        type: "run",
        label: "run echo done",
        name: null,
        shell: true,
        command: "echo done",
        cwd: null,
        env: [],
        timeoutMs: DEFAULT_RUN_TIMEOUT_MS,
        lock: [],
      },
      {
        type: "backup",
        label: "backup docs -> b",
        name: null,
        source: "docs",
        sourceType: "files",
        repo: "b",
        include: ["/srv/docs", "/srv/wiki"],
        exclude: ["**/.cache"],
        tags: ["docs", "srv", "nightly"],
        oneFileSystem: true,
        excludeCaches: true,
        server: null,
        databases: null,
      },
      { type: "retain", label: "retain a", name: null, repo: "a", retention: { daily: 7, within: "1m" } },
      { type: "prune", label: "prune a", name: null, repo: "a", maxUnused: "5%" },
      { type: "check", label: "check a", name: null, repo: "a", readDataSubset: "1/10" },
      { type: "copy", label: "copy a -> b", name: null, from: "a", to: "b" },
      {
        type: "backup",
        label: "backup db -> a",
        name: null,
        source: "db",
        sourceType: "postgres",
        repo: "a",
        include: [],
        exclude: [],
        tags: ["pg"],
        oneFileSystem: false,
        excludeCaches: false,
        server: "app@db.local:5432",
        databases: ["app", "wiki"],
      },
    ]);
    expect(JSON.stringify(full)).not.toContain("hunter2");
    expect(JSON.stringify(full)).not.toContain("hunter3");
  });
});

describe("summary", () => {
  it("counts cascades by their latest finished run and finds the nearest runs", async () => {
    const r = (id: number, status: RunRecord["status"], finishedAt?: number): RunRecord => {
      const { finishedAt: _, ...rest } = run;
      return { ...rest, id, status, startedAt: id * 100, ...(finishedAt !== undefined && { finishedAt }) };
    };
    const history: Record<string, RunRecord[]> = {
      // newest first: in progress and skipped runs have no outcome
      daily: [r(9, "running"), r(8, "skipped", 800), r(5, "success", 3000), r(4, "failed", 2500)],
      // a cancelled run leaves the outcome before it; an interrupted one counts as failed
      full: [r(7, "cancelled", 700), r(6, "interrupted")],
    };
    const summaryApp = await buildServer({
      ...deps,
      runner: { ...deps.runner, running: () => [r(9, "running"), r(10, "queued")] },
      scheduler: { nextRun: (name: string) => (name === "daily" ? new Date(9000) : undefined) },
      store: { ...deps.store, runs: ({ cascade }: { cascade: string }) => history[cascade] ?? [] },
    } as unknown as ServerDeps);
    const res = await summaryApp.inject({ url: "/api/summary", headers: { host: HOST, authorization: `Bearer ${TOKEN}` } });
    await summaryApp.close();
    expect(res.json()).toEqual({
      cascades: 2,
      running: 1,
      queued: 1,
      success: 1,
      warning: 0,
      failed: 1,
      lastRunAt: 3000,
      nextRunAt: 9000,
      repos: 2,
      repoProblems: 1,
    });
  });

  it("has no times before the first run and without schedules", async () => {
    const summaryApp = await buildServer({
      ...deps,
      scheduler: { nextRun: () => undefined },
      store: { ...deps.store, runs: () => [] },
    } as unknown as ServerDeps);
    const res = await summaryApp.inject({ url: "/api/summary", headers: { host: HOST, authorization: `Bearer ${TOKEN}` } });
    await summaryApp.close();
    expect(res.json()).toMatchObject({ success: 0, failed: 0, lastRunAt: null, nextRunAt: null });
  });
});

describe("snapshots", () => {
  it("lists the snapshots and a directory of one", async () => {
    expect((await call("GET", "/api/repos/a/snapshots")).body).toMatchObject([{ id: SNAP, size: 5000, tags: ["auto"] }]);
    expect((await call("GET", `/api/repos/a/snapshots/${SNAP.slice(0, 8)}/ls?path=/home/`)).body).toMatchObject({
      path: "/home",
      entries: [{ name: "f", size: 3 }],
      truncated: false,
    });
    expect((await call("GET", `/api/repos/a/snapshots/${SNAP}/ls`)).body.entries).toMatchObject([{ path: "/home" }]);
  });

  it("answers what went wrong with a status of its own", async () => {
    expect(await call("GET", "/api/repos/nope/snapshots")).toEqual({ status: 404, body: { error: 'unknown repo "nope"' } });
    expect((await call("GET", `/api/repos/a/snapshots/${SNAP}/ls?path=/nope`)).status).toBe(404);
    expect((await call("GET", "/api/repos/a/snapshots/abcdef12/ls")).status).toBe(404);
    expect((await call("GET", "/api/repos/a/snapshots/--help/ls")).status).toBe(400);
    expect((await call("GET", `/api/repos/a/snapshots/${SNAP}/ls?path=home`)).status).toBe(400);
    // b has no repo in the fake: restic exits with code 10
    expect((await call("GET", "/api/repos/b/snapshots")).status).toBe(502);

    const env = deps.restic.env;
    try {
      deps.restic.env = fake.env({ FAKE_RESTIC_EXIT_SNAPSHOTS: "11" });
      expect(await call("GET", "/api/repos/a/snapshots")).toEqual({ status: 409, body: { error: "fake failure in snapshots" } });
      deps.restic.env = fake.env({ FAKE_RESTIC_HANG: "snapshots" });
      deps.restic.repoCheckTimeoutMs = 200;
      expect((await call("GET", "/api/repos/a/snapshots")).status).toBe(504);
    } finally {
      deps.restic.env = env;
      delete deps.restic.repoCheckTimeoutMs;
    }
  });
});

describe("restore", () => {
  const url = "/api/repos/a/snapshots/c8b33f97/restore";
  /** The snapshot the fake repo has. */
  const snapUrl = "/api/repos/a/snapshots/55555555/restore";
  const post = (body?: object, to = url) => call("POST", to, {}, body);

  it("starts a restore of the whole snapshot or of some paths", async () => {
    restoreRequests.length = 0;
    expect(await post()).toEqual({ status: 202, body: restoreRun });
    expect(await post({})).toMatchObject({ status: 202 });
    expect(await post({ paths: ["/home/f", "/home/a b[1]"] })).toMatchObject({ status: 202 });
    expect(restoreRequests).toEqual([
      { repo: "a", snapshot: "c8b33f97", paths: [] },
      { repo: "a", snapshot: "c8b33f97", paths: [] },
      { repo: "a", snapshot: "c8b33f97", paths: ["/home/f", "/home/a b[1]"] },
    ]);
  });

  it("rejects what it cannot restore", async () => {
    restoreRequests.length = 0;
    expect((await post({ paths: ["home/f"] })).status).toBe(400);
    expect((await post({ paths: ["/home/\u0000x"] })).status).toBe(400);
    expect((await post({ paths: Array.from({ length: 1001 }, (_, i) => `/f${i}`) })).status).toBe(400);
    expect((await post({}, "/api/repos/a/snapshots/--help/restore")).status).toBe(400);
    expect(await post({}, "/api/repos/nope/snapshots/c8b33f97/restore")).toEqual({
      status: 404,
      body: { error: 'unknown repo "nope"' },
    });
    expect(restoreRequests).toEqual([]);

    // Fastify drops unknown fields: the target is the daemon's to choose
    expect((await post({ target: "/elsewhere" })).status).toBe(202);
    expect(restoreRequests).toEqual([{ repo: "a", snapshot: "c8b33f97", paths: [] }]);
  });

  it("restores into a source of the snapshot's type, when the daemon allows it", async () => {
    const on = await buildServer({ ...deps, runner: { ...deps.runner, restoreToSource: true } as unknown as ServerDeps["runner"] });
    const post = async (body: object, to = snapUrl) => {
      const res = await on.inject({ method: "POST", url: to, payload: body, headers: { host: HOST, authorization: `Bearer ${TOKEN}` } });
      return { status: res.statusCode, body: res.json() as unknown };
    };
    try {
      restoreRequests.length = 0;
      expect((await post({ toSource: "home" })).status).toBe(202);
      expect((await post({ toSource: "home", allowNonEmpty: true, paths: ["/home/f"] })).status).toBe(202);
      // the snapshot is looked up: the run names it in full
      expect(restoreRequests).toEqual([
        { repo: "a", snapshot: SNAP, paths: [], toSource: "home", allowNonEmpty: false },
        { repo: "a", snapshot: SNAP, paths: ["/home/f"], toSource: "home", allowNonEmpty: true },
      ]);
      expect(await post({ toSource: "db" })).toEqual({
        status: 409,
        body: { error: 'snapshot 55555555 is of type files, source "db" is postgres' },
      });
      expect(await post({ toSource: "nope" })).toEqual({ status: 404, body: { error: 'unknown source "nope"' } });
      expect(await post({ toSource: "home" }, "/api/repos/a/snapshots/99999999/restore")).toEqual({
        status: 404,
        body: { error: 'no snapshot 99999999 in repo "a"' },
      });
      expect(restoreRequests).toHaveLength(2);
    } finally {
      await on.close();
    }
  });

  it("refuses a restore into a source unless the daemon allows it, and allowNonEmpty without one", async () => {
    const off = await buildServer({ ...deps, runner: { ...deps.runner, restoreToSource: false } as unknown as ServerDeps["runner"] });
    try {
      const res = await off.inject({
        method: "POST",
        url,
        payload: { toSource: "home" },
        headers: { host: HOST, authorization: `Bearer ${TOKEN}` },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toMatch(/--restore-to-source or RESCADE_RESTORE_TO_SOURCE=1/);
    } finally {
      await off.close();
    }
    expect(await post({ allowNonEmpty: true })).toEqual({ status: 400, body: { error: "allowNonEmpty goes with toSource" } });
  });

  it("takes latest: the newest snapshot, of the named source when there is one", async () => {
    restoreRequests.length = 0;
    expect((await post({}, "/api/repos/a/snapshots/latest/restore")).status).toBe(202);
    expect(restoreRequests).toEqual([{ repo: "a", snapshot: SNAP, paths: [] }]);
    expect(await post({ source: "home" }, "/api/repos/a/snapshots/latest/restore")).toEqual({
      status: 404,
      body: { error: 'no snapshots of source "home" in repo "a"' },
    });
    expect(await post({ source: "home" }, snapUrl)).toEqual({ status: 404, body: { error: 'snapshot 55555555 is not of source "home"' } });
  });

  it("answers 409 when the daemon has no restore directory", async () => {
    const off = await buildServer({ ...deps, runner: { ...deps.runner, restoreDir: undefined } as unknown as ServerDeps["runner"] });
    try {
      const res = await off.inject({ method: "POST", url, headers: { host: HOST, authorization: `Bearer ${TOKEN}` } });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toMatch(/--restore-dir or RESCADE_RESTORE_DIR/);
    } finally {
      await off.close();
    }
  });
});

describe("reload", () => {
  it("answers with the outcome, and 503 without reloading while the daemon stops", async () => {
    expect((await call("POST", "/api/reload")).body).toEqual({ at: 800, ok: false, errors: ["a.yaml:2:3: error: y"] });

    let reloads = 0;
    const stopping = await buildServer({
      ...deps,
      reload: async () => ({ at: ++reloads, ok: true, errors: [], diagnostics: [] }),
      runner: { ...deps.runner, isStopping: true } as unknown as ServerDeps["runner"],
    });
    try {
      const res = await stopping.inject({ method: "POST", url: "/api/reload", headers: { host: HOST, authorization: `Bearer ${TOKEN}` } });
      expect(res.statusCode).toBe(503);
      expect(reloads).toBe(0);
    } finally {
      await stopping.close();
    }
  });
});

describe("config files", () => {
  const configDir = () => path.join(dir, "config");
  /** The answer, checked to have lost no field to the response schema. */
  async function checked(method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) {
    const res = await call(method, url, {}, payload);
    if (res.status < 300) expect(res.body).toEqual(JSON.parse(JSON.stringify(serialized)));
    return res;
  }
  const reload = {
    at: 800,
    ok: false,
    errors: ["a.yaml:2:3: error: y"],
    diagnostics: [
      { severity: "error", message: "y", file: "a.yaml", line: 2, col: 3 },
      { severity: "error", message: "no .yaml or .yml files found" },
    ],
  };

  it("creates, reads, lists, writes, renames and deletes files, reloading after every change", async () => {
    const created = await checked("PUT", "/api/config/files/a.yaml", { content: "repos: {}\n" });
    expect(created).toEqual({ status: 200, body: { file: { name: "a.yaml", version: versionOf("repos: {}\n") }, reload } });
    expect((await stat(path.join(configDir(), "a.yaml"))).mode & 0o777).toBe(0o600);
    expect(await checked("PUT", "/api/config/files/a.yaml", { content: "" })).toEqual({
      status: 409,
      body: { error: '"a.yaml" already exists' },
    });
    await writeFile(path.join(configDir(), "notes.txt"), "not config");
    await writeFile(path.join(configDir(), ".hidden.yaml"), "");

    const list = await checked("GET", "/api/config/files");
    expect(list.body).toEqual({ directory: true, files: [{ name: "a.yaml", size: 10, modifiedAt: expect.any(Number) }] });
    const file = await checked("GET", "/api/config/files/a.yaml");
    expect(file.body).toEqual({ name: "a.yaml", content: "repos: {}\n", version: versionOf("repos: {}\n") });

    await chmod(path.join(configDir(), "a.yaml"), 0o640);
    const written = await checked("PUT", "/api/config/files/a.yaml", { content: "sources: {}\n", version: file.body.version });
    expect(written.body.file).toEqual({ name: "a.yaml", version: versionOf("sources: {}\n") });
    expect(await readFile(path.join(configDir(), "a.yaml"), "utf8")).toBe("sources: {}\n");
    // the mode stays, no temporary file is left
    expect((await stat(path.join(configDir(), "a.yaml"))).mode & 0o777).toBe(0o640);
    expect((await readdir(configDir())).sort()).toEqual([".hidden.yaml", "a.yaml", "notes.txt"]);

    const renamed = await checked("POST", "/api/config/files/a.yaml/rename", { to: "b.yml" });
    expect(renamed.body).toEqual({ file: { name: "b.yml", version: versionOf("sources: {}\n") }, reload });
    expect((await call("GET", "/api/config/files/a.yaml")).status).toBe(404);

    expect(await checked("DELETE", `/api/config/files/b.yml?version=${versionOf("other")}`)).toEqual({
      status: 409,
      body: { error: '"b.yml" was changed by someone else since it was opened' },
    });
    expect(await checked("DELETE", "/api/config/files/b.yml")).toEqual({ status: 200, body: { reload } });
    expect((await call("GET", "/api/config/files")).body.files).toEqual([]);
    await rm(path.join(configDir(), "notes.txt"));
    await rm(path.join(configDir(), ".hidden.yaml"));
  });

  it("refuses a write over a change made meanwhile, bad names and files outside the config", async () => {
    await writeFile(path.join(configDir(), "c.yaml"), "a: 1\n");
    await writeFile(path.join(dir, "outside.yaml"), "");
    expect(await call("PUT", "/api/config/files/c.yaml", {}, { content: "x", version: versionOf("a: 0\n") })).toEqual({
      status: 409,
      body: { error: '"c.yaml" was changed by someone else since it was opened' },
    });
    expect((await call("PUT", "/api/config/files/missing.yaml", {}, { content: "x", version: "v" })).status).toBe(404);
    for (const name of ["c.txt", ".c.yaml", "c.yaml~", "..%2Foutside.yaml", "sub%2Fc.yaml"]) {
      expect((await call("PUT", `/api/config/files/${name}`, {}, { content: "x" })).status, name).toBe(400);
      expect((await call("GET", `/api/config/files/${name}`)).status, name).toBe(404);
    }
    expect((await call("POST", "/api/config/files/c.yaml/rename", {}, { to: "../outside.yaml" })).status).toBe(400);
    expect((await call("POST", "/api/config/files/c.yaml/rename", {}, { to: "c.yaml" })).status).toBe(200);
    expect((await call("PUT", "/api/config/files/c.yaml", {}, { version: "v" })).status).toBe(400);
    expect(await readFile(path.join(dir, "outside.yaml"), "utf8")).toBe("");
    await rm(path.join(configDir(), "c.yaml"));
  });

  it("edits a single config file but does not add, rename or delete files", async () => {
    const single = path.join(dir, "single.yaml");
    await writeFile(single, "repos: {}\n");
    const server = await buildServer({ ...deps, configFiles: new ConfigFiles(single) });
    const req = async (method: "GET" | "PUT" | "POST" | "DELETE", url: string, payload?: object) => {
      const res = await server.inject({ method, url, headers: { host: HOST, authorization: `Bearer ${TOKEN}` }, ...(payload && { payload }) });
      return { status: res.statusCode, body: res.json() };
    };
    try {
      expect((await req("GET", "/api/config/files")).body).toEqual({
        directory: false,
        files: [{ name: "single.yaml", size: 10, modifiedAt: expect.any(Number) }],
      });
      expect((await req("GET", "/api/config/files/outside.yaml")).status).toBe(404);
      const write = await req("PUT", "/api/config/files/single.yaml", { content: "sources: {}\n", version: versionOf("repos: {}\n") });
      expect(write.status).toBe(200);
      expect(await readFile(single, "utf8")).toBe("sources: {}\n");
      expect((await req("PUT", "/api/config/files/new.yaml", { content: "" })).body.error).toMatch(/single file .* cannot be added/);
      expect((await req("DELETE", "/api/config/files/single.yaml")).status).toBe(409);
      expect((await req("POST", "/api/config/files/single.yaml/rename", { to: "x.yaml" })).status).toBe(409);
    } finally {
      await server.close();
    }
  });

  it("gives the file format as JSON Schema", async () => {
    const res = await call("GET", "/api/config/schema");
    expect(res.status).toBe(200);
    expect(res.body.properties.cascades.anyOf[0].additionalProperties.properties["on-busy"]).toMatchObject({
      enum: ["wait", "skip"],
      description: expect.stringContaining("busy"),
    });
  });

  it("checks unsaved contents without writing them", async () => {
    await writeFile(path.join(configDir(), "d.yaml"), "repos:\n  a: { path: /r/a, password: pw }\n");
    try {
      const bad = await checked("POST", "/api/config/check", { files: { "d.yaml": "repos:\n  a: { path: /r/a }\n" } });
      expect(bad).toEqual({
        status: 200,
        body: { ok: false, diagnostics: [{ severity: "error", file: "d.yaml", line: 2, col: expect.any(Number), message: expect.stringContaining("password") }] },
      });
      expect(await readFile(path.join(configDir(), "d.yaml"), "utf8")).toContain("password: pw");
      expect((await checked("POST", "/api/config/check", { files: {} })).body).toEqual({ ok: true, diagnostics: [] });
      expect((await call("POST", "/api/config/check", {}, { files: { "nope.yaml": "" } })).status).toBe(404);
      expect((await call("POST", "/api/config/check", {}, { files: "d.yaml" })).status).toBe(400);
    } finally {
      await rm(path.join(configDir(), "d.yaml"));
    }
  });

  it("is off without config editing, and tells how to turn it on", async () => {
    const off = await buildServer({ ...deps, configFiles: undefined });
    try {
      for (const [method, url] of [["GET", "/api/config/files"], ["GET", "/api/config/files/a.yaml"], ["DELETE", "/api/config/files/a.yaml"]] as const) {
        const res = await off.inject({ method, url, headers: { host: HOST, authorization: `Bearer ${TOKEN}` } });
        expect(res.statusCode).toBe(409);
        expect(res.json().error).toContain("--config-edit");
      }
    } finally {
      await off.close();
    }
  });

  it("says when the config cannot be written", async () => {
    if (process.getuid?.() === 0) return; // root writes anyway
    await writeFile(path.join(configDir(), "ro.yaml"), "");
    await chmod(configDir(), 0o555);
    try {
      expect(await call("PUT", "/api/config/files/ro.yaml", {}, { content: "x", version: versionOf("") })).toEqual({
        status: 409,
        body: { error: 'cannot write "ro.yaml": permission denied' },
      });
    } finally {
      await chmod(configDir(), 0o755);
      await rm(path.join(configDir(), "ro.yaml"));
    }
  });
});

describe("notification test", () => {
  it("sends through the named notification and passes on what shoutrrr said", async () => {
    const ok = await call("POST", "/api/notifications/ops/test");
    expect(ok.status).toBe(200);
    expect(ok.body.sentAt).toBeTypeOf("number");
    expect(await call("POST", "/api/notifications/broken/test")).toEqual({
      status: 502,
      body: { error: "shoutrrr: failed to send: Bad Request: chat not found" },
    });
    expect(await call("POST", "/api/notifications/nope/test")).toEqual({ status: 404, body: { error: 'unknown notification "nope"' } });
  });
});

describe("web UI", () => {
  let web: FastifyInstance;
  beforeAll(async () => {
    const webDir = path.join(dir, "web");
    await mkdir(path.join(webDir, "assets"), { recursive: true });
    await writeFile(path.join(webDir, "index.html"), "<!doctype html><title>rescade</title>");
    await writeFile(path.join(webDir, "assets", "app-1a2b.js"), "console.log(1)");
    web = await buildServer({ ...deps, webDir });
  });
  afterAll(() => web.close());

  const get = (url: string, headers: Record<string, string> = {}) =>
    web.inject({ method: "GET", url, headers: { host: HOST, ...headers } });

  it("serves the page without the token, also for paths routed in the browser", async () => {
    for (const url of ["/", "/runs/7", "/cascades/daily?tab=log"]) {
      const res = await get(url);
      expect(res.statusCode, `${url}: ${res.body}`).toBe(200);
      expect(res.headers["content-type"]).toContain("text/html");
      expect(res.headers["cache-control"]).toBe("no-cache");
      expect(res.body).toContain("<title>rescade</title>");
    }
    expect((await get("/", { host: "evil.example" })).statusCode).toBe(403);
  });

  it("serves hashed assets as immutable and does not answer a missing file with the page", async () => {
    const asset = await get("/assets/app-1a2b.js");
    expect(asset.statusCode).toBe(200);
    expect(asset.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect((await get("/assets/missing.js")).statusCode).toBe(404);
  });

  it("keeps the API behind the token and its unknown paths as JSON errors", async () => {
    expect((await get("/api/runs")).statusCode).toBe(401);
    expect((await get("/api/nothing")).statusCode).toBe(401);
    const missing = await get("/api/nothing", { authorization: `Bearer ${TOKEN}` });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: "no route GET /api/nothing" });
    expect((await get("/api/runs", { authorization: `Bearer ${TOKEN}` })).statusCode).toBe(200);
    for (const url of ["/%61pi/runs", "/API/runs"]) {
      const res = await get(url);
      expect([200, 401, 404], url).toContain(res.statusCode);
      expect(res.body, url).not.toContain('"cascade"');
    }
    expect((await get(`${DOCS_PATH}/`)).statusCode).toBe(200);
  });

  it("is absent without a web directory", async () => {
    const res = await app.inject({ method: "GET", url: "/", headers: { host: HOST } });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "no route GET /" });
  });
});

describe("OpenAPI document", () => {
  it("is served without the token but behind the Host check", async () => {
    const res = await call("GET", OPENAPI_PATH, { authorization: "" });
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe("3.1.0");
    expect((await call("GET", OPENAPI_PATH, { authorization: "", host: "evil.example" })).status).toBe(403);
    expect((await call("GET", "/api/runs", { authorization: "" })).status).toBe(401);
  });

  it("answers the health check without the token but behind the Host check", async () => {
    const res = await call("GET", HEALTH_PATH, { authorization: "" });
    expect(res).toEqual({ status: 200, body: { ok: true } });
    expect((await call("GET", HEALTH_PATH, { authorization: "", host: "evil.example" })).status).toBe(403);
    const spec = (await call("GET", OPENAPI_PATH)).body;
    expect(spec.paths[HEALTH_PATH].get.security).toEqual([]);
  });

  it("shows Swagger UI without the token but behind the Host check", async () => {
    const get = (url: string, host = HOST) => app.inject({ method: "GET", url, headers: { host } });
    const page = await get(`${DOCS_PATH}/`);
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-type"]).toContain("text/html");
    const initializer = await get(`${DOCS_PATH}/static/swagger-initializer.js`);
    expect(initializer.statusCode).toBe(200);
    expect((await get(`${DOCS_PATH}/json`)).json().paths["/api/runs"]).toBeDefined();
    expect((await get(`${DOCS_PATH}/`, "evil.example")).statusCode).toBe(403);
  });

  it("describes every route with its responses", async () => {
    const spec = (await call("GET", OPENAPI_PATH)).body;
    const operations = Object.entries(spec.paths as Record<string, Record<string, { responses: object }>>).flatMap(
      ([p, methods]) =>
        Object.entries(methods).map(([m, op]) => ({ op: `${m.toUpperCase()} ${p}`, codes: Object.keys(op.responses) })),
    );
    expect(operations.map((o) => o.op).sort()).toEqual([
      "DELETE /api/config/files/{name}",
      "GET /api/cascades",
      "GET /api/config/files",
      "GET /api/config/files/{name}",
      "GET /api/config/schema",
      "GET /api/events",
      "GET /api/health",
      "GET /api/repos",
      "GET /api/repos/{name}/snapshots",
      "GET /api/repos/{name}/snapshots/{id}/ls",
      "GET /api/runs",
      "GET /api/runs/{id}",
      "GET /api/runs/{id}/log",
      "GET /api/status",
      "GET /api/summary",
      "POST /api/cascades/{name}/run",
      "POST /api/config/check",
      "POST /api/config/files/{name}/rename",
      "POST /api/notifications/{name}/test",
      "POST /api/reload",
      "POST /api/repos/{name}/snapshots/{id}/restore",
      "POST /api/runs/{id}/cancel",
      "POST /api/runs/{id}/rerun",
      "PUT /api/config/files/{name}",
    ]);
    for (const { op, codes } of operations) {
      expect(codes.some((c) => c.startsWith("2"))).toBe(true);
      expect(codes).toEqual(expect.arrayContaining(op === `GET ${HEALTH_PATH}` ? ["403"] : ["401", "403"]));
    }
    expect(spec.paths["/api/runs/{id}"].get.responses["200"].content["application/json"].schema).toEqual({
      $ref: "#/components/schemas/RunWithSteps",
    });
  });

  // regenerate with `pnpm vitest run -u`
  it("matches docs/openapi.json", async () => {
    const spec = (await call("GET", OPENAPI_PATH)).body;
    await expect(`${JSON.stringify(spec, null, 2)}\n`).toMatchFileSnapshot("../../../docs/openapi.json");
  });
});
