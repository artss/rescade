# Command line

`rescade` is the client of the daemon. Two commands work without it: `validate` and `run --local`.

## Without the daemon

```sh
rescade validate [--config-dir <path>] [--allow-missing-env] [--online] [--pg-bin-dir <path>] [--json]
rescade run --local <cascade> [--config-dir <path>] [--restic <path>] [--pg-bin-dir <path>]
```

- **`validate`** checks a config and prints every error and warning as `file:line:column`. `--allow-missing-env`
  reports unset `${VAR}` as warnings, to check a config without its secrets. `validate` does not go to the network
  unless asked: `--online` also connects to the sources that can be checked (postgres: the login, the databases,
  the server version against the bundled `pg_dump`). A source that answers but cannot be backed up is an error, one
  that does not answer a warning; both are reported at the source's place in the config. `--online` cannot go with
  `--allow-missing-env`.
- **`run --local`** runs one cascade in the foreground, without the daemon: for debugging and for emergencies. It
  does not write the daemon's history and does not know about the daemon's runs, so do not run it on repos the
  daemon is working on. The first Ctrl+C stops the current step (SIGTERM, then SIGKILL), the second exits at once.

`--config-dir` defaults to `$RESCADE_CONFIG_DIR`, then `./config`; `--restic` to `$RESCADE_RESTIC`, then `restic`;
`--pg-bin-dir` (the directory of `psql`, `pg_dump` and `pg_dumpall`) to `$RESCADE_PG_BIN_DIR`, then `PATH`.
`$RESCADE_REPO_CHECK_TIMEOUT` limits the checks of repos and sources, as in the daemon.

## Through the daemon

| Command | |
| --- | --- |
| `rescade status` | the daemon, its config, cascades with their last and next runs |
| `rescade run <cascade> [--detach]` | start a cascade and follow its log; Ctrl+C cancels the run |
| `rescade rerun <run> [--detach]` | run the cascade of a failed run again from its failed step |
| `rescade cancel <run>` | cancel a run |
| `rescade runs [--cascade <name>] [--limit <n>] [--before <id>]` | the history, newest first |
| `rescade show <run>` | a run and its steps |
| `rescade log <run> [--step <n>]` | the log of a run (steps count from 1) |
| `rescade repos` | repo state and which runs hold them |
| `rescade snapshots <repo>` | snapshots of a repo, newest first |
| `rescade ls <repo> <snapshot> [path]` | what is in a directory of a snapshot (default `/`) |
| `rescade restore <repo> <snapshot\|latest> [path...] [--source <name>] [--detach]` | restore the snapshot, or only these paths, into `<restore dir>/<short id>/` |
| `rescade restore <repo> <snapshot\|latest> [path...] --to-source <name> --yes [--allow-non-empty]` | restore into the source itself: files in place, databases into its server ([how](../guide/restore#restoring-into-the-source)) |
| `rescade reload` | make the daemon reread its config, as SIGHUP does |
| `rescade notify-test <name>` | send a test message through a notification |

`--detach` only starts the run and prints its id. For `restore`: `--source` names the source the snapshot must be
of (and whose newest snapshot `latest` is), `--to-source` the source to restore into (`latest` is then its newest
snapshot unless `--source` says otherwise), `--yes` confirms that, and `--allow-non-empty` lets it overwrite files or
databases that hold something.

## Options

| Option | |
| --- | --- |
| `--url <url>` | the daemon; default `$RESCADE_URL`, then `http://127.0.0.1:8765` |
| `--token-file <path>` | the API token; default `$RESCADE_TOKEN`, `$RESCADE_TOKEN_FILE`, then `~/.config/rescade/token` |
| `--json` | machine-readable output |
| `-h`, `--help` | help |
| `-V`, `--version` | the version of rescade |

`rescade status` warns when the versions of the CLI and the daemon differ.

## Exit codes

| Command | Codes |
| --- | --- |
| `validate` | 0 valid, 1 errors in the config (with `--online` also: a source failed its check), 2 bad usage |
| `run` | 0 success, 3 warning, 1 failed, interrupted or config errors, 130 cancelled, 75 skipped (repos busy or the cascade already running), 2 bad usage |
| `rerun` | as `run`; 1 also when the run cannot be rerun |
| `restore` | 0 success, 3 warning, 1 failed or interrupted, 130 cancelled, 2 bad usage |
| `reload` | 0 reloaded, 1 errors in the new config (the daemon keeps the old one) or no connection |
| the others | 0 done, 1 error from the daemon or no connection, 2 bad usage |
