/** Normalized, validated configuration that the rest of rescade works with. */

export interface Retention {
  last?: number;
  hourly?: number;
  daily?: number;
  weekly?: number;
  monthly?: number;
  yearly?: number;
  /** restic duration such as "2y6m" */
  within?: string;
}

export interface Repo {
  /** Display group in the web interface. */
  group?: string;
  path: string;
  password: string;
  /** Repo whose chunker parameters this one is created from (`restic init --from-repo`). */
  from?: string;
  retention?: Retention;
  env: Record<string, string>;
  options: Record<string, string>;
}

/** What a backup step reads: files and directories on disk. */
export interface FilesSource {
  type: "files";
  include: string[];
  exclude: string[];
  tags: string[];
  oneFileSystem: boolean;
  excludeCaches: boolean;
}

/** A PostgreSQL server reached over the network: logical dumps (pg_dump, pg_dumpall) in plain SQL. */
export interface PostgresSource {
  type: "postgres";
  host: string;
  port: number;
  user: string;
  /** Passed to the client programs as PGPASSWORD; absent for trust or certificate logins. */
  password?: string;
  /** Databases to dump, each with pg_dump; "all" dumps the whole cluster with pg_dumpall. */
  databases: string[] | "all";
  /** PGSSLMODE. */
  sslmode?: string;
  tags: string[];
}

export type BackupSource = FilesSource | PostgresSource;

export type SourceKind = BackupSource["type"];

interface StepBase {
  /** Optional label shown in status and logs. */
  name?: string;
}

export interface BackupStep extends StepBase {
  type: "backup";
  source: string;
  repo: string;
  tags: string[];
}

export interface RetainStep extends StepBase {
  type: "retain";
  repo: string;
}

export interface PruneStep extends StepBase {
  type: "prune";
  repo: string;
  maxUnused?: string;
}

export interface CheckStep extends StepBase {
  type: "check";
  repo: string;
  readDataSubset?: string;
}

export interface CopyStep extends StepBase {
  type: "copy";
  from: string;
  to: string;
}

interface RunStepBase extends StepBase {
  type: "run";
  env: Record<string, string>;
  cwd?: string;
  timeoutMs: number;
  /** Repos whose mutex the step holds while it runs. */
  lock: string[];
}

export interface RunArgvStep extends RunStepBase {
  shell: false;
  command: string[];
}

export interface RunShellStep extends RunStepBase {
  shell: true;
  command: string;
}

export type RunStep = RunArgvStep | RunShellStep;

export type Step = BackupStep | RetainStep | PruneStep | CheckStep | CopyStep | RunStep;

export type OnBusy = "wait" | "skip";

export interface Cascade {
  /** Display group in the web interface. */
  group?: string;
  description?: string;
  /** Cron expressions; empty means the cascade only runs on demand. */
  schedule: string[];
  timezone?: string;
  onBusy: OnBusy;
  waitTimeoutMs?: number;
  steps: Step[];
}

/** What a notification can be sent about. */
export const NOTIFY_EVENTS = [
  "failed",
  "interrupted",
  "warning",
  "recovered",
  "reload-failed",
  "repo-problem",
  "skipped",
  "cancelled",
  "success",
] as const;

export type NotifyEvent = (typeof NOTIFY_EVENTS)[number];

/** Sent when a notification does not list its events. */
export const DEFAULT_NOTIFY_EVENTS: readonly NotifyEvent[] = [
  "failed",
  "interrupted",
  "warning",
  "recovered",
  "reload-failed",
  "repo-problem",
];

export interface Notification {
  /** Where to send, as a shoutrrr URL ("telegram://...", "discord://..."); holds secrets. */
  url: string;
  events: NotifyEvent[];
  /** Only about these cascades (and their repos); absent = all. */
  cascades?: string[];
}

export interface Config {
  repos: Record<string, Repo>;
  sources: Record<string, BackupSource>;
  cascades: Record<string, Cascade>;
  notifications: Record<string, Notification>;
}

/** Applied to `run` steps that do not set their own timeout. */
export const DEFAULT_RUN_TIMEOUT_MS = 60 * 60 * 1000;
