import type { LogRecord, RepoLockList, Retention, RunRecord, Snapshot, SnapshotDir, SnapshotEntry, StepRecord } from "@rescade/core";

export type { LogRecord, RepoLockList, Retention, RunRecord, Snapshot, SnapshotDir, SnapshotEntry, StepRecord };

/** `GET /api/runs/:id`. */
export type RunWithSteps = RunRecord & { steps: StepRecord[] };

/** A step of `GET /api/cascades`: its type, label and the settings of that type. */
export type CascadeStep = { label: string; name: string | null } & (
  | {
      type: "backup";
      source: string;
      sourceType: "files" | "postgres";
      repo: string;
      include: string[];
      exclude: string[];
      tags: string[];
      oneFileSystem: boolean;
      excludeCaches: boolean;
      server: string | null;
      databases: string[] | "all" | null;
    }
  | { type: "retain"; repo: string; retention: Retention | null }
  | { type: "prune"; repo: string; maxUnused: string | null }
  | { type: "check"; repo: string; readDataSubset: string | null }
  | { type: "copy"; from: string; to: string }
  | {
      type: "run";
      shell: boolean;
      command?: string;
      argv?: string[];
      cwd: string | null;
      /** Names only, without values. */
      env: string[];
      timeoutMs: number;
      lock: string[];
    }
);

/** `GET /api/cascades`. */
export interface CascadeView {
  name: string;
  group: string | null;
  description: string | null;
  schedule: string[];
  timezone: string | null;
  onBusy: "skip" | "wait";
  waitTimeoutMs: number | null;
  steps: CascadeStep[];
  nextRun: number | null;
  active: RunRecord | null;
  lastRun: RunRecord | null;
}

/** `GET /api/repos`. */
export interface RepoView {
  name: string;
  location: string;
  group?: string;
  from?: string;
  state: "unknown" | "ok" | "unreachable" | "wrong-password" | "init-failed" | "error" | "cancelled";
  reason?: string;
  checkedAt?: number;
  id?: string;
  chunkerPolynomial?: string;
  locks?: RepoLockList;
  lockedBy?: { runId: number; cascade?: string };
}

/** `POST /api/reload`; `ok: false` = the config has errors and the old one stays. */
export interface ReloadResult {
  at: number;
  ok: boolean;
  errors: string[];
}

/** `GET /api/status`. */
export interface DaemonStatus {
  version: string;
  startedAt: number;
  config: {
    path: string;
    loadedAt: number;
    lastReload?: ReloadResult;
    /** Whether the config files can be read and changed over the API (`--config-edit`). */
    editable: boolean;
  };
  /** Where snapshots are restored (`<restoreDir>/<short id>`); absent = restore is off. */
  restoreDir?: string;
  /** Whether a restore may go into a source (`--restore-to-source`); the web UI restores only into the directory. */
  restoreToSource: boolean;
}

/** `GET /api/config/files`; `directory: false` = a single file, which can only be edited. */
export interface ConfigFileList {
  directory: boolean;
  files: Array<{ name: string; size: number; modifiedAt: number }>;
}

/** `GET /api/config/files/:name`; `version` is named when writing it back. */
export interface ConfigFile {
  name: string;
  content: string;
  version: string;
}

export interface ConfigDiagnostic {
  severity: "error" | "warning";
  message: string;
  /** The file's name in the config; absent for a problem of no file. */
  file?: string;
  line?: number;
  col?: number;
}

/** `POST /api/config/check`: the config with unsaved contents, as a reload would find it. */
export interface ConfigCheck {
  ok: boolean;
  diagnostics: ConfigDiagnostic[];
}

/** The answer to a change of the config files: the file as it is now (absent after a delete) and the reload. */
export interface ConfigChange {
  file?: { name: string; version: string };
  reload: ReloadResult & { diagnostics: ConfigDiagnostic[] };
}

/** Data of `GET /api/events`. */
export type ServerEvent =
  | { kind: "run"; run: RunRecord }
  | { kind: "step"; step: StepRecord }
  | { kind: "log"; runId: number; log: LogRecord }
  | { kind: "repo"; repo: string; at: number };
