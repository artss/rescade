import { createHash, timingSafeEqual } from "node:crypto";
import path from "node:path";
import fastifyStatic from "@fastify/static";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import {
  configJsonSchema,
  listDir,
  listSnapshots,
  resolveSnapshot,
  snapshotKind,
  SNAPSHOT_SPEC,
  MAX_DIR_ENTRIES,
  MAX_RESTORE_PATHS,
  rerunFrom,
  SNAPSHOT_ID,
  type BrowseProblem,
  type BrowseResult,
  type Config,
  type ResticContext,
  type Runner,
  type RunnerEvent,
  type RunState,
  type Scheduler,
  type Store,
  type Snapshot,
} from "@rescade/core";
import { stepView } from "./cascades.js";
import { ConfigFileError, type ConfigDiagnostic, type ConfigFiles } from "./configfiles.js";
import type { Notifier } from "./notify.js";
import type { RepoStates } from "./repos.js";
import { arrayOf, ref, schemas } from "./schemas.js";
import { hostAllowed } from "./settings.js";
import { VERSION } from "./version.js";

/** The outcome of a config reload; `ok: false` keeps the config in use. */
export interface ReloadResult {
  at: number;
  ok: boolean;
  /** `file:line:col: message` */
  errors: string[];
}

/** A reload with its diagnostics by file, for the config page; `POST /api/reload` leaves them out. */
export interface ReloadOutcome extends ReloadResult {
  diagnostics: ConfigDiagnostic[];
}

/** What `GET /status` shows about the daemon itself. */
export interface DaemonStatus {
  version: string;
  startedAt: number;
  config: {
    path: string;
    loadedAt: number;
    lastReload?: ReloadResult;
    /** Whether the config files can be read and changed over the API. */
    editable: boolean;
  };
  /** Where snapshots are restored; absent = restore is off. */
  restoreDir?: string;
  /** Whether a restore may go into a source (`--restore-to-source`). */
  restoreToSource: boolean;
}

export interface ServerDeps {
  /** The current config; it changes on reload. */
  config: () => Config;
  status: () => DaemonStatus;
  /** Rereads the config, as SIGHUP does. */
  reload: () => Promise<ReloadOutcome>;
  runner: Runner;
  scheduler: Scheduler;
  store: Store;
  repos: RepoStates;
  notifier: Notifier;
  /** How to run restic for browsing snapshots; the repos come from the current config. */
  restic: Pick<ResticContext, "binary" | "env" | "killGraceMs" | "repoCheckTimeoutMs">;
  token: string;
  /** Host header values to accept (see `allowedHosts`); may be filled in after the server starts listening. Undefined = any. */
  allowedHosts: Set<string> | undefined;
  corsOrigins: Set<string>;
  logger: FastifyBaseLogger;
  /** Interval of SSE keep-alive comments. */
  heartbeatMs?: number;
  /** The built web UI; without it only the API is served. */
  webDir?: string;
  /** The config files, when editing them over the API is on. */
  configFiles?: ConfigFiles;
}

const id = { type: "integer", minimum: 1 } as const;
const idParams = { type: "object", properties: { id }, required: ["id"] } as const;

const errorText: Record<number, string> = {
  400: "Invalid parameters",
  401: "Missing or wrong API token",
  403: "Host not allowed",
  404: "Not found",
  409: "The run is not in progress",
  502: "restic failed",
  503: "The daemon is stopping",
  504: "The repo did not answer in time",
};

/**
 * Response schemas by status code; every route can also answer 401 and 403 from the access check.
 * An error is its code, or the code with a description of its own.
 */
function responses(
  code: number,
  description: string,
  schema: object,
  ...errors: Array<number | [number, string]>
): Record<number, unknown> {
  const r: Record<number, unknown> = { [code]: { description, ...schema } };
  for (const e of [...errors, 401, 403]) {
    const [c, text] = typeof e === "number" ? [e, errorText[e]] : e;
    r[c] = { description: text, ...ref("Error") };
  }
  return r;
}

/** HTTP status of a failed snapshot query. */
const browseStatus: Record<BrowseProblem, number> = {
  "not-found": 404,
  locked: 409,
  failed: 502,
  "no-answer": 504,
  cancelled: 503,
};
const browseErrors: Array<number | [number, string]> = [
  400,
  [404, "No such repo, snapshot or path"],
  [409, "An exclusive lock (prune) held the repo longer than restic waits"],
  502,
  504,
];

/** Statuses of a run that has an outcome; `skipped` and `cancelled` say nothing about the backups. */
const FINISHED = new Set<RunState>(["success", "warning", "failed", "interrupted"]);

const nameParams = { type: "object", properties: { name: { type: "string" } }, required: ["name"] } as const;

/** The API lives under this prefix; other paths are the web UI, routed in the browser. */
export const API_PREFIX = "/api";
/** Served without the token (they hold no secrets; a browser cannot send it), but behind the Host check. */
export const OPENAPI_PATH = `${API_PREFIX}/openapi.json`;
export const DOCS_PATH = `${API_PREFIX}/docs`;
/** The header of `GET /api/runs` with the number of matching runs. */
export const TOTAL_HEADER = "x-total-count";
/** For container health checks: tells nothing but that the daemon answers. */
export const HEALTH_PATH = `${API_PREFIX}/health`;

const isApi = (p: string): boolean => p === API_PREFIX || p.startsWith(`${API_PREFIX}/`);
const needsToken = (p: string): boolean =>
  isApi(p) && p !== OPENAPI_PATH && p !== HEALTH_PATH && p !== DOCS_PATH && !p.startsWith(`${DOCS_PATH}/`);

/**
 * The HTTP API and the web UI. Every request needs the Host check; API requests also need the bearer token,
 * except CORS preflight and the OpenAPI document with Swagger UI.
 */
export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: deps.logger,
    logController: new LogController({ disableRequestLogging: true }),
    // SSE connections stay open; close them with the server
    forceCloseConnections: true,
  });

  // swagger has to be loaded before the routes to see them
  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "rescade API",
        version: VERSION,
        description:
          'Runs and history of rescade cascades. Errors are `{ "error": "..." }`; times are epoch milliseconds.',
      },
      components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
      security: [{ bearer: [] }],
    },
    // components named by $id instead of def-0, def-1...
    refResolver: { buildLocalReference: (json, _base, _fragment, i) => String(json.$id ?? `def-${i}`) },
  });
  // the token for "Try it out" is entered with Authorize
  await app.register(swaggerUi, { routePrefix: DOCS_PATH });
  for (const schema of schemas) app.addSchema(schema);

  const expected = digest(deps.token);
  app.addHook("onRequest", async (request, reply) => {
    const host = (request.headers.host ?? "").toLowerCase();
    if (deps.allowedHosts && !hostAllowed(deps.allowedHosts, host)) return reply.code(403).send({ error: `host "${host}" is not allowed` });

    const origin = request.headers.origin;
    if (origin !== undefined && deps.corsOrigins.has(origin)) {
      reply.header("access-control-allow-origin", origin).header("vary", "Origin").header("access-control-expose-headers", TOTAL_HEADER);
      if (request.method === "OPTIONS") {
        return reply
          .code(204)
          .header("access-control-allow-methods", "GET, POST, PUT, DELETE")
          .header("access-control-allow-headers", "Authorization, Content-Type")
          .header("access-control-max-age", "600")
          .send();
      }
    }
    // the matched route cannot be dressed up like a raw path; the path covers /api/... caught by the UI's wildcard
    const route = request.routeOptions.url;
    if (!(route !== undefined && needsToken(route)) && !needsToken(request.url.split("?")[0]!)) return;

    const auth = request.headers.authorization ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!timingSafeEqual(digest(token), expected)) {
      return reply.code(401).header("www-authenticate", "Bearer").send({ error: "missing or wrong API token" });
    }
  });

  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    const code = error.statusCode ?? 500;
    if (code >= 500) request.log.error({ err: error, url: request.url }, "request failed");
    return reply.code(code).send({ error: error.message });
  });
  if (deps.webDir !== undefined) {
    await app.register(fastifyStatic, {
      root: deps.webDir,
      cacheControl: false,
      // file names under assets/ carry a content hash
      setHeaders: (reply, file) =>
        reply.header(
          "cache-control",
          path.relative(deps.webDir!, file).startsWith(`assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache",
        ),
    });
  }
  app.setNotFoundHandler((request, reply) => {
    const p = request.url.split("?")[0]!;
    // a page of the UI, not a missing file
    if (deps.webDir !== undefined && request.method === "GET" && !isApi(p) && !path.posix.basename(p).includes(".")) {
      return reply.sendFile("index.html");
    }
    return reply.code(404).send({ error: `no route ${request.method} ${request.url}` });
  });

  app.get(OPENAPI_PATH, { schema: { hide: true } }, async () => app.swagger());

  app.get(
    HEALTH_PATH,
    {
      schema: {
        summary: "Whether the daemon answers; needs no token",
        security: [],
        response: {
          200: {
            description: "The daemon is up",
            type: "object",
            properties: { ok: { const: true } },
            required: ["ok"],
          },
          403: { description: errorText[403], ...ref("Error") },
        },
      },
    },
    async () => ({ ok: true }),
  );

  app.get(
    `${API_PREFIX}/status`,
    {
      schema: {
        summary: "The daemon: version, uptime, the config in use and the outcome of the latest reload",
        response: responses(200, "Daemon status", ref("Status")),
      },
    },
    async () => deps.status(),
  );

  app.post(
    `${API_PREFIX}/reload`,
    {
      schema: {
        summary: "Reread the config, as SIGHUP does",
        description:
          "Answers when the new config is loaded. With errors in it the config in use stays and `ok` is false; " +
          "either way the outcome is also `config.lastReload` of `GET /api/status`. Runs in progress keep the config they started with.",
        response: responses(200, "The outcome of the reload", ref("Reload"), 503),
      },
    },
    async (request, reply) => {
      if (deps.runner.isStopping) return reply.code(503).send({ error: "the daemon is stopping" });
      const { diagnostics: _, ...result } = await deps.reload();
      request.log.info({ ok: result.ok }, "config reload requested");
      return result;
    },
  );

  registerConfigRoutes(app, deps);

  app.post<{ Params: { name: string } }>(
    `${API_PREFIX}/notifications/:name/test`,
    {
      schema: {
        summary: "Send a test message through a notification of the config",
        description: "Sent once through shoutrrr, without retries; what shoutrrr said (a refusal of the service, a bad URL) is the error text.",
        params: nameParams,
        response: responses(
          200,
          "The service took the message",
          ref("NotificationTest"),
          [404, "No such notification"],
          [502, "The service refused the message or could not be reached, or shoutrrr failed"],
        ),
      },
    },
    async (request, reply) => {
      const { name } = request.params;
      const n = deps.config().notifications[name];
      if (!n) return reply.code(404).send({ error: `unknown notification "${name}"` });
      try {
        await deps.notifier.test(n);
      } catch (e) {
        return reply.code(502).send({ error: e instanceof Error ? e.message : String(e) });
      }
      return { sentAt: Date.now() };
    },
  );

  app.get(
    `${API_PREFIX}/cascades`,
    {
      schema: {
        summary: "Cascades of the current config with their next, active and last runs",
        response: responses(200, "Cascades in config order", arrayOf("Cascade")),
      },
    },
    async () => {
      const config = deps.config();
      const active = new Map(deps.runner.running().map((r) => [r.cascade, r]));
      return Object.entries(config.cascades).map(([name, c]) => ({
        name,
        group: c.group ?? null,
        description: c.description ?? null,
        schedule: c.schedule,
        timezone: c.timezone ?? null,
        onBusy: c.onBusy,
        waitTimeoutMs: c.waitTimeoutMs ?? null,
        steps: c.steps.map((s) => stepView(s, config)),
        nextRun: deps.scheduler.nextRun(name)?.getTime() ?? null,
        active: active.get(name) ?? null,
        lastRun: deps.store.runs({ cascade: name, limit: 1 })[0] ?? null,
      }));
    },
  );

  app.get(
    `${API_PREFIX}/summary`,
    {
      schema: {
        summary: "Counts of cascades by their latest outcome, the nearest runs and repos with problems",
        description: "Flat fields for dashboards that cannot aggregate, such as the homepage `customapi` widget.",
        response: responses(200, "Summary", ref("Summary")),
      },
    },
    async () => {
      const config = deps.config();
      const names = Object.keys(config.cascades);
      const active = deps.runner.running();
      const latest = names.flatMap(
        (name) => deps.store.runs({ cascade: name, limit: 20 }).find((r) => FINISHED.has(r.status)) ?? [],
      );
      const outcome = (...statuses: RunState[]) => latest.filter((r) => statuses.includes(r.status)).length;
      const nextRuns = names.flatMap((name) => deps.scheduler.nextRun(name)?.getTime() ?? []);
      const repos = deps.repos.list(config, deps.runner.locks);
      return {
        cascades: names.length,
        running: active.filter((r) => r.status === "running").length,
        queued: active.filter((r) => r.status === "queued").length,
        success: outcome("success"),
        warning: outcome("warning"),
        failed: outcome("failed", "interrupted"),
        lastRunAt: latest.length > 0 ? Math.max(...latest.map((r) => r.finishedAt ?? r.startedAt)) : null,
        nextRunAt: nextRuns.length > 0 ? Math.min(...nextRuns) : null,
        repos: repos.length,
        repoProblems: repos.filter((r) => r.state !== "ok" && r.state !== "unknown").length,
      };
    },
  );

  app.post<{ Params: { name: string } }>(
    `${API_PREFIX}/cascades/:name/run`,
    {
      schema: {
        summary: "Start a cascade",
        description:
          "The run is `skipped` with a reason when the cascade is already running or `on-busy: skip` finds its repos busy.",
        params: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
        response: responses(202, "The new run", ref("Run"), 404, 503),
      },
    },
    async (request, reply) => {
      const { name } = request.params;
      if (!deps.config().cascades[name]) return reply.code(404).send({ error: `unknown cascade "${name}"` });
      if (deps.runner.isStopping) return reply.code(503).send({ error: "the daemon is stopping" });
      const run = deps.runner.trigger(name, "manual");
      request.log.info({ run: run.id, cascade: name, status: run.status }, "manual run requested");
      return reply.code(202).send(run);
    },
  );

  app.get<{ Querystring: { cascade?: string; limit?: number; before?: number; offset?: number } }>(
    `${API_PREFIX}/runs`,
    {
      schema: {
        summary: "Runs, newest first",
        description: `The number of matching runs without \`limit\` and \`offset\` comes in the \`${TOTAL_HEADER}\` header.`,
        querystring: {
          type: "object",
          properties: {
            cascade: { type: "string" },
            limit: { type: "integer", minimum: 1, maximum: 1000, description: "Default 50" },
            before: { ...id, description: "Only runs with a smaller id, for paging" },
            offset: { type: "integer", minimum: 0, description: "Runs to skip, for numbered pages" },
          },
          additionalProperties: false,
        },
        response: responses(200, "Runs without their steps", arrayOf("Run"), 400),
      },
    },
    async (request, reply) => {
      const { cascade, limit, before, offset } = request.query;
      reply.header(TOTAL_HEADER, deps.store.countRuns({ cascade, beforeId: before }));
      return deps.store.runs({ cascade, limit, beforeId: before, offset });
    },
  );

  app.get<{ Params: { id: number } }>(
    `${API_PREFIX}/runs/:id`,
    {
      schema: {
        summary: "A run with its steps",
        params: idParams,
        response: responses(200, "The run", ref("RunWithSteps"), 400, 404),
      },
    },
    async (request, reply) => {
      const run = deps.store.run(request.params.id);
      return run ?? reply.code(404).send({ error: `no run ${request.params.id}` });
    },
  );

  app.get<{ Params: { id: number }; Querystring: { step?: number; after?: number } }>(
    `${API_PREFIX}/runs/:id/log`,
    {
      schema: {
        summary: "Log lines of a run, of one step with `step`",
        description:
          "To follow a run without losing or repeating lines, subscribe to `/api/events?run=` first, then ask for the log " +
          "and drop `log` events with an id not greater than the last line received. `after` catches up after a reconnect.",
        params: idParams,
        querystring: {
          type: "object",
          properties: {
            step: { type: "integer", minimum: 0, description: "Step index" },
            after: { type: "integer", minimum: 0, description: "Only lines with a greater id" },
          },
          additionalProperties: false,
        },
        response: responses(200, "Log lines in order", arrayOf("LogLine"), 400, 404),
      },
    },
    async (request, reply) => {
      if (!deps.store.run(request.params.id)) return reply.code(404).send({ error: `no run ${request.params.id}` });
      const { step, after } = request.query;
      return deps.store.log(request.params.id, { step, after });
    },
  );

  app.post<{ Params: { id: number } }>(
    `${API_PREFIX}/runs/:id/cancel`,
    {
      schema: {
        summary: "Cancel a queued or running run",
        params: idParams,
        response: responses(
          202,
          "Cancelling; the run ends as `cancelled`",
          { type: "object", properties: { cancelling: { const: true } }, required: ["cancelling"] },
          400,
          404,
          409,
        ),
      },
    },
    async (request, reply) => {
      const { id: runId } = request.params;
      if (deps.runner.cancel(runId)) {
        request.log.info({ run: runId }, "cancel requested");
        return reply.code(202).send({ cancelling: true });
      }
      const run = deps.store.run(runId);
      if (!run) return reply.code(404).send({ error: `no run ${runId}` });
      return reply.code(409).send({ error: `run ${runId} is not in progress (${run.status})` });
    },
  );

  app.post<{ Params: { id: number } }>(
    `${API_PREFIX}/runs/:id/rerun`,
    {
      schema: {
        summary: "Rerun a cascade from the failed step of a run",
        description:
          "A new run of the cascade starts from the first step of the given run that did not end `success` or `warning`; " +
          "the given run stays as it was. Like any run it is `skipped` with a reason when the cascade is already running.",
        params: idParams,
        response: responses(
          202,
          "The new run",
          ref("Run"),
          400,
          404,
          [409, "The run cannot be rerun: a restore, not finished, nothing failed, or the cascade's steps changed"],
          503,
        ),
      },
    },
    async (request, reply) => {
      const { id: runId } = request.params;
      const source = deps.store.run(runId);
      if (!source) return reply.code(404).send({ error: `no run ${runId}` });
      const from = rerunFrom(source, deps.config());
      if (typeof from === "string") return reply.code(409).send({ error: from });
      if (deps.runner.isStopping) return reply.code(503).send({ error: "the daemon is stopping" });
      const run = deps.runner.rerun(runId);
      request.log.info({ run: run.id, rerunOf: runId, fromStep: from, status: run.status }, "rerun requested");
      return reply.code(202).send(run);
    },
  );

  app.get(
    `${API_PREFIX}/repos`,
    {
      schema: {
        summary: "Last known state of each repo",
        response: responses(200, "Repos in config order", arrayOf("Repo")),
      },
    },
    async () => deps.repos.list(deps.config(), deps.runner.locks),
  );

  /**
   * Runs a snapshot query on a repo of the current config. No repo mutex is taken: restic's own shared lock
   * works next to a backup. restic is stopped when the client goes away.
   */
  async function browse<T>(
    request: FastifyRequest,
    reply: FastifyReply,
    name: string,
    query: (ctx: ResticContext) => Promise<BrowseResult<T>>,
  ): Promise<T | FastifyReply> {
    const repos = deps.config().repos;
    if (!repos[name]) return reply.code(404).send({ error: `unknown repo "${name}"` });
    const ac = new AbortController();
    const onClose = () => {
      if (!reply.raw.writableEnded) ac.abort();
    };
    reply.raw.on("close", onClose);
    try {
      const r = await query({ ...deps.restic, repos, signal: ac.signal });
      if (r.ok) return r.value;
      if (r.problem !== "cancelled") request.log.warn({ repo: name, problem: r.problem }, r.reason);
      return reply.code(browseStatus[r.problem]).send({ error: r.reason });
    } finally {
      reply.raw.off("close", onClose);
    }
  }

  app.get<{ Params: { name: string } }>(
    `${API_PREFIX}/repos/:name/snapshots`,
    {
      schema: {
        summary: "Snapshots of a repo, newest first",
        description:
          "Runs `restic snapshots`. Takes no rescade lock: it works during a backup and waits briefly for a prune.",
        params: nameParams,
        response: responses(200, "Snapshots", arrayOf("Snapshot"), ...browseErrors),
      },
    },
    async (request, reply) => browse(request, reply, request.params.name, (ctx) => listSnapshots(ctx, request.params.name)),
  );

  app.get<{ Params: { name: string; id: string }; Querystring: { path: string } }>(
    `${API_PREFIX}/repos/:name/snapshots/:id/ls`,
    {
      schema: {
        summary: "What is directly in a directory of a snapshot",
        description:
          "Runs `restic ls` for one directory, so a large tree is browsed a level at a time. " +
          `At most ${MAX_DIR_ENTRIES} entries come back (\`truncated\` tells). File names from backups are visible to anyone with the token.`,
        params: {
          type: "object",
          properties: {
            name: { type: "string" },
            id: { type: "string", pattern: SNAPSHOT_ID.source, description: "Snapshot id, full or at least 8 characters" },
          },
          required: ["name", "id"],
        },
        querystring: {
          type: "object",
          properties: { path: { type: "string", pattern: "^/", default: "/", description: "Absolute path in the snapshot" } },
          additionalProperties: false,
        },
        response: responses(200, "The directory", ref("SnapshotDir"), ...browseErrors),
      },
    },
    async (request, reply) => {
      const { name, id: snapshot } = request.params;
      return browse(request, reply, name, (ctx) => listDir(ctx, name, snapshot, request.query.path));
    },
  );

  type RestoreBody = { paths?: string[]; source?: string; toSource?: string; allowNonEmpty?: boolean };
  app.post<{ Params: { name: string; id: string }; Body: RestoreBody | undefined }>(
    `${API_PREFIX}/repos/:name/snapshots/:id/restore`,
    {
      schema: {
        summary: "Restore a snapshot, or some of its paths",
        description:
          "Starts a run that restores into `<restore dir>/<short id>` of the daemon (`--restore-dir`), keeping the " +
          "snapshot's full paths below it; files already there are overwritten, nothing is deleted. With `toSource` " +
          "(only when the daemon runs with `--restore-to-source`) the snapshot goes back into that source instead: " +
          "files to their paths within its include paths, database dumps loaded into its server; a target that " +
          "holds anything is refused unless `allowNonEmpty`. The run waits for the repo's mutex, so backup and " +
          "prune of the repo wait for it. Follow it as any run.",
        params: {
          type: "object",
          properties: {
            name: { type: "string" },
            id: {
              type: "string",
              pattern: SNAPSHOT_SPEC.source,
              description: 'Snapshot id, full or at least 8 characters, or "latest" (of `source`, else of `toSource`)',
            },
          },
          required: ["name", "id"],
        },
        body: {
          type: "object",
          properties: {
            paths: {
              type: "array",
              maxItems: MAX_RESTORE_PATHS,
              items: { type: "string", pattern: "^/[^\\u0000]*$" },
              description: "Absolute paths in the snapshot, directories with everything below; absent or empty = all",
            },
            source: {
              type: "string",
              description: 'The snapshot must be of this source; "latest" is its newest snapshot',
            },
            toSource: { type: "string", description: "Restore into this source (of the snapshot's type), not the restore directory" },
            allowNonEmpty: { type: "boolean", description: "With `toSource`: overwrite files or databases that hold something" },
          },
          additionalProperties: false,
        },
        response: responses(
          202,
          "The new run",
          ref("Run"),
          400,
          [404, "No such repo, source or snapshot"],
          [409, "Restore (into a directory or into sources) is not enabled on the daemon, or the snapshot is of another type than the source"],
          502,
          503,
          504,
        ),
      },
      // a POST without a body restores the whole snapshot; validation needs an object
      preValidation: async (request) => {
        request.body ??= {};
      },
    },
    async (request, reply) => {
      const { name, id } = request.params;
      const body = request.body ?? {};
      const config = deps.config();
      if (!config.repos[name]) return reply.code(404).send({ error: `unknown repo "${name}"` });
      const { toSource } = body;
      if (toSource === undefined) {
        if (body.allowNonEmpty !== undefined) return reply.code(400).send({ error: "allowNonEmpty goes with toSource" });
        if (deps.runner.restoreDir === undefined) {
          return reply
            .code(409)
            .send({ error: "restore is not enabled: start rescaded with --restore-dir or RESCADE_RESTORE_DIR" });
        }
      } else {
        if (!deps.runner.restoreToSource) {
          return reply.code(409).send({
            error: "restore into a source is not enabled: start rescaded with --restore-to-source or RESCADE_RESTORE_TO_SOURCE=1",
          });
        }
        if (!config.sources[toSource]) return reply.code(404).send({ error: `unknown source "${toSource}"` });
      }
      if (deps.runner.isStopping) return reply.code(503).send({ error: "the daemon is stopping" });

      // "latest", a source to match or a type to compare: the snapshot is looked up now, so the run names it
      let snapshot = id;
      const filter = body.source ?? (id === "latest" ? toSource : undefined);
      if (id === "latest" || filter !== undefined || toSource !== undefined) {
        const found = await browse(request, reply, name, (ctx) => resolveSnapshot(ctx, name, id, filter));
        if (reply.sent) return reply;
        const s = found as Snapshot;
        snapshot = s.id;
        if (toSource !== undefined) {
          const kind = snapshotKind(s.tags);
          const type = config.sources[toSource]!.type;
          if (kind !== type) {
            return reply.code(409).send({ error: `snapshot ${s.shortId} is of type ${kind}, source "${toSource}" is ${type}` });
          }
        }
      }
      const run = deps.runner.restore({
        repo: name,
        snapshot,
        paths: body.paths ?? [],
        ...(toSource === undefined ? {} : { toSource, allowNonEmpty: body.allowNonEmpty ?? false }),
      });
      request.log.info({ run: run.id, repo: name, snapshot, target: run.restore?.target, toSource }, "restore requested");
      return reply.code(202).send(run);
    },
  );

  app.get<{ Querystring: { run?: number; cascade?: string } }>(
    `${API_PREFIX}/events`,
    {
      schema: {
        summary: "Server-sent events",
        description:
          "Every event is `event: <kind>` (`run`, `step`, `log`, `repo`) with the JSON in `data:`. " +
          "With `run` or `cascade` only events of those runs come, without `repo`. Comments keep the connection alive.",
        querystring: {
          type: "object",
          properties: {
            run: { ...id, description: "Events of this run" },
            cascade: { type: "string", description: "Events of this cascade's runs" },
          },
          additionalProperties: false,
        },
        response: responses(
          200,
          "The event stream",
          { content: { "text/event-stream": { schema: ref("Event") } } },
          400,
        ),
      },
    },
    (request, reply) => streamEvents(deps, request, reply),
  );

  return app;
}

const CONFIG_OFF = "editing the config is off: start rescaded with --config-edit or RESCADE_CONFIG_EDIT=1";
const configErrors: Array<number | [number, string]> = [[409, "Editing the config is off, the file changed meanwhile or cannot be written"]];

/**
 * Reading and changing the config files (`--config-edit`). Every change is followed by a reload, whose outcome
 * comes back with the answer; a config with errors is written all the same and the config loaded before stays in use.
 */
function registerConfigRoutes(app: FastifyInstance, deps: ServerDeps): void {
  const base = `${API_PREFIX}/config/files`;
  const fileParams = { type: "object", properties: { name: { type: "string" } }, required: ["name"] } as const;

  /** Runs `f` on the config files, turning a refusal into its status. */
  async function withFiles<T>(reply: FastifyReply, change: boolean, f: (files: ConfigFiles) => Promise<T>): Promise<T | FastifyReply> {
    if (!deps.configFiles) return reply.code(409).send({ error: CONFIG_OFF });
    if (change && deps.runner.isStopping) return reply.code(503).send({ error: "the daemon is stopping" });
    try {
      return await f(deps.configFiles);
    } catch (e) {
      if (e instanceof ConfigFileError) return reply.code(e.status).send({ error: e.message });
      throw e;
    }
  }

  app.get(
    `${API_PREFIX}/config/schema`,
    {
      schema: {
        summary: "The config file format as JSON Schema, for editors",
        description:
          "Completion, descriptions and the shape of one file. References between entries, duplicates across files, " +
          "${VAR}, backends and cron expressions are checked only by the daemon (`POST /api/config/check`).",
        response: responses(200, "JSON Schema (draft 2020-12)", { type: "object", additionalProperties: true }),
      },
    },
    async () => configJsonSchema(),
  );

  app.post<{ Body: { files: Record<string, string> } }>(
    `${API_PREFIX}/config/check`,
    {
      schema: {
        summary: "Check the config with unsaved contents of some of its files",
        description: "Loads the config as a reload would, with the given contents in place of those files, and takes nothing up.",
        body: {
          type: "object",
          properties: {
            files: {
              type: "object",
              additionalProperties: { type: "string" },
              description: "Contents by file name; the other files are read from disk",
            },
          },
          required: ["files"],
          additionalProperties: false,
        },
        response: responses(200, "The outcome", ref("ConfigCheck"), 400, [404, "No such file"], ...configErrors),
      },
    },
    async (request, reply) => withFiles(reply, false, (files) => files.check(request.body.files)),
  );

  app.get(
    base,
    {
      schema: {
        summary: "Files of the config, in the order they are loaded",
        response: responses(200, "The files", ref("ConfigFileList"), ...configErrors),
      },
    },
    async (_request, reply) => withFiles(reply, false, (files) => files.list()),
  );

  app.get<{ Params: { name: string } }>(
    `${base}/:name`,
    {
      schema: {
        summary: "A config file with its content",
        params: fileParams,
        response: responses(200, "The file", ref("ConfigFile"), [404, "No such file"], ...configErrors),
      },
    },
    async (request, reply) => withFiles(reply, false, (files) => files.read(request.params.name)),
  );

  app.put<{ Params: { name: string }; Body: { content: string; version?: string } }>(
    `${base}/:name`,
    {
      schema: {
        summary: "Write a config file and reload the config",
        description:
          "Without `version` the file is created and must not exist; with it the file must still have that version " +
          "(409 if someone changed it since). The config is reloaded either way; with errors it is written all the same " +
          "and the config loaded before stays in use.",
        params: fileParams,
        body: {
          type: "object",
          properties: {
            content: { type: "string" },
            version: { type: "string", description: "The version the change was made to; absent = a new file" },
          },
          required: ["content"],
          additionalProperties: false,
        },
        response: responses(200, "The file and the reload", ref("ConfigChange"), 400, [404, "No such file"], ...configErrors, 503),
      },
    },
    async (request, reply) =>
      withFiles(reply, true, async (files) => {
        const { name } = request.params;
        const { content, version } = request.body;
        const written = await files.write(name, content, version);
        request.log.info({ file: name, created: version === undefined }, "config file written");
        return { file: { name, version: written.version }, reload: await deps.reload() };
      }),
  );

  app.delete<{ Params: { name: string }; Querystring: { version?: string } }>(
    `${base}/:name`,
    {
      schema: {
        summary: "Delete a config file and reload the config",
        params: fileParams,
        querystring: {
          type: "object",
          properties: { version: { type: "string", description: "Delete only if the file still has this version" } },
          additionalProperties: false,
        },
        response: responses(200, "The reload", ref("ConfigChange"), 400, [404, "No such file"], ...configErrors, 503),
      },
    },
    async (request, reply) =>
      withFiles(reply, true, async (files) => {
        const { name } = request.params;
        await files.remove(name, request.query.version);
        request.log.info({ file: name }, "config file deleted");
        return { reload: await deps.reload() };
      }),
  );

  app.post<{ Params: { name: string }; Body: { to: string } }>(
    `${base}/:name/rename`,
    {
      schema: {
        summary: "Rename a config file and reload the config",
        description: "Files are loaded in the order of their names, so a rename can change which duplicate is reported.",
        params: fileParams,
        body: {
          type: "object",
          properties: { to: { type: "string", description: "The new name, ending with .yaml or .yml" } },
          required: ["to"],
          additionalProperties: false,
        },
        response: responses(200, "The file and the reload", ref("ConfigChange"), 400, [404, "No such file"], ...configErrors, 503),
      },
    },
    async (request, reply) =>
      withFiles(reply, true, async (files) => {
        const { name } = request.params;
        const { to } = request.body;
        await files.rename(name, to);
        const { version } = await files.read(to);
        request.log.info({ file: name, to }, "config file renamed");
        return { file: { name: to, version }, reload: await deps.reload() };
      }),
  );
}

/**
 * Server-sent events: every runner event as `event: <kind>` with JSON data.
 * `?run=` keeps the events of one run, `?cascade=` those of the cascade's runs (repo events are left out).
 */
function streamEvents(
  deps: ServerDeps,
  request: FastifyRequest<{ Querystring: { run?: number; cascade?: string } }>,
  reply: FastifyReply,
): void {
  const { run, cascade } = request.query;
  const runsOfCascade = new Set<number>();
  const wanted = (e: RunnerEvent): boolean => {
    if (run === undefined && cascade === undefined) return true;
    const runId =
      e.kind === "run" ? e.run.id : e.kind === "step" ? e.step.runId : e.kind === "log" ? e.runId : undefined;
    if (runId === undefined) return false;
    if (run !== undefined) return runId === run;
    // a run's own event always comes before its steps and logs
    if (e.kind === "run" && e.run.cascade === cascade) runsOfCascade.add(runId);
    return runsOfCascade.has(runId);
  };

  reply.hijack();
  const res = reply.raw;
  const headers: Record<string, string> = {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  };
  for (const [name, value] of Object.entries(reply.getHeaders())) {
    if (typeof value === "string") headers[name] = value;
  }
  res.writeHead(200, headers);
  res.write(": connected\n\n");

  const unsubscribe = deps.runner.subscribe((e) => {
    if (wanted(e)) res.write(`event: ${e.kind}\ndata: ${JSON.stringify(e)}\n\n`);
  });
  const heartbeat = setInterval(() => res.write(": keep-alive\n\n"), deps.heartbeatMs ?? 15_000);
  request.raw.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
}

function digest(s: string): Buffer {
  return createHash("sha256").update(s).digest();
}
