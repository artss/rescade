# Introduction

rescade runs [restic](https://restic.net) commands in **cascades**: ordered lists of steps such as "back up `/etc`
into the local repo, forget old snapshots, copy the new ones off-site". Cascades run on cron schedules or by hand.
Everything is described in YAML files, and a small daemon runs it all, keeps the history in SQLite and serves
an HTTP API and a web interface.

## The parts

- **`rescaded`** is the daemon. It owns the schedule, runs the cascades, keeps the history and the logs, and serves
  the API and the web interface. Its settings come from flags and environment variables; the backup
  configuration comes from YAML files.
- **`rescade`** is the command line client. It starts and cancels runs, shows their state and logs, browses
  snapshots and restores them, all through the daemon. Two commands work without the daemon:
  `rescade validate` checks a config, and `rescade run --local` runs a cascade in the foreground.
- **The web interface** is served by the daemon on its own address. It shows cascades, runs with live logs,
  repos, snapshots, and can restore files and (optionally) edit the config.

The [Docker image](./install#docker) holds all of them together with restic and shoutrrr.

## The config in one look

```yaml
repos:
  home-local:
    path: /mnt/backups/home
    password: ${HOME_LOCAL_PASSWORD}
    retention: { daily: 14, weekly: 8, monthly: 12 }
  home-offsite:
    path: sftp:backup.example.lan:backups/home
    password: ${HOME_OFFSITE_PASSWORD}
    from: home-local

sources:
  home:
    include: [/home]
    exclude: ["**/node_modules", "/home/*/.cache"]

cascades:
  home:
    schedule: "0 */6 * * *"
    steps:
      - backup: { source: home, repo: home-local }
      - retain: { repo: home-local }
      - copy: { from: home-local, to: home-offsite }
```

- **Repos** are restic repositories: where they are, the password (from the environment), what to keep.
- **Sources** say what to back up: paths, excludes, tags, or a PostgreSQL server.
- **Cascades** are the steps and when to run them.
- **Notifications** (optional) say whom to tell when something goes wrong.

[Configuration](./configuration) explains each of them, the [config reference](../reference/config) lists every key.

## What rescade does for you

- Checks each repo before a step and initializes the ones that do not exist yet (a repo with `from` is created
  with the chunker parameters of its source, so copies between them deduplicate).
- Runs steps on different repos in parallel, and never two restic commands of its own on one repo at once.
- Stops a cascade at the first failing step and records why: the exit code and the end of restic's output.
- Keeps the history of runs with their logs for as long as you tell it to.
- Shows stale restic locks, unreachable repos and wrong passwords in the repo state.
- Sends notifications when a cascade fails and when it works again.

## Requirements

- restic 0.17 or newer. Older versions do not report a missing repo or a wrong password with their own exit codes,
  and rescade warns about them. PostgreSQL sources need restic 0.19 and the PostgreSQL client programs; the image
  has both.
- Node.js 26 or newer, unless you use the Docker image.
- Linux. macOS works for development; Windows is not supported.
