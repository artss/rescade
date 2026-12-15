# Restoring

rescade browses snapshots and restores them into a directory set on the daemon. Putting them back into their source
(files in place, databases into their server) is off unless the daemon allows it, and then only from the CLI; see
[Restoring into the source](#restoring-into-the-source).

## Enabling it

Restoring is off until the daemon has a restore directory: `--restore-dir` or `RESCADE_RESTORE_DIR`. Neither the
CLI nor the web interface can choose another one. The directory is created if missing (mode 700: restored files
are often secrets); an existing one may already hold files.

In Docker, mount a writable directory and point the variable at it:

```yaml
    environment:
      RESCADE_RESTORE_DIR: /restore
    volumes:
      - /srv/restore:/restore
```

## Browsing snapshots

```sh
rescade snapshots system-local          # newest first
rescade ls system-local c8b33f97 /etc   # one directory of a snapshot
```

In the web interface, open a repo on the Repos page: it shows the repo's state and its snapshots, and a snapshot
opens as a tree that loads each directory when you expand it. A snapshot made by a `backup` step is also linked
from its run.

Browsing does not wait for the repo's mutex, so it works during a long backup. Against the exclusive lock of a
running `prune` it retries for 10 seconds, then gives up.

## Restoring

```sh
rescade restore system-local c8b33f97                       # the whole snapshot
rescade restore system-local c8b33f97 /etc/samba /root/.ssh # only these paths, with everything under them
rescade restore system-local latest --source system         # the newest snapshot of source system
```

`latest` is the newest snapshot of the repo, or of the source named by `--source`. A repo that holds snapshots of
several sources needs the source named. With an id, `--source` makes sure the snapshot is of that source.

In the web interface, tick files and directories in the snapshot tree and press Restore.

The files go to `<restore dir>/<short id>/<full path in the snapshot>`:
`/srv/restore/c8b33f97/etc/samba/smb.conf`. Restoring the same snapshot again uses the same directory: restic adds
what is missing and overwrites what differs, and deletes nothing.

A restore is a run like a cascade's: it has a log, can be cancelled, and is kept in the history. It holds the repo's
mutex, so it waits for a running backup or prune, and they wait for it. A path that is not in the snapshot fails the
restore instead of restoring nothing.

## Restoring into the source

`--to-source <name>` puts a snapshot back where the source is, over what is there now. It is off unless the daemon
runs with `--restore-to-source` (`RESCADE_RESTORE_TO_SOURCE=1`): with it anyone with the token can overwrite the
files and databases of the sources. The CLI also wants `--yes`:

```sh
rescade restore home-local latest --to-source home --yes                   # the newest snapshot of home
rescade restore db-local 3f1a2b4c --to-source firefly-db --yes --allow-non-empty
```

- The snapshot must be of the source's type (`type:` tag; a snapshot without one is `files`). It may be of
  another source of that type, for example a production database loaded into a staging server.
- **Files** go to their own paths (`restic restore --target /`), only those within the source's `include` paths
  (and the paths given). The daemon must be able to write there: sources mounted read-only into the container
  cannot be restored into.
- **Databases**: each dump of the snapshot is loaded into its database on the source's server, see
  [PostgreSQL databases](./postgres#restoring).
- A target that holds anything (a file or a non-empty directory, a database with tables) is refused unless
  `--allow-non-empty` is given; the check comes before anything is written.

## Snapshots made in Docker

With sources mounted under `/host`, the snapshots hold `/host/...` paths, and so do the restored files:
`/srv/restore/c8b33f97/host/home/user/notes.txt`. To restore straight into place on the host with restic itself,
strip the prefix:

```sh
restic -r /mnt/backups/home restore c8b33f97:/host/home --target /home
```

## Who can see what

Anyone with the API token can see the names, sizes and times of files in the backups and restore them into the
restore directory, and with `--restore-to-source` into the sources. The API never returns the contents of files.
