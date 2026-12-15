import type { BackupSource, Config, SourceKind } from "../config/types.js";
import { filesSource } from "./files.js";
import { postgresSource } from "./postgres.js";
import { restorePostgres } from "./postgres-restore.js";
import type { SourceCheck, SourceCheckContext, SourceType } from "./types.js";

type Registry = { [K in SourceKind]: SourceType<Extract<BackupSource, { type: K }>> };

// restore lives in a module of its own (it uses the check of postgres.ts)
const TYPES: Registry = { files: filesSource, postgres: { ...postgresSource, restore: restorePostgres } };

/** The implementation of a source's type. */
export function sourceType<S extends BackupSource>(source: S): SourceType<S> {
  return TYPES[source.type] as unknown as SourceType<S>;
}

export interface SourcesCheckResult {
  /** By source name; sources whose type has nothing to check are left out. */
  results: Map<string, SourceCheck>;
  /** Sources that answered but cannot be backed up: wrong login, missing database, server newer than the client. */
  fatal: string[];
  /** Sources that did not answer; they may come back later. */
  unreachable: string[];
  warnings: string[];
}

/** Checks every source that can be checked, in parallel: at startup and for `validate --online`. */
export async function checkSources(
  config: Config,
  ctx: Omit<SourceCheckContext<BackupSource>, "name" | "source">,
): Promise<SourcesCheckResult> {
  const names = Object.keys(config.sources).filter((n) => sourceType(config.sources[n]!).check !== undefined);
  const settled = await Promise.all(
    names.map((name) => {
      const source = config.sources[name]!;
      return sourceType(source).check!({ ...ctx, name, source });
    }),
  );
  const out: SourcesCheckResult = { results: new Map(), fatal: [], unreachable: [], warnings: [] };
  names.forEach((name, i) => {
    const r = settled[i]!;
    out.results.set(name, r);
    if (r.ok) out.warnings.push(...r.warnings.map((w) => `source "${name}": ${w}`));
    else if (r.problem === "error") out.fatal.push(`source "${name}": ${r.reason}`);
    else if (r.problem === "unreachable") out.unreachable.push(`source "${name}": ${r.reason}`);
  });
  return out;
}

export type { SourceBackupContext, SourceCheck, SourceCheckContext, SourceTools, SourceType } from "./types.js";
