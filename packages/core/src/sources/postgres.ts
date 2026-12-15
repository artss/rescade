import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import type { PostgresSource } from "../config/types.js";
import { describeExit } from "../restic/ensure.js";
import { runProcess, type ProcessResult } from "../restic/process.js";
import {
  DEFAULT_REPO_CHECK_TIMEOUT_MS,
  execRestic,
  relativeBackupArgs,
  snapshotTags,
  stdinBackupArgs,
} from "../restic/restic.js";
import { backupSummary, fromProcess, jsonOutput, readableJsonLine, type Outcome } from "../run/output.js";
import { formatDuration } from "../config/schema.js";
import {
  dumpPath,
  isFatalConnectionError,
  parseCheckOutput,
  parseClientMajor,
  pgEnv,
  pgFailure,
  pgDumpallArgs,
  pgDumpArgs,
  pgProgram,
  psqlCheckArgs,
  serverMajor,
  type PgProgram,
  type ServerFacts,
} from "./pg.js";
import type { SourceBackupContext, SourceCheck, SourceCheckContext, SourceType } from "./types.js";

/** The program that dumps the source: pg_dumpall for the whole cluster, pg_dump otherwise. */
export const dumpProgram = (source: PostgresSource): PgProgram => (source.databases === "all" ? "pg_dumpall" : "pg_dump");

type CheckFailure = Extract<SourceCheck, { ok: false }>;

const notFound = (program: string, error: string): CheckFailure => ({
  ok: false,
  problem: "error",
  reason: `${program} could not be started (${error}): install the PostgreSQL client or set RESCADE_PG_BIN_DIR`,
});

/** The major version of the bundled dump program, from `--version`. */
async function clientMajor(ctx: SourceCheckContext<PostgresSource>): Promise<{ major: number } | SourceCheck> {
  const program = pgProgram(ctx.tools, dumpProgram(ctx.source));
  const out: string[] = [];
  const r = await runProcess({
    command: program,
    args: ["--version"],
    env: pgEnv(ctx.env, ctx.source),
    timeoutMs: ctx.timeoutMs ?? DEFAULT_REPO_CHECK_TIMEOUT_MS,
    signal: ctx.signal,
    killGraceMs: ctx.killGraceMs,
    onLine: (stream, line) => stream === "stdout" && out.push(line),
  });
  if (r.cancelled) return { ok: false, problem: "cancelled", reason: "cancelled" };
  if (r.spawnError !== undefined) return notFound(program, r.spawnError);
  const major = parseClientMajor(out.join("\n"));
  if (r.code !== 0 || major === undefined) {
    return { ok: false, problem: "error", reason: `cannot tell the version of ${program}: ${out[0] ?? pgFailure(r.stderrTail) ?? `exit code ${r.code}`}` };
  }
  return { major };
}

/**
 * Connects with psql: the server is reachable, the login works, the server is not newer than the bundled
 * pg_dump (which refuses to dump it) and the databases exist.
 */
export async function checkPostgres(ctx: SourceCheckContext<PostgresSource>): Promise<SourceCheck> {
  const { source } = ctx;
  const client = await clientMajor(ctx);
  if ("ok" in client) return client;
  const server = await serverFacts(ctx);
  if (!server.ok) return server.check;
  const { facts, major } = server;
  const where = `${source.host}:${source.port}`;

  const program = dumpProgram(source);
  if (major > client.major) {
    return {
      ok: false,
      problem: "error",
      reason: `server ${major}, bundled ${program} ${client.major}; ${program} cannot dump a newer server, update the image (or the PostgreSQL client)`,
    };
  }
  if (source.databases !== "all") {
    const missing = source.databases.filter((d) => !facts.databases.includes(d));
    if (missing.length > 0) {
      const list = missing.map((d) => `"${d}"`).join(", ");
      return { ok: false, problem: "error", reason: `no database ${list} at ${where} (or it does not allow connections)` };
    }
  }
  const warnings: string[] = [];
  if (source.databases === "all" && !facts.superuser) {
    warnings.push(`"${source.user}" is not a superuser; pg_dumpall of the whole cluster will likely fail`);
  }
  return { ok: true, info: `PostgreSQL ${facts.version}, ${program} ${client.major}`, warnings };
}

export type ServerAnswer = { ok: true; facts: ServerFacts; major: number } | { ok: false; check: CheckFailure };

/** Connects with psql and asks for the server's version, whether the login is a superuser, and the databases. */
export async function serverFacts(ctx: Omit<SourceCheckContext<PostgresSource>, "name">): Promise<ServerAnswer> {
  const { source } = ctx;
  const fail = (problem: "unreachable" | "error" | "cancelled", reason: string): ServerAnswer => ({
    ok: false,
    check: { ok: false, problem, reason },
  });
  const psql = pgProgram(ctx.tools, "psql");
  const timeoutMs = ctx.timeoutMs ?? DEFAULT_REPO_CHECK_TIMEOUT_MS;
  const out: string[] = [];
  const r = await runProcess({
    command: psql,
    args: psqlCheckArgs(source),
    env: pgEnv(ctx.env, source),
    timeoutMs,
    signal: ctx.signal,
    killGraceMs: ctx.killGraceMs,
    onLine: (stream, line) => stream === "stdout" && out.push(line),
  });
  const where = `${source.host}:${source.port}`;
  if (r.cancelled) return fail("cancelled", "cancelled");
  if (r.spawnError !== undefined) return { ok: false, check: notFound(psql, r.spawnError) };
  if (r.timedOut) return fail("unreachable", `postgres at ${where} did not respond within ${formatDuration(timeoutMs)}`);
  if (r.code !== 0) {
    const last = pgFailure(r.stderrTail) ?? `psql exit code ${r.code}`;
    const fatal = isFatalConnectionError(r.stderrTail.join("\n"));
    return fail(fatal ? "error" : "unreachable", `cannot connect to postgres at ${where}: ${last}`);
  }
  const facts = parseCheckOutput(out);
  if (!facts) return fail("error", `unexpected answer from postgres at ${where}: ${out[0] ?? "nothing"}`);
  return { ok: true, facts, major: serverMajor(facts.versionNum) };
}

const CANCELLED: Outcome = { status: "cancelled", reason: "cancelled" };

/**
 * restic runs the dump itself (`--stdin-from-command`) and passes its stderr on as "subprocess <program path>: ...".
 * When the dump fails, restic saves no snapshot and exits with 130 ("context canceled"); the reason is the dump's.
 */
const SUBPROCESS = /^subprocess \S+: (.*)$/;
const COMMAND_FAILED = /command failed: (.+)$/;

function streamFailure(r: ProcessResult, program: string): Outcome | undefined {
  const readable = r.stderrTail.map((l) => readableJsonLine(l));
  const failed = readable.map((l) => COMMAND_FAILED.exec(l)?.[1]).find((m) => m !== undefined);
  if (failed === undefined) return undefined;
  const own = readable.flatMap((l) => {
    const m = SUBPROCESS.exec(l);
    return m ? [m[1]!] : [];
  });
  const code = /^exit status (\d+)$/.exec(failed)?.[1];
  const why = pgFailure(own);
  return {
    status: "failed",
    ...(code === undefined ? {} : { exitCode: Number(code) }),
    reason: `${program} failed (${code === undefined ? failed : `exit code ${code}`})${why === undefined ? "" : `: ${why}`}`,
    stderrTail: readable,
  };
}

/** A dump that rescade runs itself, into the staging directory. */
function dumpFailure(r: ProcessResult, what: string): Outcome | undefined {
  if (r.cancelled) return CANCELLED;
  if (r.spawnError !== undefined) return { status: "failed", reason: `${what} could not be started: ${r.spawnError}` };
  if (r.code === 0) return undefined;
  const why = pgFailure(r.stderrTail);
  return {
    status: "failed",
    ...(r.code === null ? {} : { exitCode: r.code }),
    reason: `${what} failed (${describeExit(r)})${why === undefined ? "" : `: ${why}`}`,
    stderrTail: r.stderrTail,
  };
}

/**
 * One run = one snapshot. One database or the whole cluster: restic reads the dump from the dump program's stdout,
 * nothing touches the disk. Several databases: each is dumped into `<staging>/<repo>/<source>/<db>.sql`, then one
 * restic backup of `<source>` from `<staging>/<repo>`, so the snapshot holds `/<source>/<db>.sql` and its path
 * stays the same from run to run (restic finds the parent snapshot by it). The directory is per repo because the
 * repo's mutex is what keeps two backups of the source from sharing it.
 */
async function backupPostgres(ctx: SourceBackupContext<PostgresSource>): Promise<Outcome> {
  const { name, source, step, restic, tools, log } = ctx;
  const info = (line: string) => log("info", line);
  const check = await checkPostgres({
    name,
    source,
    tools,
    env: restic.env,
    ...(restic.signal === undefined ? {} : { signal: restic.signal }),
    ...(restic.killGraceMs === undefined ? {} : { killGraceMs: restic.killGraceMs }),
    ...(restic.repoCheckTimeoutMs === undefined ? {} : { timeoutMs: restic.repoCheckTimeoutMs }),
  });
  if (!check.ok) return check.problem === "cancelled" ? CANCELLED : { status: "failed", reason: check.reason };
  if (check.info !== undefined) info(`${source.host}:${source.port}: ${check.info}`);
  for (const w of check.warnings) info(`warning: ${w}`);

  const tags = snapshotTags(name, source, step);
  const env = pgEnv(restic.env, source);
  const output = jsonOutput(log, backupSummary);
  const finish = (r: ProcessResult): Outcome => ({
    ...fromProcess({ ...r, stderrTail: r.stderrTail.map((l) => readableJsonLine(l)) }, "restic backup"),
    ...(output.summary() === undefined ? {} : { summary: output.summary() }),
  });

  if (source.databases === "all" || source.databases.length === 1) {
    const db = source.databases === "all" ? "all" : source.databases[0]!;
    const program = dumpProgram(source);
    const command = [pgProgram(tools, program), ...(db === "all" ? pgDumpallArgs(source) : pgDumpArgs(source, db))];
    info(`${program} of ${db === "all" ? "the whole cluster" : `database "${db}"`} into /${dumpPath(name, db)}`);
    const r = await execRestic(restic, step.repo, stdinBackupArgs(dumpPath(name, db), tags, command), { onLine: output.onLine, env });
    if (r.cancelled) return CANCELLED;
    return (r.code === 0 ? undefined : streamFailure(r, program)) ?? finish(r);
  }

  if (tools.stagingDir === undefined) {
    return { status: "failed", reason: "dumps of several databases need a staging directory (the daemon's is <data dir>/staging)" };
  }
  const base = path.join(tools.stagingDir, step.repo);
  const dir = path.join(base, name);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    for (const db of source.databases) {
      info(`pg_dump of database "${db}" into /${dumpPath(name, db)}`);
      const r = await runProcess({
        command: pgProgram(tools, "pg_dump"),
        args: pgDumpArgs(source, db, path.join(dir, `${db}.sql`)),
        env,
        ...(restic.signal === undefined ? {} : { signal: restic.signal }),
        ...(restic.killGraceMs === undefined ? {} : { killGraceMs: restic.killGraceMs }),
        onLine: log,
      });
      const failed = dumpFailure(r, `pg_dump of database "${db}"`);
      if (failed) return failed;
    }
    const r = await execRestic(restic, step.repo, relativeBackupArgs([name], tags), { onLine: output.onLine, cwd: base });
    return finish(r);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export const postgresSource: SourceType<PostgresSource> = {
  type: "postgres",
  check: checkPostgres,
  backup: backupPostgres,
};
