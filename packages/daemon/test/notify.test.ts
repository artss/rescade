import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_NOTIFY_EVENTS, Store, type Config, type Notification, type RunRecord } from "@rescade/core";
import { Notifier, NotifyError, redact } from "../src/notify.js";
import { baseConfig } from "../../core/test/helpers/fake.js";
import { FAKE_SHOUTRRR, FakeShoutrrr } from "./shoutrrr.js";

const URL_OPS = "telegram://123:secret-token@telegram?chats=-100";

let dir: string;
let store: Store;
let fake: FakeShoutrrr;
let logs: Array<Record<string, unknown>>;
let config: Config;
let notifier: Notifier;

const notification = (extra: Partial<Notification> = {}): Notification => ({
  url: URL_OPS,
  events: [...DEFAULT_NOTIFY_EVENTS],
  ...extra,
});

function make(
  notifications: Record<string, Notification>,
  extra: { publicUrl?: string; retryDelaysMs?: number[]; shoutrrr?: string; timeoutMs?: number; env?: Record<string, string> } = {},
) {
  config = {
    ...baseConfig({
      home: { schedule: [], onBusy: "skip", steps: [{ type: "retain", repo: "a" }] },
      offsite: { schedule: [], onBusy: "skip", steps: [{ type: "copy", from: "a", to: "b" }] },
      tools: { schedule: [], onBusy: "skip", steps: [{ type: "run", shell: true, command: "true", env: {}, timeoutMs: 1000, lock: ["c"] }] },
    }),
    notifications,
  };
  const sink = new Writable({
    write(chunk: Buffer, _enc, done) {
      for (const line of chunk.toString().split("\n").filter(Boolean)) logs.push(JSON.parse(line));
      done();
    },
  });
  notifier = new Notifier({
    config: () => config,
    store,
    logger: pino({ level: "debug" }, sink),
    hostname: "nas",
    shoutrrr: extra.shoutrrr ?? FAKE_SHOUTRRR,
    env: { ...fake.env(), ...extra.env },
    retryDelaysMs: extra.retryDelaysMs ?? [10, 10],
    ...(extra.timeoutMs === undefined ? {} : { timeoutMs: extra.timeoutMs }),
    ...(extra.publicUrl === undefined ? {} : { publicUrl: extra.publicUrl }),
  });
  return notifier;
}

/** Inserts a finished run of the cascade. */
function finished(cascade: string, status: RunRecord["status"], reason?: string): RunRecord {
  return store.insertRun({ cascade, trigger: "schedule", status, startedAt: 1_000, finishedAt: 62_000, ...(reason ? { reason } : {}) });
}

/** [url, title] of every message sent. */
const titles = () => fake.sent().map((s) => [s.url, s.title]);

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "rescade-notify-"));
  store = await Store.open(path.join(dir, "db"));
  fake = await FakeShoutrrr.create();
  logs = [];
});
afterEach(async () => {
  await notifier?.stop(1000);
  store.close();
  await fake.remove();
  await rm(dir, { recursive: true, force: true });
});

describe("runs", () => {
  it("tells about a failed run as plain text with its reason, trigger, duration, host and link; the URL goes through the environment", async () => {
    make({ ops: notification() }, { publicUrl: "https://backup.example.com", env: { SHOUTRRR_TITLE: "from the daemon's environment" } });
    const run = finished("home", "failed", "retain a: restic forget failed (exit code 1): <oops> & more");
    notifier.runFinished(run);
    await notifier.stop(1000);
    expect(fake.sent()).toEqual([
      {
        url: URL_OPS,
        title: "❌ home: failed",
        message: [
          "retain a: restic forget failed (exit code 1): <oops> & more",
          `run ${run.id} · schedule · 1m1s · host nas`,
          `https://backup.example.com/runs/${run.id}`,
        ].join("\n"),
        args: expect.not.arrayContaining([expect.stringContaining("secret-token")]),
      },
    ]);
  });

  it("sends only the events and cascades a notification asks for", async () => {
    make({
      all: notification(),
      home: notification({ url: "generic://home", events: ["failed", "success"], cascades: ["home"] }),
      quiet: notification({ url: "generic://quiet", events: ["interrupted"] }),
    });
    notifier.runFinished(finished("home", "success"));
    notifier.runFinished(finished("offsite", "failed"));
    notifier.runFinished(finished("offsite", "skipped"));
    notifier.runFinished({ ...finished("home", "running"), finishedAt: undefined } as RunRecord);
    notifier.runFinished(finished("home", "failed"));
    await notifier.stop(1000);
    expect(titles().sort()).toEqual(
      [
        [URL_OPS, "❌ offsite: failed"],
        [URL_OPS, "❌ home: failed"],
        ["generic://home", "✅ home: success"],
        ["generic://home", "❌ home: failed"],
      ].sort(),
    );
  });

  it("tells about a recovery once, after a failed or interrupted run, ignoring skipped ones in between", async () => {
    make({ ops: notification(), chatty: notification({ url: "generic://chatty", events: ["success", "recovered"] }) });
    finished("home", "failed");
    finished("home", "skipped");
    notifier.runFinished(finished("home", "warning", "backup: some source files could not be read"));
    notifier.runFinished(finished("home", "success"));
    finished("offsite", "interrupted");
    notifier.runFinished(finished("offsite", "success"));
    await notifier.stop(1000);
    const byUrl = (url: string) => titles().filter(([u]) => u === url);
    expect([...byUrl(URL_OPS), ...byUrl("generic://chatty")]).toEqual([
      [URL_OPS, "✅ home: recovered with a warning"],
      [URL_OPS, "✅ offsite: recovered"],
      ["generic://chatty", "✅ home: recovered with a warning"],
      ["generic://chatty", "✅ home: success"],
      ["generic://chatty", "✅ offsite: recovered"],
    ]);
  });

  it("tells about failed restores, to notifications whose cascades use the repo", async () => {
    make({
      all: notification({ url: "generic://all" }),
      offsite: notification({ url: "generic://offsite", cascades: ["offsite"] }),
      tools: notification({ url: "generic://tools", cascades: ["tools"] }),
      everything: notification({ url: "generic://everything", events: ["success", "failed"] }),
    });
    const restore = { repo: "b", snapshot: "0123456789abcdef", paths: [], target: "/restore/01234567" };
    const run = (status: RunRecord["status"]) =>
      store.insertRun({ restore, trigger: "manual", status, startedAt: 0, finishedAt: 1000, reason: "restore b: denied" });
    notifier.runFinished(run("success"));
    const failed = run("failed");
    notifier.runFinished(failed);
    await notifier.stop(1000);
    expect(fake.sent().map((s) => s.url).sort()).toEqual(["generic://all", "generic://everything", "generic://offsite"]);
    expect(fake.sent()[0]).toMatchObject({
      title: "❌ restore of 01234567 from b: failed",
      message: `restore b: denied\nrun ${failed.id} · manual · 1s · host nas`,
    });
  });
});

describe("repos", () => {
  it("tells when a repo gets a problem and when it is ok again, not on every check", async () => {
    make({ all: notification({ url: "generic://all" }), tools: notification({ url: "generic://tools", cascades: ["tools"] }) }, { publicUrl: "http://nas:8765" });
    const ok = { ok: true as const, config: { id: "x", chunkerPolynomial: "1" }, initialized: false, locks: { count: 0, locks: [] } };
    const down = { ok: false as const, problem: "unreachable" as const, reason: "dial tcp: connection refused" };
    notifier.repoChecked("a", ok);
    notifier.repoChecked("a", down);
    notifier.repoChecked("a", down);
    notifier.repoChecked("a", { ok: false, problem: "cancelled", reason: "cancelled" });
    notifier.repoChecked("a", ok);
    notifier.repoChecked("a", ok);
    notifier.repoChecked("c", { ok: false, problem: "wrong-password", reason: "wrong password" });
    await notifier.stop(1000);
    // each notification has its own queue: the order holds within one
    const byUrl = (url: string) => fake.sent().filter((s) => s.url === url).map((s) => [url, s.title, s.message]);
    expect([...byUrl("generic://all"), ...byUrl("generic://tools")]).toEqual([
      ["generic://all", "⚠️ repo a: unreachable", "dial tcp: connection refused\nhost nas\nhttp://nas:8765/repos/a"],
      ["generic://all", "✅ repo a: ok again", "host nas\nhttp://nas:8765/repos/a"],
      ["generic://all", "⚠️ repo c: wrong-password", "wrong password\nhost nas\nhttp://nas:8765/repos/c"],
      ["generic://tools", "⚠️ repo c: wrong-password", "wrong password\nhost nas\nhttp://nas:8765/repos/c"],
    ]);
  });
});

describe("reloads", () => {
  it("tells about a failed reload with the first errors, and about the next good one", async () => {
    make({ ops: notification(), runs: notification({ url: "generic://runs", events: ["failed"] }) });
    const errors = Array.from({ length: 7 }, (_, i) => `a.yaml:${i + 1}:1: error: bad <${i}>`);
    notifier.reloaded({ at: 1, ok: true, errors: [] });
    notifier.reloaded({ at: 2, ok: false, errors });
    notifier.reloaded({ at: 3, ok: true, errors: [] });
    notifier.reloaded({ at: 4, ok: true, errors: [] });
    await notifier.stop(1000);
    expect(fake.sent().map((s) => [s.url, s.title, s.message])).toEqual([
      [URL_OPS, "❌ config reload failed, the current config stays in use", [...errors.slice(0, 5), "and 2 more", "host nas"].join("\n")],
      [URL_OPS, "✅ config reloaded", "host nas"],
    ]);
  });
});

describe("delivery", () => {
  it("tries again when the service did not take the message and keeps the order of a queue", async () => {
    make({ ops: notification() });
    fake.answer(URL_OPS, { code: 69, stderr: "failed to send: 502 Bad Gateway\n" }, { code: 69 });
    notifier.runFinished(finished("home", "failed", "first"));
    notifier.runFinished(finished("home", "failed", "second"));
    await notifier.stop(5000);
    expect(fake.sent().map((s) => s.message.split("\n")[0])).toEqual(["first", "first", "first", "second"]);
    expect(logs.filter((l) => l.level === 50)).toEqual([]);
  });

  it("gives up after the last attempt, and at once on a bad URL, logging without secrets", async () => {
    make({ ops: notification() });
    const network = 'failed to send telegram notification: Post "https://api.telegram.org/bot123:secret-token/sendMessage": dial tcp: connection refused\n';
    fake.answer(URL_OPS, { code: 69, stderr: network }, { code: 69, stderr: network }, { code: 69, stderr: "Reading from STDIN...\n" + network });
    fake.answer(URL_OPS, { code: 78, stderr: "error invoking send: failed to initialize service: chats missing from config URL\n" });
    notifier.runFinished(finished("home", "failed"));
    notifier.runFinished(finished("home", "interrupted"));
    await notifier.stop(5000);
    expect(fake.sent()).toHaveLength(4);
    const errors = logs.filter((l) => l.level === 50).map((l) => [l.event, l.msg]);
    expect(errors).toEqual([
      [
        "failed",
        'could not send a notification: shoutrrr: failed to send telegram notification: Post "https://api.telegram.org/…": dial tcp: connection refused',
      ],
      ["interrupted", "could not send a notification: shoutrrr: error invoking send: failed to initialize service: chats missing from config URL"],
    ]);
    expect(JSON.stringify(logs)).not.toContain("secret-token");
  });

  it("reports a missing shoutrrr without retrying, and a hung one as a timeout", async () => {
    make({ ops: notification() }, { shoutrrr: path.join(dir, "nope") });
    const err = await notifier.test(notification()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotifyError);
    expect((err as NotifyError).message).toMatch(/^shoutrrr could not be started: .*ENOENT/);
    expect((err as NotifyError).retry).toBe(false);

    make({ ops: notification() }, { timeoutMs: 200 });
    fake.answer(URL_OPS, { hang: true });
    const hung = await notifier.test(notification()).catch((e: unknown) => e);
    expect(hung).toMatchObject({ message: "shoutrrr did not finish in 200ms", retry: true });
  });

  it("sends a test message once and throws what shoutrrr said", async () => {
    make({});
    await notifier.test(notification());
    expect(fake.sent().map((s) => [s.title, s.message])).toEqual([["🔔 rescade test message", "host nas"]]);
    fake.answer(URL_OPS, { code: 69, stderr: "Notification sent\nfailed to send: Bad Request: chat not found\n" });
    await expect(notifier.test(notification())).rejects.toThrow("shoutrrr: failed to send: Bad Request: chat not found");
    expect(fake.sent()).toHaveLength(2);
  });

  it("drops what is left when the stop waits too long, and sends nothing after it", async () => {
    make({ ops: notification() }, { retryDelaysMs: [60_000] });
    fake.answer(URL_OPS, { code: 69 });
    notifier.runFinished(finished("home", "failed"));
    await fake.waitFor(1);
    const started = Date.now();
    await notifier.stop(100);
    expect(Date.now() - started).toBeLessThan(2000);
    notifier.runFinished(finished("home", "failed"));
    await new Promise((r) => setTimeout(r, 200));
    expect(fake.sent()).toHaveLength(1);
  });
});

describe("redact", () => {
  it("cuts URLs to their host and blanks the user and password of the notification URL", () => {
    expect(redact('Post "https://api.telegram.org/bot1:abc/sendMessage?x=1": EOF', "telegram://1:abc@telegram")).toBe(
      'Post "https://api.telegram.org/…": EOF',
    );
    expect(redact("bad token hunter2-secret for user", "smtp://me:hunter2-secret@mail.example:25")).toBe("bad token … for user");
    expect(redact("password p@ssw0rd rejected", "ntfy://u:p%40ssw0rd@ntfy.sh/topic")).toBe("password … rejected");
  });
});
