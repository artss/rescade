import type { Retention } from "../config/types.js";
import { execRestic, forgetDryRunArgs, forgetIdsArgs, forgetSourceArgs, type ResticContext } from "../restic/restic.js";
import { fromProcess, type Outcome, type StepLog } from "./output.js";

interface Listed {
  id: string;
  tags?: string[] | null;
}

const SOURCE_TAG = /^source:(.+)$/;

/** The source of a snapshot by its `source:` tag; undefined for snapshots made before the tags or by hand. */
export const snapshotSource = (tags: readonly string[] | null | undefined): string | undefined =>
  tags?.map((t) => SOURCE_TAG.exec(t)?.[1]).find((s) => s !== undefined);

/** IDs restic would remove, from `forget --dry-run --json` (groups with `remove: null` when none). */
export function removedIds(output: string): string[] {
  const groups = JSON.parse(output) as Array<{ remove?: Listed[] | null }> | null;
  return (groups ?? []).flatMap((g) => (g.remove ?? []).map((s) => s.id));
}

/** restic takes many IDs at once, but not without limit on the command line. */
const IDS_PER_CALL = 100;

/**
 * `restic forget` by the repo's policy. Snapshots tagged `source:<name>` are grouped by source (and host), so a
 * source keeps its history when its paths or other tags change: one forget per source. Snapshots without the tag
 * are treated as before, grouped by host and paths: restic says what it would remove (`--dry-run`), and of that
 * only the untagged snapshots go, the tagged ones being the first pass's.
 */
export async function retain(ctx: ResticContext, repo: string, retention: Retention, log: StepLog): Promise<Outcome> {
  const info = (line: string) => log("info", line);
  const passLines = { onLine: log };

  const listed: string[] = [];
  const list = await execRestic(ctx, repo, ["snapshots", "--json"], {
    onLine: (stream, line) => (stream === "stdout" ? listed.push(line) : log(stream, line)),
  });
  if (list.code !== 0 || list.cancelled) return fromProcess(list, "restic snapshots");
  let snapshots: Listed[];
  try {
    snapshots = (JSON.parse(listed.join("\n")) as Listed[] | null) ?? [];
  } catch {
    return { status: "failed", reason: "unexpected output of restic snapshots --json" };
  }

  if (snapshots.length === 0) {
    info("no snapshots to forget");
    return { status: "success", exitCode: 0 };
  }
  const sources = [...new Set(snapshots.flatMap((s) => snapshotSource(s.tags) ?? []))].sort();
  for (const source of sources) {
    info(`forgetting snapshots of source "${source}" (tag source:${source}, grouped by host)`);
    const r = await execRestic(ctx, repo, forgetSourceArgs(retention, source), passLines);
    if (r.code !== 0 || r.cancelled) return fromProcess(r, "restic forget");
  }

  const untagged = new Set(snapshots.filter((s) => snapshotSource(s.tags) === undefined).map((s) => s.id));
  if (untagged.size === 0) return { status: "success", exitCode: 0 };

  info(`${untagged.size} snapshot${untagged.size === 1 ? "" : "s"} without a source tag: applying the policy grouped by host and paths`);
  const out: string[] = [];
  const dry = await execRestic(ctx, repo, forgetDryRunArgs(retention), {
    onLine: (stream, line) => (stream === "stdout" ? out.push(line) : log(stream, line)),
  });
  if (dry.code !== 0 || dry.cancelled) return fromProcess(dry, "restic forget --dry-run");
  let ids: string[];
  try {
    ids = removedIds(out.join("\n")).filter((id) => untagged.has(id));
  } catch {
    return { status: "failed", reason: "unexpected output of restic forget --dry-run --json" };
  }
  if (ids.length === 0) {
    info("none of them to remove");
    return { status: "success", exitCode: 0 };
  }
  info(`removing ${ids.length} of them`);
  for (let i = 0; i < ids.length; i += IDS_PER_CALL) {
    const r = await execRestic(ctx, repo, forgetIdsArgs(ids.slice(i, i + IDS_PER_CALL)), passLines);
    if (r.code !== 0 || r.cancelled) return fromProcess(r, "restic forget");
  }
  return { status: "success", exitCode: 0 };
}
