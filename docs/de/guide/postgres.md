# PostgreSQL-Datenbanken {#postgresql-databases}

Eine `postgres`-Quelle erstellt über das Netzwerk Dumps von Datenbanken mit den PostgreSQL-Client-Programmen (`psql`,
`pg_dump`, `pg_dumpall`) und sichert die Dumps in ein restic-Repo. Das Docker-Image enthält den Client von
PostgreSQL 19; anderswo legen Sie die Programme in `PATH` oder geben ihr Verzeichnis mit `--pg-bin-dir` /
`RESCADE_PG_BIN_DIR` an. Der Client muss mindestens so neu sein wie der Server: `pg_dump` sichert ältere Server
(getestet bis hinunter zu PostgreSQL 10), nie neuere.

```yaml
sources:
  firefly-db:
    type: postgres
    host: firefly-db            # Pflicht
    port: 5432                  # Standard 5432
    user: firefly               # Pflicht
    password: ${FIREFLY_DB_PASSWORD}
    databases: [firefly]        # eine Liste von Namen oder "all" für den ganzen Cluster
    sslmode: require            # optional, wird als PGSSLMODE übergeben

cascades:
  firefly:
    schedule: "30 2 * * *"
    steps:
      - backup: { source: firefly-db, repo: local }
      - retain: { repo: local }
```

Das Passwort erhalten die Client-Programme in `PGPASSWORD`, nie auf der Kommandozeile, und sie laufen immer mit
`--no-password`: Ein fehlendes oder falsches Passwort schlägt also sofort fehl, statt auf eine Eingabe zu warten.
Variablen aus der Umgebung des Daemons, die einen Server oder Login auswählen (`PGHOST`, `PGUSER`, `PGPASSWORD`,
`PGSERVICE` und ähnliche), werden nicht weitergegeben; andere wie `PGSSLROOTCERT` schon. `PGCONNECT_TIMEOUT` beträgt
10 Sekunden, sofern nicht gesetzt.

## Was ein Backup tut {#what-a-backup-does}

Ein Lauf eines `backup`-Schritts ist ein restic-Snapshot mit den Tags `source:<name>` und `type:postgres`. Die Dumps
sind reines SQL, unkomprimiert (restic dedupliziert und komprimiert sie selbst), und löschen jedes Objekt, bevor sie es
anlegen (`--clean --if-exists`), lassen sich also über eine bestehende Datenbank zurückspielen.

| `databases` | Im Snapshot | Wie |
| --- | --- | --- |
| ein Name | `/<source>/<db>.sql` | `pg_dump` schreibt direkt in `restic backup --stdin-from-command`, nichts auf der Festplatte |
| `all` | `/<source>/all.sql` | dasselbe mit `pg_dumpall` (Rollen, Tablespaces und alle Datenbanken; braucht einen Superuser) |
| mehrere Namen | `/<source>/<db>.sql` für jeden | jedes `pg_dump` nach `<data dir>/staging/<repo>/<source>/`, dann ein `restic backup` dieses Verzeichnisses |

Das Staging-Verzeichnis wird nach dem Backup entfernt, auch wenn es fehlschlägt oder abgebrochen wird, und der Daemon
leert es beim Start. Sein Pfad bleibt zwischen den Läufen gleich, restic findet den vorigen Snapshot also als
Eltern-Snapshot. Die Datenbanken werden nacheinander gesichert: Jeder Dump ist in sich konsistent, nicht mit den
anderen.

Schlägt ein Dump fehl, speichert restic keinen Snapshot, und der Schritt schlägt mit dem Fehler des Dump-Programms
fehl; dessen gesamtes stderr steht im Log des Schritts. Ein Abbruch des Laufs stoppt sowohl restic als auch den Dump.

Vor dem Dump verbindet sich rescade mit `psql` und prüft den Login, ob die Datenbanken existieren und ob der Server
nicht neuer ist als der Client (`pg_dump` verweigert den Dump eines neueren Servers): „server 19, bundled pg_dump 18“
bedeutet, dass das Image ein Update braucht. Backups brauchen restic 0.19 oder neuer; Daemon und `run --local` warnen
vor einem älteren.

## Wiederherstellen {#restoring}

Ohne weitere Angaben legt eine Wiederherstellung die Dumps wie bei jedem Snapshot als Dateien in das
Wiederherstellungsverzeichnis des Daemons ([Wiederherstellen](./restore)). Mit `--to-source` (der Daemon braucht
`--restore-to-source`) werden sie in den Server der Quelle geladen:

```sh
rescade restore db-local latest --to-source firefly-db --yes                     # jeder Dump des Snapshots
rescade restore db-local latest --to-source wiki-db --yes /wiki-db/wiki.sql      # einer davon
```

Jeder Dump geht von `restic dump` direkt in `psql`, einer nach dem anderen, nichts auf der Festplatte:

- **Eine Datenbank** (`<db>.sql`) wird in die gleichnamige Datenbank geladen, in einer Transaktion, die beim ersten
  Fehler stoppt: Alles ist da oder nichts. Die Datenbank muss existieren (legen Sie sie vorher an: der Dump tut es
  nicht), zu den `databases` der Quelle gehören (oder die Quelle ist `all`) und darf ohne `--allow-non-empty` keine
  Tabellen, Views oder Sequenzen enthalten. Der Dump löscht und erstellt seine eigenen Objekte; andere in der Datenbank
  bleiben unberührt. Kann restic den Dump nicht zu Ende lesen, wird psql vor dem Commit gestoppt.
- **Der ganze Cluster** (`all.sql`) braucht eine Quelle mit `databases: all` und einen Superuser-Login und wird ohne
  eine einzelne Transaktion in die Datenbank `postgres` geladen (er legt Datenbanken an). Ein Cluster, der außer
  `postgres` Datenbanken hat, braucht `--allow-non-empty`. Als Superuser geladen, scheitert er immer daran, genau
  diesen Login zu löschen und anzulegen; rescade erwartet diese beiden Fehler, jeder andere macht die Wiederherstellung
  zu einer Warnung mit dem ersten davon als Grund.
- Der Snapshot darf von einer anderen `postgres`-Quelle stammen: Eine Produktionsdatenbank lässt sich in einen
  Staging-Server laden.

Alle Prüfungen finden statt, bevor der erste Dump geladen wird. Die Wiederherstellung mehrerer Datenbanken stoppt bei
der ersten, die fehlschlägt; das Log sagt, wie viele vorher geladen wurden.

## Alte Server {#old-servers}

Ein Dump wird vom Client im Image geschrieben und ist daher für einen Server seiner Version oder älter gedacht, bis
zurück zum gesicherten. Server vor PostgreSQL 17 und 15 haben diese Einschränkungen (getestet mit 10):

- Jeder Dump beginnt mit `SET transaction_timeout = 0;`, einer Einstellung, die Server vor 17 nicht kennen. rescade
  lässt die Zeile weg, wenn es einen Dump in einen solchen Server lädt. Von Hand:
  `sed '/^SET transaction_timeout = 0;$/d'`.
- Der Dump des ganzen Clusters (`databases: all`) legt jede Datenbank mit `LOCALE_PROVIDER = libc LOCALE = ...` an, was
  Server vor 15 nicht akzeptieren: In einen solchen geladen, löscht der Dump `template1`, kann es nicht neu anlegen und
  bricht beim Verbinden damit ab, sodass der Server ohne `template1` dasteht. rescade verweigert das Laden dort. Laden
  Sie einen solchen Dump in PostgreSQL 15 oder neuer (ein Upgrade), und sichern Sie die Datenbanken eines älteren
  Servers nach Namen, `databases: [a, b]`: Diese Dumps lassen sich wieder in ihn laden.
- Vor 15 gehörte das Schema `public` dem Benutzer `postgres`, und ein Dump sagt das auch (`ALTER SCHEMA public OWNER
  TO postgres`); seit 15 gehört es dem Besitzer der Datenbank, der es nicht abgeben darf. Eine Datenbank von einem
  älteren Server auf 15 oder neuer zu übertragen braucht daher einen Superuser-Login in der Zielquelle: Als Besitzer
  der Datenbank scheitert das Laden mit `must be able to SET ROLE "postgres"`. Die Tabellen behalten in jedem Fall
  ihre Besitzer.

## Prüfungen vor dem ersten Lauf {#checks-before-the-first-run}

Dieselbe Prüfung macht der Daemon beim Start für jede postgres-Quelle. Eine Quelle, die antwortet, aber nicht gesichert
werden kann (falsches Passwort, fehlende Datenbank, Server neuer als der Client), verhindert den Start; eine, die nicht
antwortet, ist eine Warnung, und ihre Backups schlagen fehl, bis sie wieder da ist. `rescade validate --online` macht
die Prüfung von Hand.
