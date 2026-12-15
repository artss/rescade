import { z } from "zod";
import { fromZod, isPlainObject, type Issue } from "./issues.js";
import { DEFAULT_NOTIFY_EVENTS, NOTIFY_EVENTS, type BackupSource, type Cascade, type FilesSource, type PostgresSource, type Notification, type Repo, type Retention } from "./types.js";

/* ---------- durations ---------- */

export const DURATION_RE = /^(\d+)(ms|s|m|h|d)$/;
const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** "30s", "10m", "2h", "1d", "250ms" -> milliseconds. */
export function parseDuration(text: string): number {
  const match = DURATION_RE.exec(text);
  if (!match) throw new Error(`invalid duration "${text}"`);
  return Number(match[1]) * UNIT_MS[match[2]!]!;
}

/** Milliseconds -> "250ms", "45s", "10m", "1m30s", "2h", "2h15m". */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 === 0 ? `${m}m` : `${m}m${s % 60}s`;
  const h = Math.floor(m / 60);
  return m % 60 === 0 ? `${h}h` : `${h}h${m % 60}m`;
}

export const duration = z
  .string()
  .regex(DURATION_RE, 'expected a duration such as "30s", "10m" or "2h"');

/* ---------- shared pieces ---------- */

/** A reference to another entry by name. */
export const ref = z.string().min(1);

const stringList = z.array(z.string().min(1));

/** Environment values may be written as numbers or booleans in YAML; they are strings in the end. */
const envValue = z.union([z.string(), z.number(), z.boolean()]).transform((v) => String(v));
export const envMap = z.record(z.string(), envValue);

/* ---------- repos ---------- */

const count = z.number().int().min(0);

export const RetentionSchema = z
  .strictObject({
    last: count.optional(),
    hourly: count.optional(),
    daily: count.optional(),
    weekly: count.optional(),
    monthly: count.optional(),
    yearly: count.optional(),
    within: z
      .string()
      .regex(/^(\d+[ymdh])+$/, 'expected a restic duration such as "2y6m" or "30d"')
      .optional(),
  })
  .refine((r) => Object.values(r).some((v) => v !== undefined), {
    error: "retention must set at least one of: last, hourly, daily, weekly, monthly, yearly, within",
  });

/** Display group in the web interface. */
const group = z.string().min(1).optional();

export const RepoSchema = z.strictObject({
  group,
  path: z.string().min(1),
  password: z.string().min(1),
  from: ref.optional(),
  retention: RetentionSchema.optional(),
  env: envMap.optional(),
  options: envMap.optional(),
});

export function normalizeRepo(v: z.output<typeof RepoSchema>): Repo {
  return {
    group: v.group,
    path: v.path,
    password: v.password,
    from: v.from,
    retention: v.retention as Retention | undefined,
    env: v.env ?? {},
    options: v.options ?? {},
  };
}

/* ---------- sources ---------- */

/** Kinds of sources; `files` is the default, so `type` may be left out for it. */
export const SOURCE_TYPES = ["files", "postgres"] as const;

/** Prefixes of the tags rescade puts on every snapshot itself (`source:<name>`, `type:<type>`). */
export const RESERVED_TAG_PREFIXES = ["source:", "type:"] as const;

/** Tags of a source or a backup step: the prefixes rescade sets itself are not allowed. */
export const tagList = z.array(
  z
    .string()
    .min(1)
    .refine((t) => !RESERVED_TAG_PREFIXES.some((p) => t.startsWith(p)), {
      error: `tags starting with ${RESERVED_TAG_PREFIXES.map((p) => `"${p}"`).join(" or ")} are set by rescade itself`,
    }),
);

export const FilesSourceSchema = z.strictObject({
  type: z.enum(["files"]).optional(),
  include: stringList.min(1, "a source needs at least one path in include"),
  exclude: stringList.optional(),
  tags: tagList.optional(),
  "one-file-system": z.boolean().optional(),
  "exclude-caches": z.boolean().optional(),
});

/** libpq's sslmode values, passed on as PGSSLMODE. */
export const PG_SSLMODES = ["disable", "allow", "prefer", "require", "verify-ca", "verify-full"] as const;

/**
 * A database name. pg_dump and psql read a `--dbname` with "=" or a URI prefix as a connection string, so such names
 * are refused rather than passed on; the dump of a database is `<source>/<name>.sql` in the snapshot, so no "/",
 * and "all" is the name of the whole cluster's dump.
 */
const databaseName = z
  .string()
  .min(1)
  .refine((v) => !v.includes("=") && !v.includes("/") && !/^postgres(ql)?:\/\//i.test(v), {
    error: 'a database name must not contain "=" or "/" or start with postgres://',
  })
  .refine((v) => v !== "all", { error: 'a database named "all" cannot be listed: its dump would be taken for the whole cluster\'s' });

const PORT_RANGE = "expected a port number from 1 to 65535";

/** A port written as a number, or as a string of digits (what ${VAR} gives). */
const port = z
  .union([
    z.number().int().min(1, PORT_RANGE).max(65535, PORT_RANGE),
    z.string().regex(/^\d+$/, "expected a port number"),
  ])
  .transform((v) => Number(v))
  .refine((v) => v >= 1 && v <= 65535, { error: PORT_RANGE });

export const PostgresSourceSchema = z.strictObject({
  type: z.enum(["postgres"]),
  host: z.string().min(1),
  port: port.optional(),
  user: z.string().min(1),
  password: z.string().min(1).optional(),
  databases: z.union([z.enum(["all"]), z
      .array(databaseName)
      .min(1, 'list at least one database or write "all"')
      .refine((list) => new Set(list).size === list.length, { error: "a database is listed more than once" })], {
    error: 'expected a list of database names or "all"',
  }),
  sslmode: z.enum(PG_SSLMODES, { error: `expected one of: ${PG_SSLMODES.join(", ")}` }).optional(),
  tags: tagList.optional(),
});

/** Every kind of source, for the JSON Schema; the loader picks the schema by `type` itself (parseSource). */
export const SourceSchema = z.union([FilesSourceSchema, PostgresSourceSchema]);

export const DEFAULT_PG_PORT = 5432;

/**
 * Validates a source by its `type`: the schema of that type only, so a mistake is reported against it
 * (and keys of another type are named as such) rather than as a mismatch with every alternative.
 */
export function parseSource(raw: unknown): { source?: BackupSource; issues: Issue[] } {
  if (!isPlainObject(raw)) return { issues: [{ path: [], message: "a source must be a mapping" }] };
  const type = raw.type ?? "files";
  if (typeof type !== "string" || !(SOURCE_TYPES as readonly string[]).includes(type)) {
    return { issues: [{ path: ["type"], message: `expected one of: ${SOURCE_TYPES.join(", ")}` }] };
  }
  const schema = type === "postgres" ? PostgresSourceSchema : FilesSourceSchema;
  const r = schema.safeParse(raw);
  if (r.success) return { source: type === "postgres" ? normalizePostgres(r.data as PgOut) : normalizeFiles(r.data as FilesOut), issues: [] };

  const own = new Set(Object.keys(schema.shape));
  const issues = fromZod(r.error, [], raw).map((i): Issue => {
    const key = i.at === "key" ? i.path[0] : undefined;
    if (typeof key !== "string" || i.path.length !== 1 || own.has(key)) return i;
    const other = SOURCE_TYPES.find((t) => t !== type && key in (t === "postgres" ? PostgresSourceSchema : FilesSourceSchema).shape);
    return other === undefined ? i : { ...i, message: `"${key}" is only for ${other} sources (this one is ${type})` };
  });
  return { issues };
}

type FilesOut = z.output<typeof FilesSourceSchema>;
type PgOut = z.output<typeof PostgresSourceSchema>;

function normalizeFiles(v: FilesOut): FilesSource {
  return {
    type: "files",
    include: v.include,
    exclude: v.exclude ?? [],
    tags: v.tags ?? [],
    oneFileSystem: v["one-file-system"] ?? false,
    excludeCaches: v["exclude-caches"] ?? false,
  };
}

function normalizePostgres(v: PgOut): PostgresSource {
  return {
    type: "postgres",
    host: v.host,
    port: v.port ?? DEFAULT_PG_PORT,
    user: v.user,
    ...(v.password === undefined ? {} : { password: v.password }),
    databases: v.databases,
    ...(v.sslmode === undefined ? {} : { sslmode: v.sslmode }),
    tags: v.tags ?? [],
  };
}

/* ---------- cascades (steps are validated separately, see steps.ts) ---------- */

export const CascadeSchema = z.strictObject({
  group,
  description: z.string().optional(),
  schedule: z
    .union([z.string().min(1), stringList.min(1)], {
      error: "schedule must be a cron expression or a list of cron expressions",
    })
    .optional(),
  timezone: z.string().min(1).optional(),
  "on-busy": z.enum(["wait", "skip"]).optional(),
  "wait-timeout": duration.optional(),
  steps: z.array(z.unknown()).min(1, "a cascade needs at least one step"),
});

export type CascadeHeader = Omit<Cascade, "steps">;

export function normalizeCascadeHeader(v: z.output<typeof CascadeSchema>): CascadeHeader {
  const schedule = v.schedule === undefined ? [] : Array.isArray(v.schedule) ? v.schedule : [v.schedule];
  return {
    group: v.group,
    description: v.description,
    schedule,
    timezone: v.timezone,
    onBusy: v["on-busy"] ?? "skip",
    waitTimeoutMs: v["wait-timeout"] === undefined ? undefined : parseDuration(v["wait-timeout"]),
  };
}

/* ---------- notifications ---------- */

/** A placeholder `--allow-missing-env` puts in place of an unset variable. */
const UNSET_RE = /^<\w+ is unset>$/;

/** "telegram://...", "discord://...", "generic+https://...": a scheme and something after it. */
const SHOUTRRR_URL_RE = /^[a-z][a-z0-9+.-]*:\/\/\S/i;

export const NotificationSchema = z.strictObject({
  url: z
    .string()
    .refine(
      (v) => SHOUTRRR_URL_RE.test(v) || UNSET_RE.test(v),
      'expected a shoutrrr URL such as "telegram://TOKEN@telegram?chats=CHAT" (see https://shoutrrr.nickfedor.com)',
    ),
  events: z
    .array(z.enum(NOTIFY_EVENTS, { error: `expected one of: ${NOTIFY_EVENTS.join(", ")}` }))
    .min(1, "list at least one event or leave events out for the default ones")
    .optional(),
  cascades: z.array(ref).min(1, "list at least one cascade or leave cascades out for all of them").optional(),
});

/** Keys of the telegram notifications before shoutrrr: told how to rewrite them instead of "unknown key". */
export const TELEGRAM_KEYS = ["type", "token", "chat", "thread"] as const;

export function normalizeNotification(v: z.output<typeof NotificationSchema>): Notification {
  return {
    url: v.url,
    events: v.events === undefined ? [...DEFAULT_NOTIFY_EVENTS] : [...new Set(v.events)],
    ...(v.cascades === undefined ? {} : { cascades: v.cascades }),
  };
}
