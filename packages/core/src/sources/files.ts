import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import type { FilesSource } from "../config/types.js";
import { backupArgs, execRestic, EXIT, snapshotTags } from "../restic/restic.js";
import { backupSummary, fromProcess, jsonOutput, readableJsonLine } from "../run/output.js";
import { resticRestore } from "../run/restore.js";
import type { SourceType } from "./types.js";

/** Whether `p` is `dir` or below it. */
const within = (p: string, dir: string): boolean => dir === "/" || p === dir || p.startsWith(`${dir}/`);

/**
 * Paths both lists cover: of each pair, the deeper one when one is within the other. Paths within others of the
 * result are dropped (restic restores a directory with everything below).
 */
export function overlap(a: readonly string[], b: readonly string[]): string[] {
  const norm = (p: string) => path.posix.normalize(p).replace(/(.)\/$/, "$1");
  const out = new Set<string>();
  for (const x of a.map(norm)) {
    for (const y of b.map(norm)) {
      if (within(x, y)) out.add(x);
      else if (within(y, x)) out.add(y);
    }
  }
  const all = [...out].sort();
  return all.filter((p) => !all.some((q) => q !== p && within(p, q)));
}

/** Whether something is at `p` on disk: a file, or a directory with anything in it. */
async function occupied(p: string): Promise<boolean> {
  try {
    const info = await lstat(p);
    return !info.isDirectory() || (await readdir(p)).length > 0;
  } catch {
    return false;
  }
}

/** Files and directories on disk: one `restic backup` of the include paths. */
export const filesSource: SourceType<FilesSource> = {
  type: "files",
  async backup({ name, source, step, restic, log }) {
    const output = jsonOutput(log, backupSummary);
    const r = await execRestic(restic, step.repo, backupArgs(source, snapshotTags(name, source, step)), { onLine: output.onLine });
    const summary = output.summary();
    if (r.code === EXIT.partial && !r.cancelled) {
      return {
        status: "warning",
        exitCode: r.code,
        reason: "some source files could not be read (restic exit code 3)",
        summary,
      };
    }
    // with --json, errors on stderr are JSON too (the last one is an exit_error)
    return { ...fromProcess({ ...r, stderrTail: r.stderrTail.map((l) => readableJsonLine(l)) }, "restic backup"), summary };
  },

  /**
   * Back to where the files were: `restic restore --target /`, only what is both in the snapshot and in the
   * source's include paths (and in the paths asked for).
   */
  async restore({ name, source, repo, snapshot, paths, allowNonEmpty, restic, log }) {
    let targets = overlap(snapshot.paths, source.include);
    if (paths.length > 0) targets = overlap(targets, paths);
    if (targets.length === 0) {
      const what = paths.length > 0 ? "the given paths" : "snapshot " + snapshot.shortId;
      return { status: "failed", reason: `nothing of ${what} is within the include paths of source "${name}"` };
    }
    const full: string[] = [];
    for (const t of targets) if (await occupied(t)) full.push(t);
    if (full.length > 0) {
      log("info", `not empty: ${full.join(", ")}`);
      if (!allowNonEmpty) {
        return {
          status: "failed",
          reason: `${full[0]}${full.length > 1 ? ` and ${full.length - 1} more` : ""} not empty: restoring overwrites what is there (allow it with --allow-non-empty)`,
        };
      }
    }
    log("info", `restoring ${targets.join(", ")} of snapshot ${snapshot.shortId} into place`);
    return resticRestore(restic, repo, snapshot.id, "/", targets, log);
  },
};
