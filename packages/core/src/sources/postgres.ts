import type { PostgresSource } from "../config/types.js";
import { runProcess } from "../restic/process.js";
import { DEFAULT_REPO_CHECK_TIMEOUT_MS } from "../restic/restic.js";
import { formatDuration } from "../config/schema.js";
import {
  isFatalConnectionError,
  parseCheckOutput,
  parseClientMajor,
  pgEnv,
  pgFailure,
  pgProgram,
  psqlCheckArgs,
  serverMajor,
  type PgProgram,
} from "./pg.js";
import type { SourceCheck, SourceCheckContext, SourceType } from "./types.js";

/** The program that dumps the source: pg_dumpall for the whole cluster, pg_dump otherwise. */
export const dumpProgram = (source: PostgresSource): PgProgram => (source.databases === "all" ? "pg_dumpall" : "pg_dump");

const notFound = (program: string, error: string): SourceCheck => ({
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
  if (r.cancelled) return { ok: false, problem: "cancelled", reason: "cancelled" };
  if (r.spawnError !== undefined) return notFound(psql, r.spawnError);
  if (r.timedOut) {
    return { ok: false, problem: "unreachable", reason: `postgres at ${where} did not respond within ${formatDuration(timeoutMs)}` };
  }
  if (r.code !== 0) {
    const last = pgFailure(r.stderrTail) ?? `psql exit code ${r.code}`;
    const fatal = isFatalConnectionError(r.stderrTail.join("\n"));
    return { ok: false, problem: fatal ? "error" : "unreachable", reason: `cannot connect to postgres at ${where}: ${last}` };
  }

  const facts = parseCheckOutput(out);
  if (!facts) return { ok: false, problem: "error", reason: `unexpected answer from postgres at ${where}: ${out[0] ?? "nothing"}` };

  const server = serverMajor(facts.versionNum);
  const program = dumpProgram(source);
  if (server > client.major) {
    return {
      ok: false,
      problem: "error",
      reason: `server ${server}, bundled ${program} ${client.major}; ${program} cannot dump a newer server, update the image (or the PostgreSQL client)`,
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

export const postgresSource: SourceType<PostgresSource> = {
  type: "postgres",
  check: checkPostgres,
  async backup() {
    return { status: "failed", reason: "backups of postgres sources are not implemented yet" };
  },
};
