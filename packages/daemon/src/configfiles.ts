import { createHash, randomBytes } from "node:crypto";
import { chmod, chown, lstat, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadConfig, type Diagnostic } from "@rescade/core";

/** A file of the config as `GET /api/config/files` lists it. */
export interface ConfigFileInfo {
  name: string;
  size: number;
  modifiedAt: number;
}

export interface ConfigFileList {
  /** False when the config is a single file: then it can only be edited, not added to, renamed or deleted. */
  directory: boolean;
  files: ConfigFileInfo[];
}

export interface ConfigFileContent {
  name: string;
  content: string;
  /** Hash of the content; a write names it so that a change made meanwhile by someone else is not overwritten. */
  version: string;
}

/** A request that cannot be done, with the HTTP status that says why. */
export class ConfigFileError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

/** The names the loader reads: `*.yaml` / `*.yml`, not hidden, no backup copies (`~`), no subdirectories. */
const NAME = /^[^/\\\0.][^/\\\0]*\.ya?ml$/i;

export const versionOf = (content: string): string => createHash("sha256").update(content).digest("hex").slice(0, 16);

/**
 * The config files the daemon loads, read and written for the web UI. Writes go to a temporary file next to the
 * target and are renamed over it, so the loader never reads half a file. Changes are made one at a time: the
 * version check and the write must not interleave with another change.
 */
export class ConfigFiles {
  private queue: Promise<unknown> = Promise.resolve();

  /** `target` is the config directory or the single config file. */
  constructor(private readonly target: string) {}

  async list(): Promise<ConfigFileList> {
    const { directory, dir } = await this.where();
    const names = directory ? (await readdir(dir)).filter((n) => NAME.test(n) && !n.endsWith("~")) : [path.basename(this.target)];
    const files: ConfigFileInfo[] = [];
    for (const name of names.sort()) {
      const info = await stat(path.join(dir, name)).catch(() => undefined);
      if (info?.isFile()) files.push({ name, size: info.size, modifiedAt: Math.round(info.mtimeMs) });
    }
    return { directory, files };
  }

  async read(name: string): Promise<ConfigFileContent> {
    const file = await this.existing(name);
    const content = await readFile(file, "utf8");
    return { name, content, version: versionOf(content) };
  }

  /**
   * Writes a file. Without `version` it is created and must not exist yet; with it the file must still have that
   * version, else someone changed it since it was read.
   */
  write(name: string, content: string, version?: string): Promise<ConfigFileContent> {
    return this.serial(async () => {
      if (version === undefined) {
        const file = await this.fresh(name);
        await this.writeAtomic(file, content, 0o600);
      } else {
        const file = await this.existing(name);
        await this.checkVersion(file, name, version);
        const real = await realpath(file);
        const info = await stat(real);
        await this.writeAtomic(real, content, info.mode & 0o7777, info);
      }
      return { name, content, version: versionOf(content) };
    });
  }

  remove(name: string, version?: string): Promise<void> {
    return this.serial(async () => {
      await this.needDirectory("deleted");
      const file = await this.existing(name);
      if (version !== undefined) await this.checkVersion(file, name, version);
      await this.fsCall(name, () => rm(file));
    });
  }

  rename(name: string, to: string): Promise<void> {
    return this.serial(async () => {
      await this.needDirectory("renamed");
      const file = await this.existing(name);
      if (to === name) return;
      const target = await this.fresh(to);
      await this.fsCall(to, () => rename(file, target));
    });
  }

  /**
   * Loads the config with unsaved contents in place of some files, as a reload would, without taking it up.
   * Every name must be a file of the config.
   */
  async check(drafts: Record<string, string>): Promise<{ ok: boolean; diagnostics: ConfigDiagnostic[] }> {
    const overrides: Record<string, string> = {};
    for (const [name, content] of Object.entries(drafts)) overrides[await this.existing(name)] = content;
    const loaded = await loadConfig({ path: this.target, overrides });
    return { ok: loaded.ok, diagnostics: loaded.diagnostics.map((d) => configDiagnostic(this.target, d)) };
  }

  private serial<T>(f: () => Promise<T>): Promise<T> {
    const next = this.queue.then(f);
    this.queue = next.catch(() => {});
    return next;
  }

  private async where(): Promise<{ directory: boolean; dir: string }> {
    const info = await stat(this.target).catch(() => undefined);
    if (!info) throw new ConfigFileError(409, `the config path ${this.target} does not exist`);
    return info.isDirectory()
      ? { directory: true, dir: path.resolve(this.target) }
      : { directory: false, dir: path.dirname(path.resolve(this.target)) };
  }

  private async needDirectory(what: string): Promise<void> {
    if (!(await this.where()).directory) {
      throw new ConfigFileError(409, `the config is a single file (${this.target}); it cannot be ${what}`);
    }
  }

  /** The path of a file of the config that exists. */
  private async existing(name: string): Promise<string> {
    const { directory, dir } = await this.where();
    if (!(directory ? NAME.test(name) && !name.endsWith("~") : name === path.basename(this.target))) {
      throw new ConfigFileError(404, `no config file "${name}"`);
    }
    const file = path.join(dir, name);
    const info = await stat(file).catch(() => undefined);
    if (!info?.isFile()) throw new ConfigFileError(404, `no config file "${name}"`);
    return file;
  }

  /** The path for a new file of the config directory. */
  private async fresh(name: string): Promise<string> {
    const { directory, dir } = await this.where();
    if (!directory) throw new ConfigFileError(409, `the config is a single file (${this.target}); files cannot be added`);
    if (!NAME.test(name) || name.endsWith("~")) {
      throw new ConfigFileError(400, `"${name}" is not a config file name: it must end with .yaml or .yml, not start with a dot and have no "/"`);
    }
    const file = path.join(dir, name);
    if (await lstat(file).catch(() => undefined)) throw new ConfigFileError(409, `"${name}" already exists`);
    return file;
  }

  private async checkVersion(file: string, name: string, version: string): Promise<void> {
    if (versionOf(await readFile(file, "utf8")) !== version) {
      throw new ConfigFileError(409, `"${name}" was changed by someone else since it was opened`);
    }
  }

  /** A temporary file in the same directory (hidden, so the loader skips it), renamed over the target. */
  private async writeAtomic(file: string, content: string, mode: number, owner?: { uid: number; gid: number }): Promise<void> {
    const name = path.basename(file);
    const tmp = path.join(path.dirname(file), `.${name}.${randomBytes(4).toString("hex")}.tmp`);
    await this.fsCall(name, async () => {
      try {
        await writeFile(tmp, content, { mode, flag: "wx" });
        await chmod(tmp, mode);
        // the daemon runs as root in the image; files keep their owner on the host
        if (owner) await chown(tmp, owner.uid, owner.gid).catch(() => {});
        await rename(tmp, file);
      } catch (e) {
        await rm(tmp, { force: true });
        throw e;
      }
    });
  }

  /** A read-only mount or missing permissions is a refusal to tell, not a failure of the daemon. */
  private async fsCall<T>(name: string, f: () => Promise<T>): Promise<T> {
    try {
      return await f();
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "EROFS") throw new ConfigFileError(409, `cannot write "${name}": the config is on a read-only file system`);
      if (code === "EACCES" || code === "EPERM") throw new ConfigFileError(409, `cannot write "${name}": permission denied`);
      throw e;
    }
  }
}

/** A diagnostic of a reload, with the file named as in the config directory. */
export interface ConfigDiagnostic {
  severity: "error" | "warning";
  message: string;
  /** The file's name in the config directory; absent for problems of no file (no config files at all). */
  file?: string;
  line?: number;
  col?: number;
}

/** The name of a loaded file in the config `target` (a directory or the file itself), undefined for any other. */
export function nameInConfig(target: string, file: string): string | undefined {
  const resolved = path.resolve(target);
  return file === resolved || path.dirname(file) === resolved ? path.basename(file) : undefined;
}

/** A diagnostic of the loader with its file named as in the config. */
export function configDiagnostic(target: string, d: Diagnostic): ConfigDiagnostic {
  const file = d.file === undefined ? undefined : nameInConfig(target, d.file);
  // a file outside the config (cannot happen today) keeps its path in the message
  const message = d.file !== undefined && file === undefined ? `${d.file}: ${d.message}` : d.message;
  return {
    severity: d.severity,
    message,
    ...(file === undefined ? {} : { file }),
    ...(d.line === undefined ? {} : { line: d.line, col: d.col ?? 1 }),
  };
}
