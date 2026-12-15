import os from "node:os";
import type { Logger } from "pino";
import {
  formatDuration,
  runProcess,
  stepRepos,
  type Config,
  type EnsureResult,
  type Notification,
  type NotifyEvent,
  type RunnerEvent,
  type RunRecord,
  type Store,
} from "@rescade/core";
import type { ReloadResult } from "./server.js";

/** Waits before the second and the third attempt. */
export const RETRY_DELAYS_MS = [2_000, 10_000];
const SEND_TIMEOUT_MS = 30_000;
const KILL_GRACE_MS = 2_000;
/** Services take a few thousand characters (Telegram 4096); a reason or a list of errors is cut well before that. */
const MAX_DETAIL = 1_500;
/** `shoutrrr send` exits with it when a service did not take the message (64 = usage, 78 = a bad URL). */
const EXIT_UNAVAILABLE = 69;
const MAX_RELOAD_ERRORS = 5;

export interface NotifierOptions {
  /** The config in use; read whenever something happens. */
  config: () => Config;
  store: Store;
  logger: Logger;
  /** The web UI as people open it, for links; absent = no links. */
  publicUrl?: string;
  /** Shown in every message, so that several daemons can share a chat. */
  hostname?: string;
  /** The shoutrrr binary (default "shoutrrr" from PATH). */
  shoutrrr?: string;
  /** Environment shoutrrr starts from (PATH, proxies, CA certificates); the URL is added to it. */
  env?: Record<string, string | undefined>;
  retryDelaysMs?: number[];
  timeoutMs?: number;
}

/** The service refused the message or could not be reached, or shoutrrr did not run. */
export class NotifyError extends Error {
  constructor(
    message: string,
    /** Worth trying again: the service did not take the message, or shoutrrr timed out. */
    readonly retry: boolean,
  ) {
    super(message);
  }
}

/** Plain text: the services shoutrrr sends to do not share a markup. */
interface Message {
  /** First line: icon, what and how it ended; services that know titles show it apart (Telegram in bold). */
  title: string;
  body: string;
}

const RUN_EVENTS = new Set<string>(["success", "warning", "failed", "cancelled", "skipped", "interrupted"]);
const ICON: Record<string, string> = {
  failed: "❌",
  interrupted: "⛔",
  warning: "⚠️",
  skipped: "⏭",
  cancelled: "✖️",
  success: "✅",
  recovered: "✅",
};

/**
 * Sends notifications about runs that went wrong (and other events the config asks for) as the daemon goes on.
 * Sending never holds up a run: every notification has its own queue, and a message that cannot be delivered
 * after a few attempts is logged and dropped.
 */
export class Notifier {
  private readonly hostname: string;
  private readonly shoutrrr: string;
  private readonly retryDelaysMs: number[];
  private readonly timeoutMs: number;
  /** Last known state of each repo: true = ok; absent = not checked yet. */
  private readonly repoOk = new Map<string, boolean>();
  private reloadFailed = false;
  /** By notification name: the end of its queue. */
  private readonly queues = new Map<string, Promise<void>>();
  private readonly stopping = new AbortController();

  constructor(private readonly options: NotifierOptions) {
    this.hostname = options.hostname ?? os.hostname();
    this.shoutrrr = options.shoutrrr ?? "shoutrrr";
    this.retryDelaysMs = options.retryDelaysMs ?? RETRY_DELAYS_MS;
    this.timeoutMs = options.timeoutMs ?? SEND_TIMEOUT_MS;
  }

  /** For `Runner.subscribe`: finished runs and repo checks. */
  readonly onRunnerEvent = (e: RunnerEvent): void => {
    if (e.kind === "run") this.runFinished(e.run);
    else if (e.kind === "repo") this.repoChecked(e.repo, e.result);
  };

  /** A run that ended (other statuses are ignored); also the runs found unfinished at the start. */
  runFinished(run: RunRecord): void {
    if (!RUN_EVENTS.has(run.status)) return;
    const event = run.status as NotifyEvent;
    const config = this.options.config();
    if (run.restore !== undefined) {
      // a restore is started by hand: only its failures are worth a message
      if (event !== "failed" && event !== "interrupted") return;
      const repo = run.restore.repo;
      for (const [name, n] of this.matching(config, event, (c) => touches(config, c, repo))) {
        this.enqueue(name, n, event, this.runText(run, event));
      }
      return;
    }
    const cascade = run.cascade!;
    const wanted = (n: Notification) => n.cascades === undefined || n.cascades.includes(cascade);
    let recovered: boolean | undefined;
    const isRecovery = () => {
      recovered ??=
        (event === "success" || event === "warning") &&
        ["failed", "interrupted"].includes(this.options.store.previousOutcome(cascade, run.id) ?? "");
      return recovered;
    };
    for (const [name, n] of Object.entries(config.notifications)) {
      if (!wanted(n)) continue;
      // one message per run: a recovery is told as such, even when the status itself is also asked for
      if (n.events.includes("recovered") && isRecovery()) this.enqueue(name, n, "recovered", this.runText(run, "recovered"));
      else if (n.events.includes(event)) this.enqueue(name, n, event, this.runText(run, event));
    }
  }

  /** A check of a repo: tells when it goes from ok (or unknown) to a problem, and back. */
  repoChecked(repo: string, result: EnsureResult): void {
    if (!result.ok && result.problem === "cancelled") return;
    const before = this.repoOk.get(repo);
    this.repoOk.set(repo, result.ok);
    const config = this.options.config();
    const inScope = (c: string) => touches(config, c, repo);
    const link = this.link(`/repos/${encodeURIComponent(repo)}`);
    if (!result.ok && before !== false) {
      const message = { title: `${ICON.warning} repo ${repo}: ${result.problem}`, body: lines([cut(result.reason), this.footer(), link]) };
      for (const [name, n] of this.matching(config, "repo-problem", inScope)) this.enqueue(name, n, "repo-problem", message);
    } else if (result.ok && before === false) {
      const message = { title: `${ICON.recovered} repo ${repo}: ok again`, body: lines([this.footer(), link]) };
      for (const [name, n] of this.matching(config, "recovered", inScope)) this.enqueue(name, n, "recovered", message);
    }
  }

  /** The outcome of a config reload; `config` is the one in use after it (the old one when the reload failed). */
  reloaded(result: ReloadResult): void {
    const config = this.options.config();
    if (!result.ok) {
      this.reloadFailed = true;
      const shown = result.errors.slice(0, MAX_RELOAD_ERRORS);
      const more = result.errors.length - shown.length;
      const message = {
        title: `${ICON.failed} config reload failed, the current config stays in use`,
        body: lines([
          shown.length > 0 ? cut(shown.join("\n")) : undefined,
          more > 0 ? `and ${more} more` : undefined,
          this.footer(),
        ]),
      };
      for (const [name, n] of this.matching(config, "reload-failed")) this.enqueue(name, n, "reload-failed", message);
    } else if (this.reloadFailed) {
      this.reloadFailed = false;
      const message = { title: `${ICON.recovered} config reloaded`, body: this.footer() };
      for (const [name, n] of this.matching(config, "recovered")) this.enqueue(name, n, "recovered", message);
    }
  }

  /** Sends a test message right away, once; throws `NotifyError` when it does not go through. */
  async test(n: Notification): Promise<void> {
    await this.send(n, { title: "🔔 rescade test message", body: this.footer() });
  }

  /** Waits for the queues to empty, at most `timeoutMs`; after that what is left is dropped. */
  async stop(timeoutMs: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => (timer = setTimeout(resolve, timeoutMs)));
    await Promise.race([Promise.all(this.queues.values()), timeout]);
    clearTimeout(timer);
    this.stopping.abort();
    await Promise.all(this.queues.values());
  }

  /** Notifications that want the event, limited by their cascades when `inScope` says how. */
  private matching(config: Config, event: NotifyEvent, inScope?: (cascade: string) => boolean): Array<[string, Notification]> {
    return Object.entries(config.notifications).filter(
      ([, n]) => n.events.includes(event) && (n.cascades === undefined || inScope === undefined || n.cascades.some(inScope)),
    );
  }

  private enqueue(name: string, n: Notification, event: NotifyEvent, message: Message): void {
    if (this.stopping.signal.aborted) return;
    const previous = this.queues.get(name) ?? Promise.resolve();
    const next = previous
      .then(() => this.deliver(n, message))
      .then(
        () => this.options.logger.debug({ notification: name, event }, "notification sent"),
        (e: unknown) =>
          this.options.logger.error(
            { notification: name, event },
            `could not send a notification: ${e instanceof Error ? e.message : String(e)}`,
          ),
      )
      .finally(() => {
        if (this.queues.get(name) === next) this.queues.delete(name);
      });
    this.queues.set(name, next);
  }

  /** `send` with retries. */
  private async deliver(n: Notification, message: Message): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.send(n, message);
      } catch (e) {
        const delay = this.retryDelaysMs[attempt];
        if (!(e instanceof NotifyError) || !e.retry || delay === undefined || this.stopping.signal.aborted) throw e;
        await sleep(delay, this.stopping.signal);
      }
    }
  }

  /**
   * One `shoutrrr send`. The URL holds secrets, so it goes through the environment, not the arguments,
   * and what shoutrrr says is cleaned of URLs before it reaches an error or the log.
   */
  private async send(n: Notification, message: Message): Promise<void> {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.options.env ?? {})) {
      // SHOUTRRR_TITLE and the like of the daemon's own environment would change what is sent
      if (v !== undefined && !k.startsWith("SHOUTRRR_")) env[k] = v;
    }
    env.SHOUTRRR_URL = n.url;
    const r = await runProcess({
      command: this.shoutrrr,
      args: ["send", `--title=${message.title}`, `--message=${message.body}`],
      env,
      timeoutMs: this.timeoutMs,
      killGraceMs: KILL_GRACE_MS,
      signal: this.stopping.signal,
    });
    if (r.code === 0) return;
    if (r.spawnError !== undefined) throw new NotifyError(`shoutrrr could not be started: ${r.spawnError}`, false);
    if (r.cancelled) throw new NotifyError("dropped: the daemon is stopping", false);
    if (r.timedOut) throw new NotifyError(`shoutrrr did not finish in ${formatDuration(this.timeoutMs)}`, true);
    const said = r.stderrTail
      .map((l) => l.trim())
      .filter((l) => l !== "" && !/^(Notification sent|Reading from STDIN|Read \d+ byte)/i.test(l))
      .at(-1);
    const what = said === undefined ? `exit code ${r.code ?? r.signal}` : redact(said, n.url);
    throw new NotifyError(`shoutrrr: ${what}`, r.code === EXIT_UNAVAILABLE);
  }

  private runText(run: RunRecord, event: NotifyEvent): Message {
    const r = run.restore;
    const what =
      r === undefined
        ? (run.cascade ?? "")
        : `restore of ${r.snapshot.slice(0, 8)} from ${r.repo}${r.toSource === undefined ? "" : ` into source ${r.toSource}`}`;
    const title =
      event === "recovered"
        ? `${ICON.recovered} ${what}: ${run.status === "warning" ? "recovered with a warning" : "recovered"}`
        : `${ICON[event] ?? ""} ${what}: ${run.status}`;
    const took = run.finishedAt === undefined ? undefined : formatDuration(Math.max(0, run.finishedAt - run.startedAt));
    return {
      title,
      body: lines([
        run.reason === undefined ? undefined : cut(run.reason),
        this.footer(`run ${run.id}`, run.trigger, took),
        this.link(`/runs/${run.id}`),
      ]),
    };
  }

  private footer(...parts: Array<string | undefined>): string {
    return [...parts.filter((p) => p !== undefined), `host ${this.hostname}`].join(" · ");
  }

  private link(path: string): string | undefined {
    const base = this.options.publicUrl;
    return base === undefined ? undefined : base + path;
  }
}

/** Whether the cascade has a step that uses the repo. */
function touches(config: Config, cascade: string, repo: string): boolean {
  return config.cascades[cascade]?.steps.some((s) => stepRepos(s).includes(repo)) ?? false;
}

function cut(text: string): string {
  return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}…` : text;
}

function lines(parts: Array<string | undefined>): string {
  return parts.filter((p) => p !== undefined && p !== "").join("\n");
}

/**
 * Takes secrets out of what shoutrrr printed: Go puts the request URL into network errors
 * (the Telegram token is in its path), so every URL is cut to its scheme and host, and the parts
 * of the notification URL that may be secret (user, password) are blanked wherever they appear.
 */
export function redact(text: string, url: string): string {
  let out = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, (u) => {
    try {
      const parsed = new URL(u);
      return `${parsed.protocol}//${parsed.hostname}/…`;
    } catch {
      return "<url>";
    }
  });
  const m = /^[^:]+:\/\/([^@/?#]*)@/.exec(url);
  for (const part of m?.[1]?.split(":") ?? []) {
    for (const secret of new Set([part, safeDecode(part)])) {
      if (secret.length >= 4) out = out.split(secret).join("…");
    }
  }
  return out;
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });
}
