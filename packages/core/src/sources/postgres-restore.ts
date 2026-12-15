import path from "node:path";
import { PassThrough, type Transform } from "node:stream";
import type { PostgresSource } from "../config/types.js";
import { runProcess } from "../restic/process.js";
import { DEFAULT_REPO_CHECK_TIMEOUT_MS, dumpArgs, execRestic } from "../restic/restic.js";
import { listDir, snapshotSource } from "../restic/snapshots.js";
import { fromProcess, type Outcome } from "../run/output.js";
import {
  dropLines,
  PG_LOCALE_PROVIDER,
  PG_TRANSACTION_TIMEOUT,
  pgEnv,
  pgFailure,
  pgProgram,
  psqlLoadArgs,
  psqlQueryArgs,
  RELATIONS_SQL,
  TRANSACTION_TIMEOUT_LINE,
} from "./pg.js";
import { serverFacts } from "./postgres.js";
import type { SourceRestoreContext } from "./types.js";

type Ctx = SourceRestoreContext<PostgresSource>;

/** One dump of the snapshot and where it goes. */
interface Load {
  /** Path in the snapshot, `/<source>/<db>.sql`. */
  file: string;
  /** The database psql connects to: the dump's own, `postgres` for the whole cluster. */
  database: string;
  cluster: boolean;
}

const CANCELLED: Outcome = { status: "cancelled", reason: "cancelled" };
const ERROR_LINE = /\bERROR:\s+(.*)$/;

/**
 * Loads the dumps of a snapshot into the source's server: `restic dump` of each file into psql, one after another.
 * Everything is checked before the first load: the databases exist and are covered by the source, and hold nothing
 * (unless allowed); a dump of the whole cluster needs a source of `databases: all` and PostgreSQL 15 or newer.
 */
export async function restorePostgres(ctx: Ctx): Promise<Outcome> {
  const { source, snapshot, restic, log } = ctx;
  const info = (line: string) => log("info", line);
  const where = `${source.host}:${source.port}`;
  const of = snapshotSource(snapshot.tags);
  if (of === undefined) return { status: "failed", reason: `snapshot ${snapshot.shortId} has no source: tag, so no dumps to find` };

  // the dumps: /<source>/<db>.sql, or /<source>/all.sql
  const dir = await listDir(restic, ctx.repo, snapshot.id, `/${of}`);
  if (!dir.ok) return dir.problem === "cancelled" ? CANCELLED : { status: "failed", reason: dir.reason };
  const dumps = dir.value.entries.filter((e) => e.type === "file" && e.name.endsWith(".sql")).map((e) => e.path);
  let chosen = dumps;
  if (ctx.paths.length > 0 && !ctx.paths.includes(`/${of}`)) {
    const unknown = ctx.paths.find((p) => !dumps.includes(p));
    if (unknown !== undefined) {
      return { status: "failed", reason: `no dump ${unknown} in snapshot ${snapshot.shortId} (it has ${dumps.join(", ") || "none"})` };
    }
    chosen = dumps.filter((d) => ctx.paths.includes(d));
  }
  if (chosen.length === 0) return { status: "failed", reason: `snapshot ${snapshot.shortId} has no dumps in /${of}` };
  const loads: Load[] = chosen.map((file) => {
    const db = path.posix.basename(file, ".sql");
    return db === "all" ? { file, database: "postgres", cluster: true } : { file, database: db, cluster: false };
  });

  const server = await serverFacts({
    source,
    tools: ctx.tools,
    env: restic.env,
    signal: restic.signal,
    killGraceMs: restic.killGraceMs,
    timeoutMs: restic.repoCheckTimeoutMs,
  });
  if (!server.ok) return server.check.problem === "cancelled" ? CANCELLED : { status: "failed", reason: server.check.reason };
  const { facts, major } = server;
  info(`${where}: PostgreSQL ${facts.version}`);

  // nothing is loaded before every dump has a place to go
  const full: string[] = [];
  for (const load of loads) {
    if (load.cluster) {
      if (source.databases !== "all") {
        return {
          status: "failed",
          reason: `${load.file} is the dump of a whole cluster; source "${ctx.name}" names databases, restore it into a source of databases: all`,
        };
      }
      if (major < PG_LOCALE_PROVIDER) {
        return {
          status: "failed",
          reason:
            `the dump of a whole cluster cannot be loaded into PostgreSQL ${major} (it creates databases with ` +
            `LOCALE_PROVIDER, which servers before ${PG_LOCALE_PROVIDER} do not take, after dropping them): ` +
            `restore it into a directory and load what you need by hand`,
        };
      }
      const others = facts.databases.filter((d) => d !== "postgres");
      if (others.length > 0) full.push(`the cluster at ${where} (databases ${others.join(", ")})`);
      continue;
    }
    if (source.databases !== "all" && !source.databases.includes(load.database)) {
      return { status: "failed", reason: `database "${load.database}" is not one of source "${ctx.name}"` };
    }
    if (!facts.databases.includes(load.database)) {
      return {
        status: "failed",
        reason: `no database "${load.database}" at ${where}: create it first (the dump of one database does not create it)`,
      };
    }
    const relations = await countRelations(ctx, load.database);
    if (typeof relations === "object") return relations;
    if (relations > 0) full.push(`database "${load.database}" (${relations} tables, views and sequences)`);
  }
  if (full.length > 0) {
    for (const f of full) info(`not empty: ${f}`);
    if (!ctx.allowNonEmpty) {
      return {
        status: "failed",
        reason: `${full[0]}${full.length > 1 ? ` and ${full.length - 1} more` : ""} not empty: the dump drops and creates its objects there (allow it with --allow-non-empty)`,
      };
    }
  }

  const strip = major < PG_TRANSACTION_TIMEOUT;
  if (strip) info(`PostgreSQL ${major} does not know transaction_timeout: the dumps go in without "${TRANSACTION_TIMEOUT_LINE}"`);
  const unexpected: string[] = [];
  for (const [i, load] of loads.entries()) {
    info(`loading ${load.file} into ${load.cluster ? "the cluster" : `database "${load.database}"`} (${i + 1} of ${loads.length})`);
    const r = await loadDump(ctx, snapshot.id, load, strip);
    if (r.outcome !== undefined) {
      if (i > 0 && r.outcome.status === "failed") info(`${i} of ${loads.length} dumps were loaded before this one`);
      return r.outcome;
    }
    // loading a cluster as its own superuser drops and creates that login: both fail, and nothing is lost
    const expected = [`current user cannot be dropped`, `role "${source.user}" already exists`];
    for (const e of r.errors) {
      if (expected.includes(e)) info(`expected: ERROR: ${e}`);
      else unexpected.push(e);
    }
  }
  if (unexpected.length > 0) {
    return {
      status: "warning",
      reason: `${unexpected.length} error${unexpected.length === 1 ? "" : "s"} while loading the cluster, the first: ${unexpected[0]}`,
    };
  }
  return { status: "success" };
}

/** Relations outside the system schemas of `database`, or the outcome of failing to ask. */
async function countRelations(ctx: Ctx, database: string): Promise<number | Outcome> {
  const out: string[] = [];
  const r = await runProcess({
    command: pgProgram(ctx.tools, "psql"),
    args: psqlQueryArgs(ctx.source, database, RELATIONS_SQL),
    env: pgEnv(ctx.restic.env, ctx.source),
    timeoutMs: ctx.restic.repoCheckTimeoutMs ?? DEFAULT_REPO_CHECK_TIMEOUT_MS,
    signal: ctx.restic.signal,
    killGraceMs: ctx.restic.killGraceMs,
    onLine: (stream, line) => stream === "stdout" && out.push(line),
  });
  if (r.cancelled) return CANCELLED;
  const n = Number(out[0]);
  if (r.code !== 0 || !Number.isInteger(n)) {
    return { status: "failed", reason: `cannot look into database "${database}": ${pgFailure(r.stderrTail) ?? `psql exit code ${r.code}`}` };
  }
  return n;
}

/**
 * `restic dump` piped into psql. psql's stdin ends only when restic has written the whole file: a dump cut short
 * would otherwise be committed. When restic fails, psql is stopped before it reads the end, and its transaction
 * is rolled back; when psql stops (an error), restic is stopped.
 */
async function loadDump(ctx: Ctx, snapshot: string, load: Load, strip: boolean): Promise<{ outcome?: Outcome; errors: string[] }> {
  const { restic, source, log } = ctx;
  const outer = restic.signal;
  const ac = new AbortController();
  const stop = () => ac.abort();
  if (outer?.aborted) return { outcome: CANCELLED, errors: [] };
  outer?.addEventListener("abort", stop, { once: true });

  const pipe: Transform = strip ? dropLines((l) => l === TRANSACTION_TIMEOUT_LINE) : new PassThrough();
  const errors: string[] = [];
  let resticDone = false;
  let stoppedByPsql = false;
  try {
    const psql = runProcess({
      command: pgProgram(ctx.tools, "psql"),
      args: psqlLoadArgs(source, load.database, load.cluster),
      env: pgEnv(restic.env, source),
      stdin: pipe,
      signal: ac.signal,
      killGraceMs: restic.killGraceMs,
      onLine: (stream, line) => {
        log(stream, line);
        const m = ERROR_LINE.exec(line);
        if (m) errors.push(m[1]!);
      },
    }).then((r) => {
      if (!resticDone) {
        stoppedByPsql = true;
        ac.abort();
      }
      return r;
    });
    const dumped = await execRestic({ ...restic, signal: ac.signal }, ctx.repo, dumpArgs(snapshot, load.file), {
      stdout: pipe,
      onLine: (_stream, line) => log("stderr", line),
    });
    resticDone = true;
    if (dumped.code === 0 && !dumped.cancelled) pipe.end();
    else ac.abort();
    const loaded = await psql;

    if (outer?.aborted) return { outcome: CANCELLED, errors };
    if (!stoppedByPsql && (dumped.code !== 0 || dumped.cancelled)) {
      const failed = fromProcess(dumped, "restic dump");
      return { outcome: { ...failed, reason: `${failed.reason ?? "restic dump failed"}; nothing of ${load.file} was committed` }, errors };
    }
    if (loaded.code !== 0) {
      const why = errors[0] ?? pgFailure(loaded.stderrTail) ?? loaded.spawnError ?? "no error message";
      return {
        outcome: {
          status: "failed",
          ...(loaded.code === null ? {} : { exitCode: loaded.code }),
          reason: `loading ${load.file} into ${load.cluster ? "the cluster" : `database "${load.database}"`} failed (psql exit code ${loaded.code ?? "none"}): ${why}`,
          stderrTail: loaded.stderrTail,
        },
        errors,
      };
    }
    return { errors };
  } finally {
    outer?.removeEventListener("abort", stop);
    pipe.destroy();
  }
}
