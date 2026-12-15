# PostgreSQL databases

A `postgres` source dumps databases over the network with the PostgreSQL client programs (`psql`, `pg_dump`,
`pg_dumpall`) and backs the dumps up into a restic repo. The Docker image ships the client of PostgreSQL 19; elsewhere
put them in `PATH` or point `--pg-bin-dir` / `RESCADE_PG_BIN_DIR` at their directory. The client must be at least as
new as the server: `pg_dump` dumps older servers (tested down to PostgreSQL 10), never newer ones.

```yaml
sources:
  firefly-db:
    type: postgres
    host: firefly-db            # required
    port: 5432                  # default 5432
    user: firefly               # required
    password: ${FIREFLY_DB_PASSWORD}
    databases: [firefly]        # a list of names, or "all" for the whole cluster
    sslmode: require            # optional, passed on as PGSSLMODE

cascades:
  firefly:
    schedule: "30 2 * * *"
    steps:
      - backup: { source: firefly-db, repo: local }
      - retain: { repo: local }
```

The password goes to the client programs in `PGPASSWORD`, never on the command line, and they always run with
`--no-password`, so a missing or wrong password fails at once instead of waiting for a prompt. Variables of the
daemon's environment that pick a server or a login (`PGHOST`, `PGUSER`, `PGPASSWORD`, `PGSERVICE` and the like) are
not passed on; others, such as `PGSSLROOTCERT`, are. `PGCONNECT_TIMEOUT` is 10 seconds unless set.

## What a backup does

One run of a `backup` step is one restic snapshot, with the tags `source:<name>` and `type:postgres`. The dumps are
plain SQL, uncompressed (restic deduplicates and compresses them itself), and drop each object before creating it
(`--clean --if-exists`), so they can be restored over an existing database.

| `databases` | In the snapshot | How |
| --- | --- | --- |
| one name | `/<source>/<db>.sql` | `pg_dump` writes straight into `restic backup --stdin-from-command`, nothing on disk |
| `all` | `/<source>/all.sql` | the same with `pg_dumpall` (roles, tablespaces and every database; needs a superuser) |
| several names | `/<source>/<db>.sql` for each | each `pg_dump` into `<data dir>/staging/<repo>/<source>/`, then one `restic backup` of that directory |

The staging directory is removed after the backup, also when it fails or is cancelled, and the daemon clears it when
it starts. Its path stays the same between runs, so restic finds the previous snapshot as the parent. The databases
are dumped one after another: each dump is consistent in itself, not with the others.

When a dump fails, restic saves no snapshot and the step fails with the dump program's error; its whole stderr is in
the step's log. Cancelling the run stops both restic and the dump.

Before dumping, rescade connects with `psql` and checks the login, that the databases exist and that the server is not
newer than the client (`pg_dump` refuses to dump a newer server): "server 19, bundled pg_dump 18" means the image
needs an update. Backups need restic 0.19 or newer; the daemon and `run --local` warn about an older one.

## Old servers

A dump is written by the client in the image, so it is meant to be loaded into a server of its version or older back
to the dumped one, with two limits for servers before PostgreSQL 17 and 15:

- Every dump starts with `SET transaction_timeout = 0;`, a setting servers before 17 do not know. Loaded with `psql`
  as it is, that line is an error and the rest goes on; with `-v ON_ERROR_STOP=1` the load stops there. Remove it
  first: `sed '/^SET transaction_timeout = 0;$/d'`.
- The dump of the whole cluster (`databases: all`) creates each database with `LOCALE_PROVIDER = libc LOCALE = ...`,
  which servers before 15 do not take: loaded into one, the dump drops `template1`, fails to create it again and
  stops at connecting to it, leaving the server without `template1`. Load such a dump into PostgreSQL 15 or newer (an
  upgrade), and back up the databases of an older server by name, `databases: [a, b]`: those dumps load back into it.

## Checks before the first run

The daemon makes the same check for every postgres source when it starts. A source that answers but cannot be
backed up (a wrong password, a missing database, a server newer than the client) stops the start; one that does not
answer is a warning, and its backups fail until it is back. `rescade validate --online` makes the check by hand.
