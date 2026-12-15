# Configuration

The backup configuration lives in YAML files. The daemon's own settings (address, token, directories) do not: they
come from flags and environment variables, see [Daemon settings](../reference/daemon). Every key is listed in the
[config reference](../reference/config).

## Files

The daemon reads a directory (`--config-dir`, `RESCADE_CONFIG_DIR`; `/etc/rescade/config` in the image) or a single
file. In a directory it takes every `*.yaml` and `*.yml` file right in it: not hidden files, not files ending in
`~`, not subdirectories.

Each file holds up to four sections, `repos`, `sources`, `cascades` and `notifications`. The entries of all files are
merged by name, so you can split the config however you like: repos in one file, a file per machine or per
cascade. The same name in two files is an error. YAML anchors work only within one file.

Validation is strict: an unknown key is an error, and every error comes with its file, line and column. One check
reports as many errors as it can find:

```sh
rescade validate --config-dir /etc/rescade/config
```

```
/etc/rescade/config/home.yaml:2:3: error: missing required field "password"
/etc/rescade/config/home.yaml:4:5: error: unknown key "pasword"
/etc/rescade/config/home.yaml:12:36: error: unknown repo "home-locl"
failed: 3 errors
```

`--allow-missing-env` turns unset variables into warnings, to check a config on a machine without its secrets.

## Secrets and `${VAR}`

Secrets do not belong in the YAML. Values take them from the daemon's environment:

- `${VAR}` is the value of `VAR`; an unset variable is an error.
- `${VAR:-default}` uses `default` when `VAR` is unset or empty.
- `$$` is a literal `$`.

Variables are expanded in values, not in keys. Files the backends need (ssh keys, service account JSON,
certificates) are referenced by their paths.

## YAML pitfalls

- **Globs that start with `*`** must be quoted: an unquoted `**/node_modules` is a YAML alias. rescade reports it
  with a hint instead of a puzzling error.
- **`${VAR}` inside `{}` or `[]`** must be quoted: `{ password: "${PW}" }`.
- **`true`, `123`** in a `command` list are a boolean and a number, not strings; quote them: `["--retries", "3"]`.

## Repos

A repo is a restic repository:

```yaml
repos:
  system-local:
    path: /mnt/backups/system
    password: ${SYSTEM_LOCAL_PASSWORD}
    retention: { hourly: 24, daily: 7, weekly: 4, monthly: 12, yearly: 2 }

  system-offsite:
    path: sftp:backup.example.lan:backups/system
    password: ${SYSTEM_OFFSITE_PASSWORD}
    from: system-local
    retention: { daily: 30, weekly: 12, monthly: 24 }
```

- **`path`** is the repository as restic takes it (`RESTIC_REPOSITORY`): a directory, `sftp:...`, `rest:...`,
  `s3:...` and so on. Repos are listed explicitly, and their names need not match their paths.
- **`password`** is the repository password, from the environment.
- **`retention`** is what the `retain` step keeps, as `restic forget --keep-*`: `last`, `hourly`, `daily`, `weekly`,
  `monthly`, `yearly` counts and `within` (`"2y6m"`). A repo used in a `retain` step must have one.
- **`from`** names the repo this one is created from. When rescade initializes it, it runs
  `restic init --from-repo <from> --copy-chunker-params`, so `copy` between the two deduplicates. Before every
  `copy` rescade compares the chunker parameters of both repos and warns when they differ.
- **`env`** and **`options`** carry what a backend needs: keys and tokens as environment variables of restic, backend
  options as `-o key=value`. See [restic backends](./backends).
- **`group`** puts the repo under a collapsible heading in the web interface.

There is no `init` command: before each step rescade checks the repo (`restic cat config`) and creates it if it does
not exist. An unreachable repo is never initialized.

## Sources

A source is what to back up:

```yaml
sources:
  projects:
    type: files
    include: [/home/user/projects]
    exclude:
      - "**/venv"
      - "**/node_modules"
    tags: [projects]
    one-file-system: true
    exclude-caches: true
```

`include` are the paths, `exclude` the patterns of `restic backup --exclude`, `tags` the tags of the snapshots;
`one-file-system` and `exclude-caches` are restic's flags of the same names. One source can be backed up into
several repos. `type` is the kind of source: `files` (the default, so it can be left out) or `postgres`, a
PostgreSQL server dumped over the network (see [PostgreSQL databases](./postgres)).

Every snapshot gets two tags from rescade: `source:<name>` and `type:<type>`. `retain` groups snapshots by the first
one, and restore reads both. Your own `tags` must not start with `source:` or `type:`.

## Cascades

A cascade is a list of steps and when to run them:

```yaml
cascades:
  system:
    description: System files, copied off-site
    group: backups
    schedule: "0 */4 * * *"
    timezone: Europe/Berlin
    on-busy: skip
    steps:
      - run:
          command: [/usr/local/bin/dump-databases.sh]
          timeout: 10m
      - backup: { source: system, repo: system-local }
      - retain: { repo: system-local }
      - check: { repo: system-local, read-data-subset: 5% }
      - copy: { from: system-local, to: system-offsite }
      - retain: { repo: system-offsite }
```

- **`schedule`** is a cron expression or a list of them. Five fields (minute, hour, day of month, month, day of
  week), or six with seconds first. Without a schedule the cascade runs only by hand. Expressions that fire at the
  same moment start one run. Times missed while the daemon was down are not caught up.
- **`timezone`** is the time zone of the schedule (`Europe/Berlin`); by default the daemon's.
- **`on-busy`** says what to do when a step finds its repo busy with another run: `skip` (the default) skips the
  rest of the run, `wait` waits for the repo, for up to **`wait-timeout`** per step if one is set.
  See [How runs behave](./runs#busy-repos).
- **`description`** is shown on the cascade's card in the web interface, **`group`** puts it under a heading.

### Steps

Each step has exactly one action and an optional `name`, shown in runs and logs.

| Step | restic command | Repos it holds |
| --- | --- | --- |
| `backup: { source, repo, tags? }` | `restic backup` of the source into the repo; `tags` are added to the source's own | `repo` |
| `retain: { repo }` | `restic forget` by the repo's `retention`, without `--prune`, for each source on its own (see below) | `repo` |
| `prune: { repo, max-unused? }` | `restic prune` | `repo` |
| `check: { repo, read-data-subset? }` | `restic check`, optionally reading part of the data (`5%`, `1/10`) | `repo` |
| `copy: { from, to }` | `restic copy` of all snapshots of `from` into `to` | both |
| `run: { command, ... }` | any program | the repos in `lock` |

`retain` applies the policy to each source on its own: `restic forget --tag source:<name> --group-by host`, once
for every source that has snapshots in the repo, including sources no longer in the config. A source keeps one
history when its paths or other tags change (a database added to a postgres source, an extra tag on a step).
Snapshots without a `source:` tag (made before rescade tagged them, or by hand) are kept as before, grouped by host
and paths: rescade asks `restic forget --dry-run` what the policy removes and forgets only the untagged snapshots of
that. Old untagged snapshots with the same paths as new tagged ones of a `files` source expire as the new ones come.

`prune` takes an exclusive lock on the repo, and on a large repo it takes long. Putting it into a cascade of its own
with `on-busy: wait` keeps it from blocking the frequent backups:

```yaml
  maintenance:
    schedule: "0 4 * * 0"
    on-busy: wait
    wait-timeout: 6h
    steps:
      - prune: { repo: system-local }
      - prune: { repo: system-offsite }
```

### The `run` step

```yaml
      - name: Dump databases
        run:
          command: [pg_dumpall, --file, /var/backups/pg.sql]
          env: { PGHOST: /run/postgresql }
          cwd: /var/backups
          timeout: 30m
          lock: [system-local]
```

- **`command`** is a list: the program and its arguments, run without a shell. With **`shell: true`** it is a single
  string run by `/bin/sh -c`.
- **`env`** is the whole environment of the program: nothing of the daemon's environment is passed on, so secrets of
  the daemon do not leak into scripts. Without `PATH` the program is looked up in the system's default path.
- **`timeout`** stops the program (SIGTERM, then SIGKILL); 1 hour by default.
- **`lock`** names repos the step holds while it runs, as if it were a restic step on them. Use it for scripts that
  run restic themselves.

A non-zero exit code fails the step.

## Notifications

```yaml
notifications:
  ops:
    url: ${NOTIFY_URL}
    events: [failed, interrupted, recovered]
    cascades: [system]
```

See [Notifications](./notifications).

## Applying changes

The daemon reads the config at start and again on SIGHUP, `rescade reload`, `POST /api/reload` or Reload config in
the web interface. A config with errors is reported (in the log, the status, the web interface and, if configured,
a notification) and the old one stays in use. Runs in progress finish with the config they started with.

A complete example with several cascades, off-site copies on every backend and notifications is in
[examples/config](https://github.com/artss/rescade/tree/main/examples/config).
