---
outline: [2, 3]
---

# Config reference

<!-- Generated from the config schema by scripts/config-reference.ts; do not edit by hand. -->

Every key a config file may hold. A key not listed here is an error. The [configuration guide](../guide/configuration)
explains how the pieces fit together; [examples/config](https://github.com/artss/rescade/tree/main/examples/config)
is a complete example.

A config file has up to four sections: `repos`, `sources`, `cascades` and `notifications`. Each is a mapping
from names to entries; the entries of all files are merged by name, and the same name in two files is an error.
Names start with a letter or a digit and hold letters, digits, `.`, `_` and `-`.

Any value can use `${VAR}` or `${VAR:-default}` to take it from the daemon's environment; `$$` is a literal `$`.

### Durations

Durations are a number and a unit: `250ms`, `30s`, `10m`, `2h`, `1d`.

## repos

restic repositories by name.

### `repos.<name>`

A restic repository.

| Key | Type | Required | Description |
| --- | --- | --- | --- |
| `group` | string |  | Heading the repo is shown under in the web UI. |
| `path` | string | yes | Where the repository is, as restic takes it: `/mnt/backup`, `sftp:host:/dir`, `s3:...`, `rest:...`. |
| `password` | string | yes | The repository password; give it as `${VAR}` from the daemon's environment. |
| `from` | repo name |  | Repo this one is made from: init copies its chunker parameters, so copy between them deduplicates. |
| `retention` | mapping, see [`repos.<name>.retention`](#repos-name-retention) |  | What retain keeps (restic forget --keep-*); at least one field. |
| `env` | mapping of strings |  | Environment for restic on this repo: backend keys and tokens, values as `${VAR}`. |
| `options` | mapping of strings |  | Backend options, passed as -o key=value. |

### `repos.<name>.retention`

What retain keeps (restic forget --keep-*); at least one field.

| Key | Type | Required | Description |
| --- | --- | --- | --- |
| `last` | integer ≥ 0 |  | Keep the last N snapshots. |
| `hourly` | integer ≥ 0 |  | Keep the last N hourly snapshots. |
| `daily` | integer ≥ 0 |  | Keep the last N daily snapshots. |
| `weekly` | integer ≥ 0 |  | Keep the last N weekly snapshots. |
| `monthly` | integer ≥ 0 |  | Keep the last N monthly snapshots. |
| `yearly` | integer ≥ 0 |  | Keep the last N yearly snapshots. |
| `within` | string |  | Keep all snapshots within this time of the latest, e.g. `2y6m`, `30d`. |

## sources

What to back up, by name.

A backup source.

### `sources.<name>, type: files`

Files and directories on disk; the default type, so `type` may be left out.

| Key | Type | Required | Description |
| --- | --- | --- | --- |
| `type` | `files` |  | Kind of source: files (the default) or postgres. |
| `include` | list of strings | yes | Paths to back up. |
| `exclude` | list of strings |  | Patterns to leave out (restic --exclude); quote globs such as `**/.cache`. |
| `tags` | list of strings |  | Tags of the snapshots. |
| `one-file-system` | boolean |  | Do not cross file system boundaries. |
| `exclude-caches` | boolean |  | Leave out directories with a CACHEDIR.TAG. |

### `sources.<name>, type: postgres`

A PostgreSQL server reached over the network: each run dumps the databases in plain SQL (pg_dump, or pg_dumpall for `all`) into one snapshot. The password goes to the client programs as `PGPASSWORD`, never as an argument.

| Key | Type | Required | Description |
| --- | --- | --- | --- |
| `type` | `postgres` | yes | Kind of source: files (the default) or postgres. |
| `host` | string | yes | PostgreSQL server to connect to over the network. |
| `port` | integer or string |  | Port of the server (default 5432). |
| `user` | string | yes | Login of the dumps. |
| `password` | string |  | Password of the login; give it as `${VAR}` from the daemon's environment (passed as PGPASSWORD). |
| `databases` | `all` or list of strings | yes | Databases to dump with pg_dump, or `all` for the whole cluster with pg_dumpall. |
| `sslmode` | one of `disable`, `allow`, `prefer`, `require`, `verify-ca`, `verify-full` |  | libpq sslmode (PGSSLMODE). |
| `tags` | list of strings |  | Tags of the snapshots. |

## cascades

Steps run in order, on a schedule or by hand.

### `cascades.<name>`

A cascade.

| Key | Type | Required | Description |
| --- | --- | --- | --- |
| `group` | string |  | Heading the cascade is shown under in the web UI. |
| `description` | string |  | Shown on the cascade's card. |
| `schedule` | string or list of strings |  | A cron expression such as `0 3 * * *`, or a list of them; none = only by hand. |
| `timezone` | string |  | Time zone of the schedule, e.g. `Europe/Berlin`; default: the daemon's. |
| `on-busy` | `wait` or `skip` |  | When a step's repo is busy: skip the run (default) or wait for the repo. |
| `wait-timeout` | [duration](#durations) |  | With on-busy: wait, how long each step waits, e.g. `30m`; none = no limit. |
| `steps` | list of [steps](#steps) | yes | The steps; the first that fails stops the cascade. |

## Steps

Each step is a mapping with exactly one action key (`backup`, `retain`, `prune`, `check`, `copy`
or `run`) and an optional `name`:

```yaml
steps:
  - backup: { source: home, repo: home-local }
  - name: Dump databases
    run:
      command: [/usr/local/bin/dump-databases.sh]
```

| Key | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | string | | Name of the step in runs and logs. |

### `backup`

restic backup of a source into a repo.

| Key | Type | Required | Description |
| --- | --- | --- | --- |
| `source` | source name | yes | The source to back up. |
| `repo` | repo name | yes | The repo to back up into. |
| `tags` | list of strings |  | Tags added to the source's own. |

### `retain`

restic forget by the repo's retention, without pruning.

| Key | Type | Required | Description |
| --- | --- | --- | --- |
| `repo` | repo name | yes | The repo to forget snapshots in. |

### `prune`

restic prune: remove data no snapshot uses.

| Key | Type | Required | Description |
| --- | --- | --- | --- |
| `repo` | repo name | yes | The repo to prune. |
| `max-unused` | string |  | restic --max-unused, e.g. `5%`. |

### `check`

restic check.

| Key | Type | Required | Description |
| --- | --- | --- | --- |
| `repo` | repo name | yes | The repo to check. |
| `read-data-subset` | string |  | Also read this part of the data, e.g. `1/10` or `5%`. |

### `copy`

restic copy of snapshots from one repo to another.

| Key | Type | Required | Description |
| --- | --- | --- | --- |
| `from` | repo name | yes | The repo to copy from. |
| `to` | repo name | yes | The repo to copy to. |

### `run`

Run a program.

| Key | Type | Required | Description |
| --- | --- | --- | --- |
| `command` | list of strings or string | yes | The program and its arguments as a list; a single string with shell: true. |
| `shell` | boolean |  | Run command through /bin/sh -c. |
| `env` | mapping of strings |  | The program's environment; nothing of the daemon's is passed on. |
| `cwd` | string |  | Working directory. |
| `timeout` | [duration](#durations) |  | Stop the program after this long, e.g. `30m` (default 1h). |
| `lock` | list of repo names |  | Repos the step holds while it runs, as restic steps do. |

## notifications

Messages about runs and repos through shoutrrr, by name.

### `notifications.<name>`

A notification.

| Key | Type | Required | Description |
| --- | --- | --- | --- |
| `url` | string | yes | shoutrrr URL, e.g. `telegram://TOKEN@telegram?chats=CHAT`; give secrets as `${VAR}`. |
| `events` | list of `failed`, `interrupted`, `warning`, `recovered`, `reload-failed`, `repo-problem`, `skipped`, `cancelled`, `success` |  | What to tell about; default: failed, interrupted, warning, recovered, reload-failed, repo-problem. |
| `cascades` | list of cascade names |  | Only these cascades (and repos they touch); default: all. |
