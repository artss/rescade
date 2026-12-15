import { chmodSync, existsSync, readFileSync, symlinkSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const FAKE_PG = path.join(import.meta.dirname, "..", "fake-pg.mjs");
chmodSync(FAKE_PG, 0o755);

export interface PgCall {
  program: string;
  pid: number;
  args: string[];
  password: string | null;
  sslmode: string | null;
  envKeys: string[];
}

/** A directory with psql, pg_dump and pg_dumpall that are the fake, and its state. */
export class FakePg {
  private constructor(readonly dir: string) {}

  /** Give it as `pgBinDir`. */
  get binDir(): string {
    return path.join(this.dir, "bin");
  }

  static async create(): Promise<FakePg> {
    const dir = await mkdtemp(path.join(os.tmpdir(), "rescade-fake-pg-"));
    await mkdir(path.join(dir, "bin"));
    for (const name of ["psql", "pg_dump", "pg_dumpall"]) symlinkSync(FAKE_PG, path.join(dir, "bin", name));
    return new FakePg(dir);
  }

  /** Environment the programs start from: PATH (to find node) plus the fake's switches. */
  env(extra: Record<string, string> = {}): Record<string, string> {
    return { PATH: process.env.PATH ?? "/usr/bin:/bin", FAKE_PG_STATE: this.dir, ...extra };
  }

  calls(): PgCall[] {
    const file = path.join(this.dir, "calls.jsonl");
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as PgCall);
  }

  /** Whether a process of the fake still runs (restic may SIGKILL its dump command before SIGTERM is handled). */
  static alive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  /** What was loaded into `db` with psql; undefined when nothing was. */
  loaded(db: string): string | undefined {
    const file = path.join(this.dir, "loaded", `${db}.sql`);
    return existsSync(file) ? readFileSync(file, "utf8") : undefined;
  }

  sigterm(): boolean {
    return existsSync(path.join(this.dir, "sigterm"));
  }

  async remove(): Promise<void> {
    await rm(this.dir, { recursive: true, force: true });
  }
}
