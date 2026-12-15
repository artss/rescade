import type { BackupSource, BackupStep } from "../config/types.js";
import type { ResticContext } from "../restic/restic.js";
import type { Outcome, StepLog } from "../run/output.js";

/** Programs and places the source types need besides restic; set by the daemon or the CLI. */
export interface SourceTools {
  /** Directory with psql, pg_dump and pg_dumpall; absent = looked up in PATH. */
  pgBinDir?: string;
  /** Where dumps are put together before one restic backup of them; stable, so restic finds the parent snapshot. */
  stagingDir?: string;
}

/** What an online check of a source found. */
export type SourceCheck =
  | { ok: true; /** e.g. "PostgreSQL 18.1, pg_dump 19.0" */ info?: string; warnings: string[] }
  | { ok: false; problem: "unreachable" | "error" | "cancelled"; reason: string };

export interface SourceCheckContext<S extends BackupSource> {
  name: string;
  source: S;
  tools: SourceTools;
  /** Environment the source's programs start from (the daemon's or the CLI's own). */
  env: Record<string, string | undefined>;
  signal?: AbortSignal;
  killGraceMs?: number;
  /** Limit for one check, as for a repo (`restic cat config`). */
  timeoutMs?: number;
}

export interface SourceBackupContext<S extends BackupSource> {
  name: string;
  source: S;
  step: BackupStep;
  /** The repo is ensured and its mutex held. */
  restic: ResticContext;
  tools: SourceTools;
  log: StepLog;
}

/**
 * A kind of source. The static part (the config schema) lives in config/schema.ts, where the loader reports
 * problems with their file positions; this is what a source does at run time.
 */
export interface SourceType<S extends BackupSource> {
  type: S["type"];
  /** Online check: can the source be backed up now. Without it there is nothing to check (files). */
  check?(ctx: SourceCheckContext<S>): Promise<SourceCheck>;
  /** One backup = one restic snapshot. */
  backup(ctx: SourceBackupContext<S>): Promise<Outcome>;
}
