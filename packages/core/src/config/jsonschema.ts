import { z } from "zod";
import { NAME_RE } from "./load.js";
import { CascadeSchema, NotificationSchema, RepoSchema, SourceSchema } from "./schema.js";
import { ACTIONS, BackupBody, CheckBody, CopyBody, PruneBody, RetainBody, RunBody } from "./steps.js";

/** A JSON Schema (draft 2020-12) as a plain object. */
export type JsonSchema = Record<string, unknown>;

const BODIES = { backup: BackupBody, retain: RetainBody, prune: PruneBody, check: CheckBody, copy: CopyBody, run: RunBody };

/**
 * Descriptions for editors, by path: `*` is any name of a mapping, `[]` any item of a list. Alternatives (`anyOf`)
 * are looked into, so a step's action and a schedule's list form get theirs.
 */
const DESCRIPTIONS: Record<string, string> = {
  repos: "restic repositories by name",
  "repos.*": "A restic repository",
  "repos.*.group": "Heading the repo is shown under in the web UI",
  "repos.*.path": 'Where the repository is, as restic takes it: "/mnt/backup", "sftp:host:/dir", "s3:...", "rest:..."',
  "repos.*.password": "The repository password; give it as ${VAR} from the daemon's environment",
  "repos.*.from": "Repo this one is made from: init copies its chunker parameters, so copy between them deduplicates",
  "repos.*.retention": "What retain keeps (restic forget --keep-*); at least one field",
  "repos.*.retention.last": "Keep the last N snapshots",
  "repos.*.retention.hourly": "Keep the last N hourly snapshots",
  "repos.*.retention.daily": "Keep the last N daily snapshots",
  "repos.*.retention.weekly": "Keep the last N weekly snapshots",
  "repos.*.retention.monthly": "Keep the last N monthly snapshots",
  "repos.*.retention.yearly": "Keep the last N yearly snapshots",
  "repos.*.retention.within": 'Keep all snapshots within this time of the latest, e.g. "2y6m", "30d"',
  "repos.*.env": "Environment for restic on this repo: backend keys and tokens, values as ${VAR}",
  "repos.*.options": "Backend options, passed as -o key=value",
  sources: "What to back up, by name",
  "sources.*": "A backup source",
  "sources.*.type": "Kind of source: files (the default) or postgres",
  "sources.*.include": "Paths to back up",
  "sources.*.exclude": "Patterns to leave out (restic --exclude); quote globs such as \"**/.cache\"",
  "sources.*.tags": "Tags of the snapshots",
  "sources.*.one-file-system": "Do not cross file system boundaries",
  "sources.*.exclude-caches": "Leave out directories with a CACHEDIR.TAG",
  "sources.*.host": "PostgreSQL server to connect to over the network",
  "sources.*.port": "Port of the server (default 5432)",
  "sources.*.user": "Login of the dumps",
  "sources.*.password": "Password of the login; give it as ${VAR} from the daemon's environment (passed as PGPASSWORD)",
  "sources.*.databases": 'Databases to dump with pg_dump, or "all" for the whole cluster with pg_dumpall',
  "sources.*.sslmode": "libpq sslmode (PGSSLMODE)",
  cascades: "Steps run in order, on a schedule or by hand",
  "cascades.*": "A cascade",
  "cascades.*.group": "Heading the cascade is shown under in the web UI",
  "cascades.*.description": "Shown on the cascade's card",
  "cascades.*.schedule": 'A cron expression such as "0 3 * * *", or a list of them; none = only by hand',
  "cascades.*.timezone": 'Time zone of the schedule, e.g. "Europe/Berlin"; default: the daemon\'s',
  "cascades.*.on-busy": "When a step's repo is busy: skip the run (default) or wait for the repo",
  "cascades.*.wait-timeout": 'With on-busy: wait, how long each step waits, e.g. "30m"; none = no limit',
  "cascades.*.steps": "The steps; the first that fails stops the cascade",
  "cascades.*.steps.[]": "A step: one action and an optional name",
  "cascades.*.steps.[].name": "Name of the step in runs and logs",
  "cascades.*.steps.[].backup": "restic backup of a source into a repo",
  "cascades.*.steps.[].backup.source": "The source to back up",
  "cascades.*.steps.[].backup.repo": "The repo to back up into",
  "cascades.*.steps.[].backup.tags": "Tags added to the source's own",
  "cascades.*.steps.[].retain": "restic forget by the repo's retention, without pruning",
  "cascades.*.steps.[].retain.repo": "The repo to forget snapshots in",
  "cascades.*.steps.[].prune": "restic prune: remove data no snapshot uses",
  "cascades.*.steps.[].prune.repo": "The repo to prune",
  "cascades.*.steps.[].prune.max-unused": 'restic --max-unused, e.g. "5%"',
  "cascades.*.steps.[].check": "restic check",
  "cascades.*.steps.[].check.repo": "The repo to check",
  "cascades.*.steps.[].check.read-data-subset": 'Also read this part of the data, e.g. "1/10" or "5%"',
  "cascades.*.steps.[].copy": "restic copy of snapshots from one repo to another",
  "cascades.*.steps.[].copy.from": "The repo to copy from",
  "cascades.*.steps.[].copy.to": "The repo to copy to",
  "cascades.*.steps.[].run": "Run a program",
  "cascades.*.steps.[].run.command": "The program and its arguments as a list; a single string with shell: true",
  "cascades.*.steps.[].run.shell": "Run command through /bin/sh -c",
  "cascades.*.steps.[].run.env": "The program's environment; nothing of the daemon's is passed on",
  "cascades.*.steps.[].run.cwd": "Working directory",
  "cascades.*.steps.[].run.timeout": 'Stop the program after this long, e.g. "30m" (default 1h)',
  "cascades.*.steps.[].run.lock": "Repos the step holds while it runs, as restic steps do",
  notifications: "Messages about runs and repos through shoutrrr, by name",
  "notifications.*": "A notification",
  "notifications.*.url": 'shoutrrr URL, e.g. "telegram://TOKEN@telegram?chats=CHAT"; give secrets as ${VAR}',
  "notifications.*.events": "What to tell about; default: failed, interrupted, warning, recovered, reload-failed, repo-problem",
  "notifications.*.cascades": "Only these cascades (and repos they touch); default: all",
};

/**
 * Fields that name another entry, by path as in DESCRIPTIONS, with the section the name is from. They get
 * `"x-ref": <section>`, so editors can offer the names; whether the entry exists is checked only by the loader.
 */
const REFS: Record<string, "repos" | "sources" | "cascades"> = {
  "repos.*.from": "repos",
  "cascades.*.steps.[].backup.source": "sources",
  "cascades.*.steps.[].backup.repo": "repos",
  "cascades.*.steps.[].retain.repo": "repos",
  "cascades.*.steps.[].prune.repo": "repos",
  "cascades.*.steps.[].check.repo": "repos",
  "cascades.*.steps.[].copy.from": "repos",
  "cascades.*.steps.[].copy.to": "repos",
  "cascades.*.steps.[].run.lock.[]": "repos",
  "notifications.*.cascades.[]": "cascades",
};

/** Schemas the path segment leads to; alternatives are looked into. */
function children(schema: JsonSchema, segment: string): JsonSchema[] {
  const alternatives = (schema.anyOf ?? schema.oneOf) as JsonSchema[] | undefined;
  if (alternatives) return alternatives.flatMap((s) => children(s, segment));
  if (segment === "[]") return schema.items ? [schema.items as JsonSchema] : [];
  if (segment === "*") return typeof schema.additionalProperties === "object" ? [schema.additionalProperties as JsonSchema] : [];
  const p = (schema.properties as Record<string, JsonSchema> | undefined)?.[segment];
  return p ? [p] : [];
}

/** Sets `key` to `value` on the schemas at `path`; a path that leads nowhere is a mistake here and throws. */
function annotate(root: JsonSchema, path: string, key: string, value: string): void {
  let nodes = [root];
  for (const segment of path.split(".")) nodes = nodes.flatMap((n) => children(n, segment));
  if (nodes.length === 0) throw new Error(`no schema at ${path}`);
  for (const n of nodes) n[key] = value;
}

let cached: JsonSchema | undefined;

/**
 * The config file format as JSON Schema, for editors: completion, descriptions and checks of a single file's shape.
 * It is not the whole check: references between entries, duplicates across files, ${VAR}, backends and cron
 * expressions are checked only by the loader.
 */
export function configJsonSchema(): JsonSchema {
  if (cached) return cached;
  const step = z.union(
    ACTIONS.map((action) => {
      const body = action === "run" ? RunBody.extend({ command: z.union([z.array(z.string()).min(1), z.string().min(1)]) }) : BODIES[action];
      return z.strictObject({ name: z.string().optional(), [action]: body });
    }),
  );
  const section = <T extends z.ZodType>(entry: T) => z.record(z.string().regex(NAME_RE), entry).nullable().optional();
  const file = z.strictObject({
    repos: section(RepoSchema),
    sources: section(SourceSchema),
    cascades: section(CascadeSchema.extend({ steps: z.array(step).min(1) })),
    notifications: section(NotificationSchema),
  });
  const schema = z.toJSONSchema(file, { io: "input", unrepresentable: "any" }) as JsonSchema;
  for (const [path, text] of Object.entries(DESCRIPTIONS)) annotate(schema, path, "description", text);
  for (const [path, section] of Object.entries(REFS)) annotate(schema, path, "x-ref", section);
  cached = schema;
  return schema;
}
