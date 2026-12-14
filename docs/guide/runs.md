# How runs behave

A **run** is one execution of a cascade, started by its schedule or by hand (`rescade run`, Run in the web
interface, `POST /api/cascades/:name/run`). Runs, their steps and their logs are kept in the daemon's history.

## Statuses

| Status | Meaning |
| --- | --- |
| `queued` | waiting for a busy repo (`on-busy: wait`) |
| `running` | a step is running |
| `success` | every step succeeded |
| `warning` | finished, but a step reported a warning |
| `failed` | a step failed; the steps after it were skipped |
| `cancelled` | cancelled by hand |
| `skipped` | not run: its repos were busy, or the cascade was already running |
| `interrupted` | the daemon stopped (or crashed) while it ran |

Steps have the same statuses. A failed step records why: its exit code and the end of restic's output.

## Step by step

- Before each step its repos are checked with `restic cat config`. A repo that does not exist is initialized (from
  its `from` repo, if it has one). A wrong password or a failed init fails the step. An unreachable repo fails the
  step and is never initialized. The check has a timeout (`RESCADE_REPO_CHECK_TIMEOUT`, 2 minutes by default):
  restic retries an unreachable REST or S3 backend for minutes.
- The check also reads restic's locks on the repo. A lock older than 30 minutes is shown as stale in the repo
  state; rescade never removes locks itself.
- A step that fails stops the cascade; the rest of its steps are `skipped`.
- `backup` with exit code 3 (some files could not be read) is a `warning`, and the cascade goes on.
- Before every `copy` the chunker parameters of both repos are compared; when they differ (the copies will not
  deduplicate) the step gets a `warning`.
- restic steps have no timeout; `run` steps do (1 hour by default).

## Busy repos

Each step holds a mutex on every repo it touches: its repo for `backup`, `retain`, `prune` and `check`, both repos
for `copy`, the repos in `lock` for `run`. It takes all of them at once or none, so steps never deadlock, and
waiting steps are served in order. The lock is per step, not per cascade: cascades on different repos run in
parallel, and two cascades on one repo take turns step by step.

When a step finds one of its repos busy, the cascade's `on-busy` decides:

- `skip` (the default): the step and the rest of the run are `skipped`, and the run is `skipped` with the reason
  (for example `prune system-local: repo "system-local" is busy: held by run 41 (cascade "system")`). Steps already done stay as they are.
- `wait`: the run is `queued` until the repo is free. `wait-timeout` limits each wait; when it runs out, it is as
  `skip`.

A cascade never runs twice at once, whatever `on-busy` says: a run triggered while the previous one is still going
is recorded as `skipped`.

## Cancelling

`rescade cancel <run>`, Cancel in the web interface or Ctrl+C in `rescade run` cancel a run: restic gets SIGTERM
and, if it has not exited after 30 seconds, SIGKILL. A queued run is simply dropped.

## Running a failed cascade again

A run that ended `failed`, `cancelled`, `interrupted` or `skipped` (with steps) can be started again from the
step that did not finish: `rescade rerun <run>`, or Rerun from failed in the web interface. The steps before it
are not repeated. If the config changed since, the steps before it must still be the same; the failed step and
the ones after it may have changed (usually that is the fix).

## Stopping the daemon

On SIGTERM the daemon stops scheduling, cancels the runs in progress (SIGTERM to restic), marks them `interrupted`
and exits. A second signal exits at once. After a crash, runs left `running` or `queued` are marked `interrupted`
at the next start. Give the daemon more than 30 seconds to stop (`stop_grace_period: 1m` in compose,
`TimeoutStopSec=60` in systemd).

## History

Finished runs are kept for `RESCADE_HISTORY_RETENTION` (180 days by default), their log lines for
`RESCADE_LOG_RETENTION` (30 days); the reason of a failure stays with the step. `0` keeps them forever. The latest
run of each cascade is always kept. History is cleaned at start and every hour.
