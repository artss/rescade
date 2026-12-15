import { formatDuration } from "../config/schema.js";
import { describeExit, type EnsureResult } from "../restic/ensure.js";
import type { ProcessResult } from "../restic/process.js";
import { EXIT, failureReason } from "../restic/restic.js";

/** "info" lines come from rescade itself, the others from the step's process. */
export type LogStream = "stdout" | "stderr" | "info";

export type StepStatus = "success" | "warning" | "failed" | "cancelled" | "skipped";

/** How a step ended, before the runner adds its index, label and times. */
export interface Outcome {
  status: StepStatus;
  /** Exit code of the step's main process, when it ran to the end. */
  exitCode?: number;
  reason?: string;
  /** Last stderr lines of the failed process. */
  stderrTail?: string[];
  /** backup: restic's JSON summary. */
  summary?: Record<string, unknown>;
}

export type StepLog = (stream: LogStream, line: string) => void;

export function notReady(r: Extract<EnsureResult, { ok: false }>): Outcome {
  return r.problem === "cancelled" ? { status: "cancelled", reason: "cancelled" } : { status: "failed", reason: r.reason };
}

export function fromProcess(r: ProcessResult, what: string, timeoutMs?: number): Outcome {
  if (r.cancelled) return { status: "cancelled", reason: "cancelled" };
  if (r.spawnError !== undefined) return { status: "failed", reason: `${what} could not be started: ${r.spawnError}` };
  if (r.timedOut) {
    const last = r.stderrBeforeStop === undefined ? "" : `: ${r.stderrBeforeStop}`;
    return {
      status: "failed",
      reason: `${what} timed out after ${formatDuration(timeoutMs ?? 0)}${last}`,
      stderrTail: r.stderrTail,
    };
  }
  if (r.code === EXIT.ok) return { status: "success", exitCode: 0 };

  const last = failureReason(r.stderrTail);
  return {
    status: "failed",
    ...(r.code === null ? {} : { exitCode: r.code }),
    reason: `${what} failed (${describeExit(r)})${last === undefined ? "" : `: ${last}`}`,
    stderrTail: r.stderrTail,
  };
}

/**
 * `restic backup --json` and `restic restore --json` print progress, errors and a summary as JSON lines.
 * Progress is dropped, errors and the summary become readable log lines.
 */
export function jsonOutput(log: StepLog, describeSummary: (s: Summary) => string) {
  let summary: Record<string, unknown> | undefined;
  const onLine = (stream: "stdout" | "stderr", line: string) => {
    const msg = parseJsonLine(line);
    switch (msg?.message_type) {
      case "status":
      case "verbose_status":
        return;
      case "summary":
        summary = msg;
        log("stdout", describeSummary(msg as Summary));
        return;
      default:
        log(stream, readableJsonLine(line));
    }
  };
  return { onLine, summary: () => summary };
}

function parseJsonLine(line: string): Record<string, unknown> | undefined {
  if (!line.startsWith("{")) return undefined;
  try {
    return JSON.parse(line) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

type Summary = Record<string, number | string | undefined>;

export function backupSummary(s: Summary): string {
  const id = typeof s.snapshot_id === "string" ? s.snapshot_id.slice(0, 8) : "?";
  return (
    `snapshot ${id} saved: ${s.files_new ?? 0} new, ${s.files_changed ?? 0} changed, ` +
    `${s.files_unmodified ?? 0} unmodified files, ${formatBytes(Number(s.data_added ?? 0))} added`
  );
}

/** `files_restored` counts directories too; files already in place are `files_skipped`. */
export function restoreSummary(s: Summary): string {
  const skipped = Number(s.files_skipped ?? 0);
  return (
    `restored ${s.files_restored ?? 0} files and directories (${formatBytes(Number(s.bytes_restored ?? 0))})` +
    (skipped > 0 ? `, ${skipped} already in place (${formatBytes(Number(s.bytes_skipped ?? 0))})` : "")
  );
}

/** One line of restic's `--json` output as text; lines that are not JSON stay as they are. */
export function readableJsonLine(line: string): string {
  const msg = parseJsonLine(line);
  switch (msg?.message_type) {
    case "error": {
      const error = msg.error as { message?: string } | undefined;
      const item = typeof msg.item === "string" ? `${msg.item}: ` : "";
      return `error: ${item}${error?.message ?? JSON.stringify(msg.error)}`;
    }
    case "exit_error":
      return String(msg.message ?? line);
    default:
      return line;
  }
}

export function formatBytes(n: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${i === 0 ? n : n.toFixed(1)} ${units[i]}`;
}
