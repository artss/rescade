---
outline: [2, 3]
---

# Konfigurationsreferenz {#config-reference}

<!-- Generated from the config schema by scripts/config-reference.ts; do not edit by hand. -->

Alle Schlüssel, die eine Konfigurationsdatei enthalten darf. Ein Schlüssel, der hier nicht steht, ist ein Fehler. Wie
die Teile zusammenspielen, erklärt die [Anleitung zur Konfiguration](../guide/configuration); ein vollständiges
Beispiel ist [examples/config](https://github.com/artss/rescade/tree/main/examples/config).

Eine Konfigurationsdatei hat bis zu vier Abschnitte: `repos`, `sources`, `cascades` und `notifications`. Jeder
ist eine Zuordnung von Namen zu Einträgen; die Einträge aller Dateien werden nach Namen zusammengeführt, und derselbe
Name in zwei Dateien ist ein Fehler. Namen beginnen mit einem Buchstaben oder einer Ziffer und bestehen aus
Buchstaben, Ziffern, `.`, `_` und `-`.

Jeder Wert kann mit `${VAR}` oder `${VAR:-default}` aus der Umgebung des Daemons gelesen werden; `$$` steht für
ein wörtliches `$`.

### Zeitdauern {#durations}

Eine Zeitdauer ist eine Zahl mit Einheit: `250ms`, `30s`, `10m`, `2h`, `1d`.

## repos

restic-Repositories nach Namen.

### `repos.<name>`

Ein restic-Repository.

| Schlüssel | Typ | Pflicht | Beschreibung |
| --- | --- | --- | --- |
| `group` | Zeichenkette |  | Überschrift, unter der das Repo in der Weboberfläche erscheint. |
| `path` | Zeichenkette | ja | Wo das Repository liegt, so wie restic es erwartet: `/mnt/backup`, `sftp:host:/dir`, `s3:...`, `rest:...`. |
| `password` | Zeichenkette | ja | Das Passwort des Repositorys; als `${VAR}` aus der Umgebung des Daemons angeben. |
| `from` | Repo-Name |  | Repo, aus dem dieses erstellt wird: init übernimmt seine Chunker-Parameter, damit copy zwischen beiden dedupliziert. |
| `retention` | Zuordnung, siehe [`repos.<name>.retention`](#repos-name-retention) |  | Was retain behält (restic forget --keep-*); mindestens ein Feld. |
| `env` | Zuordnung von Zeichenketten |  | Umgebung für restic bei diesem Repo: Schlüssel und Tokens des Backends, Werte als `${VAR}`. |
| `options` | Zuordnung von Zeichenketten |  | Backend-Optionen, übergeben als -o key=value. |

### `repos.<name>.retention`

Was retain behält (restic forget --keep-*); mindestens ein Feld.

| Schlüssel | Typ | Pflicht | Beschreibung |
| --- | --- | --- | --- |
| `last` | Ganzzahl ≥ 0 |  | Die letzten N Snapshots behalten. |
| `hourly` | Ganzzahl ≥ 0 |  | Je einen Snapshot pro Stunde für die letzten N Stunden mit Snapshots behalten. |
| `daily` | Ganzzahl ≥ 0 |  | Je einen Snapshot pro Tag für die letzten N Tage mit Snapshots behalten. |
| `weekly` | Ganzzahl ≥ 0 |  | Je einen Snapshot pro Woche für die letzten N Wochen mit Snapshots behalten. |
| `monthly` | Ganzzahl ≥ 0 |  | Je einen Snapshot pro Monat für die letzten N Monate mit Snapshots behalten. |
| `yearly` | Ganzzahl ≥ 0 |  | Je einen Snapshot pro Jahr für die letzten N Jahre mit Snapshots behalten. |
| `within` | Zeichenkette |  | Alle Snapshots innerhalb dieser Zeit vor dem neuesten behalten, z. B. `2y6m`, `30d`. |

## sources

Was gesichert wird, nach Namen.

Eine Backup-Quelle.

### `sources.<name>, type: files`

Dateien und Verzeichnisse auf der Festplatte; der Standardtyp, `type` kann also entfallen.

| Schlüssel | Typ | Pflicht | Beschreibung |
| --- | --- | --- | --- |
| `type` | `files` |  | Art der Quelle: files (Standard) oder postgres. |
| `include` | Liste von Zeichenketten | ja | Zu sichernde Pfade. |
| `exclude` | Liste von Zeichenketten |  | Auszulassende Muster (restic --exclude); Globs wie `**/.cache` in Anführungszeichen setzen. |
| `tags` | Liste von Zeichenketten |  | Tags der Snapshots. |
| `one-file-system` | Boolean |  | Dateisystemgrenzen nicht überschreiten. |
| `exclude-caches` | Boolean |  | Verzeichnisse mit einer CACHEDIR.TAG auslassen. |

### `sources.<name>, type: postgres`

Ein PostgreSQL-Server, über das Netzwerk erreicht: Jeder Lauf sichert die Datenbanken als reines SQL (pg_dump, oder pg_dumpall für `all`) in einen Snapshot. Das Passwort erhalten die Client-Programme als `PGPASSWORD`, nie als Argument.

| Schlüssel | Typ | Pflicht | Beschreibung |
| --- | --- | --- | --- |
| `type` | `postgres` | ja | Art der Quelle: files (Standard) oder postgres. |
| `host` | Zeichenkette | ja | PostgreSQL-Server, mit dem über das Netzwerk verbunden wird. |
| `port` | Ganzzahl oder Zeichenkette |  | Port des Servers (Standard 5432). |
| `user` | Zeichenkette | ja | Login, mit dem die Dumps erstellt werden. |
| `password` | Zeichenkette |  | Passwort des Logins; als `${VAR}` aus der Umgebung des Daemons angeben (übergeben als PGPASSWORD). |
| `databases` | `all` oder Liste von Zeichenketten | ja | Datenbanken für pg_dump, oder `all` für den ganzen Cluster mit pg_dumpall. |
| `sslmode` | eins von `disable`, `allow`, `prefer`, `require`, `verify-ca`, `verify-full` |  | sslmode von libpq (PGSSLMODE). |
| `tags` | Liste von Zeichenketten |  | Tags der Snapshots. |

## cascades

Schritte, nacheinander ausgeführt, nach Zeitplan oder von Hand.

### `cascades.<name>`

Eine Kaskade.

| Schlüssel | Typ | Pflicht | Beschreibung |
| --- | --- | --- | --- |
| `group` | Zeichenkette |  | Überschrift, unter der die Kaskade in der Weboberfläche erscheint. |
| `description` | Zeichenkette |  | Wird auf der Karte der Kaskade angezeigt. |
| `schedule` | Zeichenkette oder Liste von Zeichenketten |  | Ein Cron-Ausdruck wie `0 3 * * *` oder eine Liste davon; ohne = nur von Hand. |
| `timezone` | Zeichenkette |  | Zeitzone des Zeitplans, z. B. `Europe/Berlin`; Standard: die des Daemons. |
| `on-busy` | `wait` oder `skip` |  | Wenn das Repo eines Schritts belegt ist: den Lauf überspringen (Standard) oder auf das Repo warten. |
| `wait-timeout` | [Zeitdauer](#durations) |  | Bei on-busy: wait, wie lange jeder Schritt wartet, z. B. `30m`; ohne = unbegrenzt. |
| `steps` | Liste von [Schritten](#steps) | ja | Die Schritte; der erste, der fehlschlägt, stoppt die Kaskade. |

## Schritte {#steps}

Jeder Schritt ist eine Zuordnung mit genau einem Aktionsschlüssel (`backup`, `retain`, `prune`, `check`,
`copy` oder `run`) und einem optionalen `name`:

```yaml
steps:
  - backup: { source: home, repo: home-local }
  - name: Dump databases
    run:
      command: [/usr/local/bin/dump-databases.sh]
```

| Schlüssel | Typ | Pflicht | Beschreibung |
| --- | --- | --- | --- |
| `name` | Zeichenkette | | Name des Schritts in Läufen und Logs. |

### `backup`

restic backup einer Quelle in ein Repo.

| Schlüssel | Typ | Pflicht | Beschreibung |
| --- | --- | --- | --- |
| `source` | Quellenname | ja | Die zu sichernde Quelle. |
| `repo` | Repo-Name | ja | Das Repo, in das gesichert wird. |
| `tags` | Liste von Zeichenketten |  | Tags zusätzlich zu denen der Quelle. |

### `retain`

restic forget nach der retention des Repos, ohne prune.

| Schlüssel | Typ | Pflicht | Beschreibung |
| --- | --- | --- | --- |
| `repo` | Repo-Name | ja | Das Repo, in dem Snapshots vergessen werden. |

### `prune`

restic prune: Daten entfernen, die kein Snapshot mehr nutzt.

| Schlüssel | Typ | Pflicht | Beschreibung |
| --- | --- | --- | --- |
| `repo` | Repo-Name | ja | Das Repo für prune. |
| `max-unused` | Zeichenkette |  | restic --max-unused, z. B. `5%`. |

### `check`

restic check.

| Schlüssel | Typ | Pflicht | Beschreibung |
| --- | --- | --- | --- |
| `repo` | Repo-Name | ja | Das zu prüfende Repo. |
| `read-data-subset` | Zeichenkette |  | Zusätzlich diesen Teil der Daten lesen, z. B. `1/10` oder `5%`. |

### `copy`

restic copy von Snapshots aus einem Repo in ein anderes.

| Schlüssel | Typ | Pflicht | Beschreibung |
| --- | --- | --- | --- |
| `from` | Repo-Name | ja | Das Repo, aus dem kopiert wird. |
| `to` | Repo-Name | ja | Das Repo, in das kopiert wird. |

### `run`

Ein Programm ausführen.

| Schlüssel | Typ | Pflicht | Beschreibung |
| --- | --- | --- | --- |
| `command` | Liste von Zeichenketten oder Zeichenkette | ja | Das Programm und seine Argumente als Liste; eine einzelne Zeichenkette bei shell: true. |
| `shell` | Boolean |  | command über /bin/sh -c ausführen. |
| `env` | Zuordnung von Zeichenketten |  | Die Umgebung des Programms; von der Umgebung des Daemons wird nichts weitergegeben. |
| `cwd` | Zeichenkette |  | Arbeitsverzeichnis. |
| `timeout` | [Zeitdauer](#durations) |  | Das Programm nach dieser Zeit stoppen, z. B. `30m` (Standard 1h). |
| `lock` | Liste von Repo-Namen |  | Repos, die der Schritt während seiner Ausführung belegt, wie es restic-Schritte tun. |

## notifications

Nachrichten über Läufe und Repos per shoutrrr, nach Namen.

### `notifications.<name>`

Eine Benachrichtigung.

| Schlüssel | Typ | Pflicht | Beschreibung |
| --- | --- | --- | --- |
| `url` | Zeichenkette | ja | shoutrrr-URL, z. B. `telegram://TOKEN@telegram?chats=CHAT`; Geheimnisse als `${VAR}` angeben. |
| `events` | Liste von `failed`, `interrupted`, `warning`, `recovered`, `reload-failed`, `repo-problem`, `skipped`, `cancelled`, `success` |  | Worüber berichtet wird; Standard: failed, interrupted, warning, recovered, reload-failed, repo-problem. |
| `cascades` | Liste von Kaskadennamen |  | Nur diese Kaskaden (und die Repos, die sie berühren); Standard: alle. |
