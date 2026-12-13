import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const FAKE_SHOUTRRR = path.join(import.meta.dirname, "fake-shoutrrr.mjs");
chmodSync(FAKE_SHOUTRRR, 0o755);

export interface Sent {
  url: string;
  title: string;
  message: string;
  args: string[];
}

export interface Answer {
  code?: number;
  stderr?: string;
  hang?: boolean;
}

/** State of the fake shoutrrr: what it was asked to send and what it answers. */
export class FakeShoutrrr {
  private constructor(readonly dir: string) {}

  static async create(): Promise<FakeShoutrrr> {
    return new FakeShoutrrr(await mkdtemp(path.join(os.tmpdir(), "rescade-shoutrrr-")));
  }

  /** Environment for the notifier: the fake finds its state through it. */
  env(): Record<string, string> {
    return { PATH: process.env.PATH ?? "/usr/bin:/bin", FAKE_SHOUTRRR_DIR: this.dir };
  }

  sent(): Sent[] {
    const file = path.join(this.dir, "sent.jsonl");
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Sent);
  }

  /** The next calls to `url` get these answers, in order. */
  answer(url: string, ...answers: Answer[]): void {
    const file = path.join(this.dir, "answers.json");
    const all = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, Answer[]>) : {};
    all[url] = [...(all[url] ?? []), ...answers];
    writeFileSync(file, JSON.stringify(all));
  }

  /** Resolves once `n` messages came in. */
  async waitFor(n: number, timeoutMs = 5000): Promise<Sent[]> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const sent = this.sent();
      if (sent.length >= n) return sent;
      if (Date.now() > until) throw new Error(`expected ${n} messages, got ${sent.length}: ${JSON.stringify(sent)}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  remove(): Promise<void> {
    return rm(this.dir, { recursive: true, force: true });
  }
}
