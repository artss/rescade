import path from "node:path";
import type { PostgresSource } from "../config/types.js";
import type { SourceTools } from "./types.js";

/** The client programs rescade runs; all from the same PostgreSQL release. */
export type PgProgram = "psql" | "pg_dump" | "pg_dumpall";

export const pgProgram = (tools: SourceTools, name: PgProgram): string =>
  tools.pgBinDir === undefined ? name : path.join(tools.pgBinDir, name);

/**
 * Variables that choose the server, the login or the database: rescade sets the connection itself, so these are
 * not taken from its own environment. Others (PGSSLROOTCERT, PGCONNECT_TIMEOUT, ...) pass through.
 */
export const PG_CONNECTION_VARS = new Set([
  "PGHOST",
  "PGHOSTADDR",
  "PGPORT",
  "PGUSER",
  "PGPASSWORD",
  "PGPASSFILE",
  "PGDATABASE",
  "PGSERVICE",
  "PGSERVICEFILE",
  "PGSSLMODE",
  "PGOPTIONS",
]);

/** Seconds libpq waits for a connection unless PGCONNECT_TIMEOUT says otherwise. */
export const PG_CONNECT_TIMEOUT_S = 10;

/** Environment of a client program: the password goes here, never into the arguments. */
export function pgEnv(base: Record<string, string | undefined>, source: PostgresSource): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v !== undefined && !PG_CONNECTION_VARS.has(k)) env[k] = v;
  }
  env.PGCONNECT_TIMEOUT ??= String(PG_CONNECT_TIMEOUT_S);
  env.PGAPPNAME = "rescade";
  if (source.password !== undefined) env.PGPASSWORD = source.password;
  if (source.sslmode !== undefined) env.PGSSLMODE = source.sslmode;
  return env;
}

/**
 * Where to connect, in the `--name=value` form (a value starting with "-" stays a value).
 * `--no-password`: never wait for a password prompt that nobody answers.
 */
export function pgConnectionArgs(source: PostgresSource, database?: string): string[] {
  const args = [`--host=${source.host}`, `--port=${source.port}`, `--username=${source.user}`, "--no-password"];
  if (database !== undefined) args.push(`--dbname=${database}`);
  return args;
}

/** The database psql connects to for checks: the first one dumped, `postgres` for the whole cluster. */
export const checkDatabase = (source: PostgresSource): string => (source.databases === "all" ? "postgres" : source.databases[0]!);

/** Server version and whether the login is a superuser; then the databases one can connect to, one per line. */
const CHECK_SQL = [
  "SELECT current_setting('server_version_num'), current_setting('server_version'), rolsuper FROM pg_roles WHERE rolname = current_user",
  "SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate",
];

export function psqlCheckArgs(source: PostgresSource): string[] {
  return [
    "--no-psqlrc",
    "--no-align",
    "--tuples-only",
    "--set=ON_ERROR_STOP=1",
    ...pgConnectionArgs(source, checkDatabase(source)),
    ...CHECK_SQL.flatMap((sql) => ["--command", sql]),
  ];
}

export interface ServerFacts {
  /** server_version_num, e.g. 180001. */
  versionNum: number;
  /** server_version as the server says it, e.g. "18.1 (Debian 18.1-1.pgdg13+1)". */
  version: string;
  superuser: boolean;
  databases: string[];
}

/** The output of psqlCheckArgs; undefined when it is not what the queries give. */
export function parseCheckOutput(lines: string[]): ServerFacts | undefined {
  const [first, ...rest] = lines;
  const m = /^(\d+)\|(.*)\|([tf])$/.exec(first ?? "");
  if (!m) return undefined;
  return { versionNum: Number(m[1]), version: m[2]!, superuser: m[3] === "t", databases: rest.filter((l) => l !== "") };
}

/** The major version of a server_version_num: 180001 -> 18; before 10 two numbers were the major one (90624 -> 9.6). */
export function serverMajor(versionNum: number): number {
  return versionNum >= 100_000
    ? Math.floor(versionNum / 10_000)
    : Math.floor(versionNum / 10_000) + (Math.floor(versionNum / 100) % 100) / 10;
}

/** "pg_dump (PostgreSQL) 18.1", "pg_dump (PostgreSQL) 19beta2" -> 18, 19. */
export function parseClientMajor(text: string): number | undefined {
  const m = /\(PostgreSQL\)\s+(\d+)/.exec(text);
  return m ? Number(m[1]) : undefined;
}

/**
 * Connection failures that will not go away by waiting: a wrong login or database. Anything else (refused,
 * no such host, timeout, server starting up) may be a server that is down for now.
 */
const FATAL_CONNECTION = [
  /password authentication failed/i,
  /role ".*" does not exist/i,
  /database ".*" does not exist/i,
  /no pg_hba\.conf entry/i,
  /fe_sendauth: no password supplied/i,
  /permission denied for database/i,
  /server does not support SSL/i,
  /certificate/i,
];

export function isFatalConnectionError(text: string): boolean {
  return FATAL_CONNECTION.some((re) => re.test(text));
}

/**
 * The reason a client program gave for failing: its last "<program>: error: ..." line, without that prefix
 * (libpq adds indented hints after it, "Is the server running on that host ...?"); else the last line.
 */
export function pgFailure(stderrTail: string[]): string | undefined {
  const lines = stderrTail.filter((l) => l.trim() !== "");
  const error = [...lines].reverse().find((l) => /^[\w.-]+: (error|fatal): /.test(l));
  return error === undefined ? lines.at(-1)?.trim() : error.replace(/^[\w.-]+: (error|fatal): /, "");
}

/**
 * pg_dump of one database: plain SQL (restic deduplicates it; compressed it would not), with DROP ... IF EXISTS
 * before each object so that a restore can replace what is there. Without `--file` it writes to stdout.
 */
export function pgDumpArgs(source: PostgresSource, database: string, file?: string): string[] {
  return [
    "--format=plain",
    "--clean",
    "--if-exists",
    ...pgConnectionArgs(source, database),
    ...(file === undefined ? [] : [`--file=${file}`]),
  ];
}

/** pg_dumpall of the whole cluster: roles, tablespaces and every database, with DROP ... IF EXISTS. */
export function pgDumpallArgs(source: PostgresSource): string[] {
  return ["--clean", "--if-exists", ...pgConnectionArgs(source)];
}

/** Where a dump is in the snapshot of a source: `<source>/<database>.sql`, `<source>/all.sql` for the cluster. */
export const dumpPath = (source: string, database: string | "all"): string => `${source}/${database}.sql`;
