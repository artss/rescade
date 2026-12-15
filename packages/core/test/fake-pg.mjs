#!/usr/bin/env node
// A stand-in for psql, pg_dump and pg_dumpall in tests: link it under those names (see helpers/fake-pg.ts).
//
// State in $FAKE_PG_STATE:
//   calls.jsonl   one line per call: { program, pid, args, password, sslmode, envKeys }
//   sigterm       created when a hanging call receives SIGTERM
//
// Switches (environment):
//   FAKE_PG_CLIENT_VERSION=19.1       what --version reports
//   FAKE_PG_SERVER_VERSION_NUM=180001 server_version_num of the server
//   FAKE_PG_SUPERUSER=t|f             whether the login is a superuser (default t)
//   FAKE_PG_DATABASES=a,b             databases of the server (default postgres,app)
//   FAKE_PG_PASSWORD=x                the password the server wants (default: any)
//   FAKE_PG_DOWN=1                    the server refuses connections
//   FAKE_PG_HANG=<program>            hang in <program> until signalled; SIGTERM exits with 143
//                                     ("load": only psql loading a dump)
//   FAKE_PG_DUMP_FAIL=<db>            pg_dump of <db> fails (exit 1) after writing part of the dump
//   FAKE_PG_RELATIONS=app=3,wiki=0    tables and the like in a database (default 0)
//   FAKE_PG_LOAD_FAIL=<db>            loading a dump into <db> fails with an ERROR (exit 3 with ON_ERROR_STOP)
//   FAKE_PG_CLUSTER_ERROR=1           loading the cluster gives one more ERROR than the expected two
//
// pg_dump writes "-- dump of <db> at <host>", "SET transaction_timeout = 0;", a line per switch it got and
// "SELECT 1;"; pg_dumpall "-- dump of the cluster at <host>" and the same.
// psql without --command reads a dump from stdin and appends it to loaded/<db>.sql; a server before 17
// (FAKE_PG_SERVER_VERSION_NUM) refuses SET transaction_timeout, as a real one does.
import fs from "node:fs";
import path from "node:path";

const env = process.env;
const program = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const state = env.FAKE_PG_STATE;
if (!state) {
  process.stderr.write(`${program}: FAKE_PG_STATE is not set\n`);
  process.exit(2);
}
fs.appendFileSync(
  path.join(state, "calls.jsonl"),
  JSON.stringify({
    program,
    pid: process.pid,
    args,
    password: env.PGPASSWORD ?? null,
    sslmode: env.PGSSLMODE ?? null,
    envKeys: Object.keys(env).filter((k) => k.startsWith("PG")).sort(),
  }) + "\n",
);

const fail = (code, line) => {
  process.stderr.write(line + "\n");
  process.exit(code);
};
const option = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

if (args[0] === "--version") {
  const names = { psql: "psql", pg_dump: "pg_dump", pg_dumpall: "pg_dumpall" };
  process.stdout.write(`${names[program] ?? program} (PostgreSQL) ${env.FAKE_PG_CLIENT_VERSION ?? "19.1"}\n`);
  process.exit(0);
}

const loading = program === "psql" && !args.includes("--command");
if (env.FAKE_PG_HANG === program || (env.FAKE_PG_HANG === "load" && loading)) {
  process.on("SIGTERM", () => {
    fs.writeFileSync(path.join(state, "sigterm"), program);
    process.exit(143);
  });
  setInterval(() => {}, 1000);
} else {
  connect();
  if (program === "psql") psql();
  else dump();
}

function connect() {
  const host = option("host") ?? "localhost";
  const port = option("port") ?? "5432";
  const user = option("username") ?? "postgres";
  const db = option("dbname") ?? (program === "pg_dumpall" ? "postgres" : user);
  if (!args.includes("--no-password")) fail(2, `${program}: error: expected --no-password`);
  const where = `connection to server at "${host}" (10.0.0.1), port ${port} failed`;
  if (env.FAKE_PG_DOWN === "1") fail(2, `${program}: error: ${where}: Connection refused\n\tIs the server running on that host and accepting TCP/IP connections?`);
  if (env.FAKE_PG_PASSWORD !== undefined && env.PGPASSWORD !== env.FAKE_PG_PASSWORD) {
    fail(2, `${program}: error: ${where}: FATAL:  password authentication failed for user "${user}"`);
  }
  if (!databases().includes(db)) fail(2, `${program}: error: ${where}: FATAL:  database "${db}" does not exist`);
}

function databases() {
  return (env.FAKE_PG_DATABASES ?? "postgres,app").split(",").filter(Boolean);
}

function psql() {
  const commands = args.flatMap((a, i) => (args[i - 1] === "--command" ? [a] : []));
  if (commands.length === 0) return load();
  for (const sql of commands) {
    if (sql.includes("server_version_num")) {
      const num = env.FAKE_PG_SERVER_VERSION_NUM ?? "180001";
      const major = Math.floor(Number(num) / 10000);
      process.stdout.write(`${num}|${major}.1 (fake)|${env.FAKE_PG_SUPERUSER ?? "t"}\n`);
    } else if (sql.includes("pg_database")) {
      process.stdout.write(databases().map((d) => d + "\n").join(""));
    } else if (sql.includes("pg_class")) {
      const counts = Object.fromEntries((env.FAKE_PG_RELATIONS ?? "").split(",").filter(Boolean).map((p) => p.split("=")));
      process.stdout.write(`${counts[option("dbname")] ?? 0}\n`);
    } else {
      fail(3, `psql: ERROR: the fake does not know: ${sql}`);
    }
  }
  process.exit(0);
}

function load() {
  const db = option("dbname");
  const user = option("username") ?? "postgres";
  const stop = args.includes("--set=ON_ERROR_STOP=1");
  const chunks = [];
  process.stdin.on("data", (c) => chunks.push(c));
  process.stdin.on("end", () => {
    const text = Buffer.concat(chunks).toString("utf8");
    fs.mkdirSync(path.join(state, "loaded"), { recursive: true });
    const errors = [];
    if (Number(env.FAKE_PG_SERVER_VERSION_NUM ?? "180001") < 170000 && text.includes("SET transaction_timeout")) {
      errors.push('unrecognized configuration parameter "transaction_timeout"');
    }
    if (env.FAKE_PG_LOAD_FAIL === db) errors.push('relation "items" already exists');
    if (text.startsWith("-- dump of the cluster")) {
      errors.push("current user cannot be dropped", `role "${user}" already exists`);
      if (env.FAKE_PG_CLUSTER_ERROR === "1") errors.push('database "app" is being accessed by other users');
    }
    for (const [i, e] of errors.entries()) {
      process.stderr.write(`psql:<stdin>:${i + 2}: ERROR:  ${e}\n`);
      if (stop) process.exit(3);
    }
    fs.appendFileSync(path.join(state, "loaded", `${db}.sql`), text);
    process.exit(0);
  });
}

function dump() {
  const host = option("host");
  const db = option("dbname");
  const lines = [program === "pg_dumpall" ? `-- dump of the cluster at ${host}` : `-- dump of ${db} at ${host}`, "SET transaction_timeout = 0;"];
  for (const a of args) if (a === "--clean" || a === "--if-exists" || a.startsWith("--format=")) lines.push(`-- ${a}`);
  lines.push("SELECT 1;");
  const text = lines.map((l) => l + "\n").join("");
  const file = option("file");
  const write = (t) => (file === undefined ? process.stdout.write(t) : fs.appendFileSync(file, t));
  if (env.FAKE_PG_DUMP_FAIL !== undefined && env.FAKE_PG_DUMP_FAIL === db) {
    write(lines[0] + "\n");
    fail(1, `${program}: error: query failed: ERROR:  permission denied for table secret`);
  }
  write(text);
  process.exit(0);
}
