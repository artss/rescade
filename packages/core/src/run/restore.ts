import { execRestic, restoreArgs, type ResticContext } from "../restic/restic.js";
import { fromProcess, jsonOutput, readableJsonLine, restoreSummary, type Outcome, type StepLog } from "./output.js";

/** `restic restore` of a snapshot (or some of its paths) into `target`, with the summary in the outcome. */
export async function resticRestore(
  ctx: ResticContext,
  repo: string,
  snapshot: string,
  target: string,
  paths: string[],
  log: StepLog,
): Promise<Outcome> {
  const output = jsonOutput(log, restoreSummary);
  const r = await execRestic(ctx, repo, restoreArgs(snapshot, target, paths), { onLine: output.onLine });
  const summary = output.summary();
  const outcome = {
    ...fromProcess({ ...r, stderrTail: r.stderrTail.map((l) => readableJsonLine(l)) }, "restic restore"),
    ...(summary === undefined ? {} : { summary }),
  };
  // restic restores nothing, without an error, when the snapshot has none of the paths
  const touched = Number(summary?.files_restored ?? 0) + Number(summary?.files_skipped ?? 0);
  if (outcome.status === "success" && paths.length > 0 && touched === 0) {
    return { ...outcome, status: "failed", reason: `snapshot ${snapshot.slice(0, 8)} has none of the given paths` };
  }
  return outcome;
}
