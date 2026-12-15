# Daemon settings

`rescaded` takes its settings from flags and environment variables, never from the YAML config. A flag overrides
its variable. The Docker image sets the ones marked "image".

## Flags and variables

| Flag | Variable | Default | |
| --- | --- | --- | --- |
| `--addr <host:port>` | `RESCADE_ADDR` | `127.0.0.1:8765` (image: `0.0.0.0:8765`) | where the API and the web interface listen |
| `--config-dir <path>` | `RESCADE_CONFIG_DIR` | `./config` (image: `/etc/rescade/config`) | a directory of `*.yaml` files, or a single file |
| `--config-edit` | `RESCADE_CONFIG_EDIT=1` | off | let the web interface read and change the config files ([why it is off](../guide/web-ui#editing-the-config)) |
| `--data-dir <path>` | `RESCADE_DATA_DIR` | `/var/lib/rescade` | the history database `rescade.db` |
| `--restore-dir <path>` | `RESCADE_RESTORE_DIR` | unset: restore is off | where snapshots are [restored](../guide/restore) to; created if missing |
| `--restore-to-source` | `RESCADE_RESTORE_TO_SOURCE=1` | off | let restore put snapshots back into their sources, over their files and databases ([restore](../guide/restore#restoring-into-the-source)) |
| `--token-file <path>` | `RESCADE_TOKEN_FILE` | `/etc/rescade/token` (image: `/run/secrets/rescade_token`) | the API token |
| | `RESCADE_TOKEN` | | the API token itself, instead of a file |
| `--restic <path>` | `RESCADE_RESTIC` | `restic` from `PATH` | the restic binary |
| `--pg-bin-dir <path>` | `RESCADE_PG_BIN_DIR` | `PATH` | the directory of `psql`, `pg_dump` and `pg_dumpall`, for postgres sources |
| `--shoutrrr <path>` | `RESCADE_SHOUTRRR` | `shoutrrr` from `PATH` | the shoutrrr binary, for [notifications](../guide/notifications) |
| `--log-level <level>` | `RESCADE_LOG_LEVEL` | `info` | `trace`, `debug`, `info`, `warn`, `error` |
| | `RESCADE_REPO_CHECK_TIMEOUT` | `2m` | how long to wait for a repo to answer `restic cat config`, and for a source's check |
| | `RESCADE_HISTORY_RETENTION` | `180d` | how long to keep finished runs; `0` = forever |
| | `RESCADE_LOG_RETENTION` | `30d` | how long to keep the log lines of finished runs; `0` = as long as the run |
| | `RESCADE_ALLOWED_HOSTS` | unset: any | `Host` header values to accept, comma-separated |
| | `RESCADE_CORS_ORIGINS` | none | origins allowed to call the API from a browser, comma-separated |
| | `RESCADE_PUBLIC_URL` | unset: no links | the web interface as people open it (`https://backup.example.com`), for links in notifications |

Durations are a number and a unit: `30s`, `5m`, `2h`, `90d`. The latest run of each cascade is never deleted by the
retention settings.

restic itself gets the daemon's environment (minus `RESTIC_REPOSITORY*` and `RESTIC_PASSWORD*`, which rescade sets
per repo) with the repo's `env` on top. In the image `RESTIC_CACHE_DIR=/var/lib/rescade/cache`, so restic's cache
lives in the data volume.

## The token

The API token is required; the daemon does not start without one and does not make one up. Create it with

```sh
(umask 077; openssl rand -hex 32 > /etc/rescade/token)
```

The daemon warns when the token file is readable by others. The same token is given to the CLI and typed into the
web interface.

## `RESCADE_ALLOWED_HOSTS`

Without it, any `Host` is accepted: data and control need the token anyway. With it, requests with a `Host` header
not in the list get 403:

- `host:port` is accepted only on that port;
- `host` on any port, and without a port (a reverse proxy on 80/443).

`localhost`, `127.0.0.1`, `[::1]` and the host of `RESCADE_ADDR` with the daemon's port are always accepted.

## Signals

| Signal | Effect |
| --- | --- |
| `SIGHUP` | reread the config; a broken one is reported and the old one kept |
| `SIGTERM`, `SIGINT` | stop: no new runs, runs in progress are cancelled and end as `interrupted`; a second signal exits at once |

## At start

The daemon reads the config and checks every repo (`restic cat config`), initializing the ones that do not exist.
It refuses to start on errors in the config and on a reachable repo it cannot use (a wrong password, a failed init);
unreachable repos only show up in the repo state. It also checks the version of restic and warns about one older
than 0.17. Runs left `running` or `queued` by a crash are marked `interrupted`.

The daemon logs JSON lines to stdout.
