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

## Restoring

Without more, a restore puts the dumps into the daemon's restore directory as files, like any snapshot
([Restoring](./restore)). With `--to-source` (the daemon needs `--restore-to-source`) they are loaded into the
source's server:

```sh
rescade restore db-local latest --to-source firefly-db --yes                     # every dump of the snapshot
rescade restore db-local latest --to-source wiki-db --yes /wiki-db/wiki.sql      # one of them
```

Each dump goes from `restic dump` straight into `psql`, one after another, nothing on disk:

- **A database** (`<db>.sql`) is loaded into the database of that name, in one transaction that stops at the first
  error: it is all there or none of it. The database must exist (create it first: the dump does not), be one of the
  source's `databases` (or the source is `all`), and hold no tables, views or sequences, unless
  `--allow-non-empty`. The dump drops and creates its own objects; others in the database are left alone. When
  restic cannot read the dump to the end, psql is stopped before it commits.
- **The whole cluster** (`all.sql`) needs a source of `databases: all` and a superuser login, and is loaded into
  the database `postgres` without one transaction (it creates databases). A cluster that has databases besides
  `postgres` needs `--allow-non-empty`. Loading it as a superuser always fails to drop and to create that same login;
  rescade expects those two errors, any other makes the restore a warning, with the first one as its reason.
- The snapshot may be of another `postgres` source: a production database can be loaded into a staging server.

Every check is made before the first dump is loaded. Restoring several databases stops at the first that fails;
the log says how many were loaded before it.

## Old servers

A dump is written by the client in the image, so it is meant for a server of its version or older, back to the
dumped one. Servers before PostgreSQL 17 and 15 have these limits (tested on 10):

- Every dump starts with `SET transaction_timeout = 0;`, a setting servers before 17 do not know. rescade leaves
  the line out when it loads a dump into such a server. By hand: `sed '/^SET transaction_timeout = 0;$/d'`.
- The dump of the whole cluster (`databases: all`) creates each database with `LOCALE_PROVIDER = libc LOCALE = ...`,
  which servers before 15 do not take: loaded into one, the dump drops `template1`, fails to create it again and
  stops at connecting to it, leaving the server without `template1`. rescade refuses to load it there. Load such
  a dump into PostgreSQL 15 or newer (an upgrade), and back up the databases of an older server by name,
  `databases: [a, b]`: those dumps load back into it.
- Before 15 the schema `public` belonged to `postgres`, and a dump says so (`ALTER SCHEMA public OWNER TO
  postgres`); since 15 it belongs to the database's owner, who may not give it away. Moving a database from an
  older server to 15 or newer therefore needs a superuser login on the target source: as the database's owner the
  load fails with `must be able to SET ROLE "postgres"`. The tables keep their owners either way.

## Checks before the first run

The daemon makes the same check for every postgres source when it starts. A source that answers but cannot be
backed up (a wrong password, a missing database, a server newer than the client) stops the start; one that does not
answer is a warning, and its backups fail until it is back. `rescade validate --online` makes the check by hand.
