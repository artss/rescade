import path from "node:path";
import type { BackupSource, Config, RunStep, Step } from "../config/types.js";
import { ensureRepo, type EnsureMemo } from "../restic/ensure.js";
import { runProcess } from "../restic/process.js";
import { checkArgs, copyArgs, execRestic, pruneArgs, restoreArgs, type ResticContext } from "../restic/restic.js";
import { resolveSnapshot, snapshotKind, snapshotSource } from "../restic/snapshots.js";
import { retain } from "./retain.js";
import { resticRestore } from "./restore.js";
import { sourceType, type SourceTools } from "../sources/index.js";
import {
  fromProcess,
  jsonOutput,
  notReady,
  readableJsonLine,
  restoreSummary,
  type LogStream,
  type Outcome,
  type StepLog,
  type StepStatus,
} from "./output.js";
import type { LockResult } from "./locks.js";

export type { LogStream, StepStatus } from "./output.js";
/** `skipped`: a step found its repos busy (`on-busy: skip`, or `wait` ran out of time). */
export type RunStatus = "success" | "warning" | "failed" | "cancelled" | "skipped";

/** A restore is run like a cascade of this one step; it is not written in the config. */
export interface RestoreStep {
  type: "restore";
  repo: string;
  /** The snapshot id as given: hex, at least 8 characters. */
  snapshot: string;
  /** Absolute paths to restore; empty = the whole snapshot. */
  paths: string[];
  /** The directory restic restores into; for a restore into a source, where that source is (see sourceTarget). */
  target: string;
  /** Restores into this source instead of a directory: its files back in place, its databases on its server. */
  toSource?: string;
  /** Lets a restore into a source overwrite files or databases that hold something. */
  allowNonEmpty?: boolean;
}

export type StepType = Step["type"] | "restore";

/** What to restore; the target directory comes from the daemon's settings. */
export interface RestoreRequest {
  repo: string;
  snapshot: string;
  /** Absolute paths; empty or absent = the whole snapshot. */
  paths?: string[];
  /** Into this source (its type must be the snapshot's), not the restore directory. */
  toSource?: string;
  allowNonEmpty?: boolean;
}

export interface StepResult {
  index: number;
  type: StepType;
  label: string;
  status: StepStatus;
  /** Exit code of the step's main process, when it ran to the end. */
  exitCode?: number;
  /** Epoch milliseconds; absent for skipped steps. */
  startedAt?: number;
  durationMs?: number;
  reason?: string;
  /** Last stderr lines of the failed process. */
  stderrTail?: string[];
  /** backup: restic's JSON summary. */
  summary?: Record<string, unknown>;
}

export interface RunResult {
  /** Absent for a restore. */
  cascade?: string;
  status: RunStatus;
  startedAt: number;
  finishedAt: number;
  steps: StepResult[];
  /** Why the run did not succeed: the reason of the step that stopped it. */
  reason?: string;
}

export type RunEvent =
  | { kind: "step-wait"; index: number; label: string; reason: string }
  | { kind: "step-start"; index: number; label: string }
  | { kind: "log"; index: number; stream: LogStream; line: string }
  | { kind: "step-end"; result: StepResult };

export interface RunOptions {
  /** Path to the restic binary. */
  restic: string;
  /** Environment restic starts from. `run` steps do not get it, only their own `env`. */
  env: Record<string, string | undefined>;
  signal?: AbortSignal;
  /** Time between SIGTERM and SIGKILL when a step is cancelled or times out. */
  killGraceMs?: number;
  /** Limit for checking that a repo exists and is reachable (`restic cat config`). */
  repoCheckTimeoutMs?: number;
  onEvent?: (event: RunEvent) => void;
  /** Client programs and the staging directory of source types other than files. */
  tools?: SourceTools;
  /** Called with the outcome of every repo check made before a step. */
  onRepoChecked?: ResticContext["onRepoChecked"];
  /**
   * Takes the mutexes of the repos a step touches and applies `on-busy`.
   * Without it steps run unguarded (`run --local`).
   */
  lock?: (repos: string[], wait: { signal?: AbortSignal; onWait: (reason: string) => void }) => Promise<LockResult>;
}

/** Repos whose mutex a step holds while it runs. */
export function stepRepos(step: Step | RestoreStep): string[] {
  switch (step.type) {
    case "copy":
      return [step.from, step.to];
    case "run":
      return step.lock;
    default:
      return [step.repo];
  }
}

/** A short human description of a step, e.g. "copy system-local -> system-i1". */
export function describeStep(step: Step | RestoreStep): string {
  if (step.type === "restore") {
    const what = step.paths.length === 0 ? "" : ` (${step.paths.length === 1 ? step.paths[0] : `${step.paths.length} paths`})`;
    const into = step.toSource === undefined ? step.target : `source ${step.toSource}`;
    return `restore ${step.snapshot.slice(0, 8)}${what} from ${step.repo} -> ${into}`;
  }
  if (step.name !== undefined) return step.name;
  switch (step.type) {
    case "backup":
      return `backup ${step.source} -> ${step.repo}`;
    case "retain":
    case "prune":
    case "check":
      return `${step.type} ${step.repo}`;
    case "copy":
      return `copy ${step.from} -> ${step.to}`;
    case "run":
      return `run ${step.shell ? step.command : step.command.join(" ")}`;
  }
}

/**
 * Runs the steps of one cascade in order. Stops at the first failed step; the rest are skipped.
 * With `fromStep` (a rerun) the steps before it are left out: no events and no results for them.
 */
export async function runCascade(config: Config, cascadeName: string, options: RunOptions, fromStep = 0): Promise<RunResult> {
  const cascade = config.cascades[cascadeName];
  if (!cascade) throw new Error(`unknown cascade "${cascadeName}"`);
  return { cascade: cascadeName, ...(await runSteps(config, cascade.steps, options, fromStep)) };
}

/** Paths one restore may name; each becomes an argument of restic. */
export const MAX_RESTORE_PATHS = 1000;

/** Where a snapshot is restored: `<restoreDir>/<short id>`, with the snapshot's full paths below it. */
export const restoreTarget = (restoreDir: string, snapshot: string): string => path.join(restoreDir, snapshot.slice(0, 8));

/** Where a restore into a source goes: `/` for files (their own paths), `user@host:port` for a database server. */
export function sourceTarget(source: BackupSource): string {
  return source.type === "files" ? "/" : `${source.user}@${source.host}:${source.port}`;
}

/**
 * The step a restore request becomes. Paths are normalized; "/" among them means the whole snapshot. A restore
 * into a source needs the config (to say where it goes), one into a directory the restore directory.
 */
export function restoreStep(request: RestoreRequest, where: { restoreDir?: string; config?: Config }): RestoreStep {
  const paths = [...new Set((request.paths ?? []).map((p) => path.posix.normalize(p).replace(/(.)\/$/, "$1")))];
  let target: string;
  if (request.toSource !== undefined) {
    const source = where.config?.sources[request.toSource];
    if (!source) throw new Error(`unknown source "${request.toSource}"`);
    target = sourceTarget(source);
  } else {
    if (where.restoreDir === undefined) throw new Error("restore is not enabled: no restore directory is set");
    target = restoreTarget(where.restoreDir, request.snapshot);
  }
  return {
    type: "restore",
    repo: request.repo,
    snapshot: request.snapshot,
    paths: paths.includes("/") ? [] : paths,
    target,
    ...(request.toSource === undefined ? {} : { toSource: request.toSource, allowNonEmpty: request.allowNonEmpty ?? false }),
  };
}

/** Restores a snapshot (or some of its paths): a run of one step that takes the repo's mutex. */
export function runRestore(config: Config, step: RestoreStep, options: RunOptions): Promise<RunResult> {
  if (!config.repos[step.repo]) throw new Error(`unknown repo "${step.repo}"`);
  return runSteps(config, [step], options);
}

async function runSteps(
  config: Config,
  steps: Array<Step | RestoreStep>,
  options: RunOptions,
  fromStep = 0,
): Promise<RunResult> {
  const emit = options.onEvent ?? (() => {});
  const ctx: ResticContext = {
    binary: options.restic,
    env: options.env,
    repos: config.repos,
    signal: options.signal,
    killGraceMs: options.killGraceMs,
    repoCheckTimeoutMs: options.repoCheckTimeoutMs,
    onRepoChecked: options.onRepoChecked,
  };
  const startedAt = Date.now();
  const results: StepResult[] = [];
  let stopped = false;
  let reason: string | undefined;

  for (const [index, step] of steps.entries()) {
    if (index < fromStep) continue;
    const label = describeStep(step);
    if (stopped || options.signal?.aborted) {
      const result: StepResult = { index, type: step.type, label, status: "skipped" };
      results.push(result);
      emit({ kind: "step-end", result });
      continue;
    }

    let release = () => {};
    const repos = stepRepos(step);
    if (options.lock && repos.length > 0) {
      const lock = await options.lock(repos, {
        signal: options.signal,
        onWait: (why) => emit({ kind: "step-wait", index, label, reason: why }),
      });
      if (!lock.ok) {
        const result: StepResult = { index, type: step.type, label, status: lock.status, reason: lock.reason };
        results.push(result);
        emit({ kind: "step-end", result });
        stopped = true;
        reason = `${label}: ${lock.reason}`;
        continue;
      }
      release = lock.release;
    }

    emit({ kind: "step-start", index, label });
    const log = (stream: LogStream, line: string) => emit({ kind: "log", index, stream, line });
    const stepStart = Date.now();
    let outcome: Outcome;
    try {
      outcome = await runStep(step, config, ctx, options, log);
    } catch (e) {
      outcome = { status: "failed", reason: e instanceof Error ? e.message : String(e) };
    } finally {
      release();
    }
    const result: StepResult = {
      index,
      type: step.type,
      label,
      ...outcome,
      startedAt: stepStart,
      durationMs: Date.now() - stepStart,
    };
    results.push(result);
    emit({ kind: "step-end", result });
    if (outcome.status === "failed" || outcome.status === "cancelled") {
      stopped = true;
      reason = `${label}: ${outcome.reason ?? outcome.status}`;
    }
  }

  return {
    status: overall(results),
    startedAt,
    finishedAt: Date.now(),
    steps: results,
    ...(reason === undefined ? {} : { reason }),
  };
}

function overall(steps: StepResult[]): RunStatus {
  const has = (s: StepStatus) => steps.some((r) => r.status === s);
  if (has("cancelled")) return "cancelled";
  if (has("failed")) return "failed";
  // steps skipped after a failure have no reason; one with a reason found its repos busy
  if (steps.some((r) => r.status === "skipped" && r.reason !== undefined)) return "skipped";
  if (has("warning")) return "warning";
  return "success";
}

async function runStep(
  step: Step | RestoreStep,
  config: Config,
  ctx: ResticContext,
  options: RunOptions,
  log: (stream: LogStream, line: string) => void,
): Promise<Outcome> {
  const memo: EnsureMemo = new Map();
  const info = (line: string) => log("info", line);
  const ensure = (repo: string, init = true) => ensureRepo(ctx, repo, info, memo, { init });
  const passLines = { onLine: log };

  switch (step.type) {
    case "backup": {
      const ready = await ensure(step.repo);
      if (!ready.ok) return notReady(ready);
      const source = config.sources[step.source];
      if (!source) return { status: "failed", reason: `unknown source "${step.source}"` };
      return sourceType(source).backup({ name: step.source, source, step, restic: ctx, tools: options.tools ?? {}, log });
    }
    case "restore": {
      // restoring from a repo that is not there must not create it
      const ready = await ensure(step.repo, false);
      if (!ready.ok) return notReady(ready);
      if (step.toSource === undefined) return resticRestore(ctx, step.repo, step.snapshot, step.target, step.paths, log);
      return restoreToSource(step, step.toSource, config, ctx, options, log);
    }
    case "retain": {
      const retention = config.repos[step.repo]?.retention;
      if (!retention) return { status: "failed", reason: `repo "${step.repo}" has no retention policy` };
      const ready = await ensure(step.repo);
      if (!ready.ok) return notReady(ready);
      return retain(ctx, step.repo, retention, log);
    }
    case "prune": {
      const ready = await ensure(step.repo);
      if (!ready.ok) return notReady(ready);
      return fromProcess(await execRestic(ctx, step.repo, pruneArgs(step), passLines), "restic prune");
    }
    case "check": {
      const ready = await ensure(step.repo);
      if (!ready.ok) return notReady(ready);
      return fromProcess(await execRestic(ctx, step.repo, checkArgs(step), passLines), "restic check");
    }
    case "copy": {
      // the source first: it may be what the target gets initialized from
      const source = await ensure(step.from);
      if (!source.ok) return notReady(source);
      const target = await ensure(step.to);
      if (!target.ok) return notReady(target);

      let mismatch: string | undefined;
      if (source.config.chunkerPolynomial !== target.config.chunkerPolynomial) {
        mismatch =
          `chunker parameters differ: "${step.from}" has ${source.config.chunkerPolynomial}, ` +
          `"${step.to}" has ${target.config.chunkerPolynomial}; copied data will not deduplicate`;
        info(`warning: ${mismatch}`);
      }
      const outcome = fromProcess(
        await execRestic(ctx, step.to, copyArgs(), { from: step.from, onLine: log }),
        "restic copy",
      );
      return outcome.status === "success" && mismatch !== undefined
        ? { ...outcome, status: "warning", reason: mismatch }
        : outcome;
    }
    case "run":
      return fromProcess(await runCommand(step, options, log), "command", step.timeoutMs);
  }
}

/**
 * A `run` step gets only the environment written in the step, not the daemon's.
 * Without PATH the program is looked up in the system default path.
 */
function runCommand(step: RunStep, options: RunOptions, log: (stream: LogStream, line: string) => void) {
  const [command, args] = step.shell ? ["/bin/sh", ["-c", step.command]] : [step.command[0]!, step.command.slice(1)];
  return runProcess({
    command,
    args,
    env: step.env,
    cwd: step.cwd,
    timeoutMs: step.timeoutMs,
    signal: options.signal,
    killGraceMs: options.killGraceMs,
    onLine: log,
  });
}

/** A snapshot back into a source of its type, by the type's own restore. */
async function restoreToSource(
  step: RestoreStep,
  name: string,
  config: Config,
  ctx: ResticContext,
  options: RunOptions,
  log: StepLog,
): Promise<Outcome> {
  const source = config.sources[name];
  if (!source) return { status: "failed", reason: `unknown source "${name}"` };
  const type = sourceType(source);
  if (type.restore === undefined) return { status: "failed", reason: `sources of type ${source.type} cannot be restored into` };
  const found = await resolveSnapshot(ctx, step.repo, step.snapshot);
  if (!found.ok) return found.problem === "cancelled" ? { status: "cancelled", reason: "cancelled" } : { status: "failed", reason: found.reason };
  const snapshot = found.value;
  const kind = snapshotKind(snapshot.tags);
  if (kind !== source.type) {
    return { status: "failed", reason: `snapshot ${snapshot.shortId} is of type ${kind}, source "${name}" is ${source.type}` };
  }
  const of = snapshotSource(snapshot.tags);
  if (of !== undefined && of !== name) log("info", `snapshot ${snapshot.shortId} is of source "${of}", restoring it into source "${name}"`);
  return type.restore({
    name,
    source,
    repo: step.repo,
    snapshot,
    paths: step.paths,
    allowNonEmpty: step.allowNonEmpty ?? false,
    restic: ctx,
    tools: options.tools ?? {},
    log,
  });
}
