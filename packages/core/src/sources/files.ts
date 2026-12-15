import type { FilesSource } from "../config/types.js";
import { backupArgs, execRestic, EXIT, snapshotTags } from "../restic/restic.js";
import { backupSummary, fromProcess, jsonOutput, readableJsonLine } from "../run/output.js";
import type { SourceType } from "./types.js";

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
};
