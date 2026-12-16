# Konfiguration {#configuration}

Die Backup-Konfiguration liegt in YAML-Dateien. Die eigenen Einstellungen des Daemons (Adresse, Token, Verzeichnisse)
nicht: Sie kommen aus Optionen und Umgebungsvariablen, siehe [Daemon-Einstellungen](../reference/daemon). Jeder
Schlüssel steht in der [Konfigurationsreferenz](../reference/config).

## Dateien {#files}

Der Daemon liest ein Verzeichnis (`--config-dir`, `RESCADE_CONFIG_DIR`; im Image `/etc/rescade/config`) oder eine
einzelne Datei. Aus einem Verzeichnis nimmt er jede Datei `*.yaml` und `*.yml`, die direkt darin liegt: keine
versteckten Dateien, keine Dateien mit `~` am Ende, keine Unterverzeichnisse.

Jede Datei enthält bis zu vier Abschnitte: `repos`, `sources`, `cascades` und `notifications`. Die Einträge aller
Dateien werden nach Namen zusammengeführt, Sie können die Konfiguration also beliebig aufteilen: Repos in einer
Datei, eine Datei pro Rechner oder pro Kaskade. Derselbe Name in zwei Dateien ist ein Fehler. YAML-Anker
funktionieren nur innerhalb einer Datei.

Die Prüfung ist streng: Ein unbekannter Schlüssel ist ein Fehler, und jeder Fehler kommt mit Datei, Zeile und Spalte.
Eine Prüfung meldet so viele Fehler, wie sie finden kann:

```sh
rescade validate --config-dir /etc/rescade/config
```

```
/etc/rescade/config/home.yaml:2:3: error: missing required field "password"
/etc/rescade/config/home.yaml:4:5: error: unknown key "pasword"
/etc/rescade/config/home.yaml:12:36: error: unknown repo "home-locl"
failed: 3 errors
```

`--allow-missing-env` macht aus nicht gesetzten Variablen Warnungen, um eine Konfiguration auf einem Rechner ohne ihre
Geheimnisse zu prüfen.

## Geheimnisse und `${VAR}` {#secrets-and-var}

Geheimnisse gehören nicht ins YAML. Werte holen sie aus der Umgebung des Daemons:

- `${VAR}` ist der Wert von `VAR`; eine nicht gesetzte Variable ist ein Fehler.
- `${VAR:-default}` nimmt `default`, wenn `VAR` nicht gesetzt oder leer ist.
- `$$` steht für ein wörtliches `$`.

Variablen werden in Werten ersetzt, nicht in Schlüsseln. Dateien, die Backends brauchen (ssh-Schlüssel, JSON eines
Dienstkontos, Zertifikate), werden über ihre Pfade angegeben.

## YAML-Fallstricke {#yaml-pitfalls}

- **Globs, die mit `*` beginnen,** müssen in Anführungszeichen stehen: Ein `**/node_modules` ohne ist ein YAML-Alias.
  rescade meldet das mit einem Hinweis statt mit einem rätselhaften Fehler.
- **`${VAR}` in `{}` oder `[]`** muss in Anführungszeichen stehen: `{ password: "${PW}" }`.
- **`true`, `123`** in einer `command`-Liste sind ein Boolean und eine Zahl, keine Zeichenketten; setzen Sie sie in
  Anführungszeichen: `["--retries", "3"]`.

## Repos {#repos}

Ein Repo ist ein restic-Repository:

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

- **`path`** ist das Repository, wie restic es erwartet (`RESTIC_REPOSITORY`): ein Verzeichnis, `sftp:...`,
  `rest:...`, `s3:...` und so weiter. Repos werden ausdrücklich aufgeführt, und ihre Namen müssen nicht zu ihren Pfaden
  passen.
- **`password`** ist das Passwort des Repositorys, aus der Umgebung.
- **`retention`** ist, was der Schritt `retain` behält, wie `restic forget --keep-*`: die Anzahlen `last`, `hourly`,
  `daily`, `weekly`, `monthly`, `yearly` und `within` (`"2y6m"`). Ein Repo, das in einem `retain`-Schritt vorkommt,
  braucht sie.
- **`from`** nennt das Repo, aus dem dieses erstellt wird. Beim Initialisieren führt rescade
  `restic init --from-repo <from> --copy-chunker-params` aus, damit `copy` zwischen beiden dedupliziert. Vor jedem
  `copy` vergleicht rescade die Chunker-Parameter beider Repos und warnt, wenn sie sich unterscheiden.
- **`env`** und **`options`** tragen, was ein Backend braucht: Schlüssel und Tokens als Umgebungsvariablen von restic,
  Backend-Optionen als `-o key=value`. Siehe [restic-Backends](./backends).
- **`group`** stellt das Repo in der Weboberfläche unter eine einklappbare Überschrift.

Einen Befehl `init` gibt es nicht: Vor jedem Schritt prüft rescade das Repo (`restic cat config`) und legt es an, wenn
es nicht existiert. Ein unerreichbares Repo wird nie initialisiert.

## Quellen {#sources}

Eine Quelle ist das, was gesichert wird:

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

`include` sind die Pfade, `exclude` die Muster von `restic backup --exclude`, `tags` die Tags der Snapshots;
`one-file-system` und `exclude-caches` sind die gleichnamigen Optionen von restic. Eine Quelle kann in mehrere Repos
gesichert werden. `type` ist die Art der Quelle: `files` (der Standard, kann also entfallen) oder `postgres`, ein
PostgreSQL-Server, der über das Netzwerk gesichert wird (siehe [PostgreSQL-Datenbanken](./postgres)).

Jeder Snapshot bekommt von rescade zwei Tags: `source:<name>` und `type:<type>`. `retain` gruppiert Snapshots nach dem
ersten, die Wiederherstellung liest beide. Eigene `tags` dürfen nicht mit `source:` oder `type:` beginnen.

## Kaskaden {#cascades}

Eine Kaskade ist eine Liste von Schritten und wann sie laufen:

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

- **`schedule`** ist ein Cron-Ausdruck oder eine Liste davon. Fünf Felder (Minute, Stunde, Tag des Monats, Monat,
  Wochentag) oder sechs mit Sekunden zuerst. Ohne Zeitplan läuft die Kaskade nur von Hand. Ausdrücke, die im selben
  Moment auslösen, starten einen Lauf. Zeiten, die verpasst wurden, während der Daemon nicht lief, werden nicht
  nachgeholt.
- **`timezone`** ist die Zeitzone des Zeitplans (`Europe/Berlin`); standardmäßig die des Daemons.
- **`on-busy`** legt fest, was geschieht, wenn ein Schritt sein Repo von einem anderen Lauf belegt vorfindet: `skip`
  (Standard) überspringt den Rest des Laufs, `wait` wartet auf das Repo, höchstens **`wait-timeout`** pro Schritt, wenn
  gesetzt. Siehe [Wie Läufe ablaufen](./runs#busy-repos).
- **`description`** erscheint auf der Karte der Kaskade in der Weboberfläche, **`group`** stellt sie unter eine
  Überschrift.

### Schritte {#steps}

Jeder Schritt hat genau eine Aktion und einen optionalen `name`, der in Läufen und Logs erscheint.

| Schritt | restic-Befehl | Belegte Repos |
| --- | --- | --- |
| `backup: { source, repo, tags? }` | `restic backup` der Quelle ins Repo; `tags` kommen zu denen der Quelle hinzu | `repo` |
| `retain: { repo }` | `restic forget` nach der `retention` des Repos, ohne `--prune`, für jede Quelle einzeln (siehe unten) | `repo` |
| `prune: { repo, max-unused? }` | `restic prune` | `repo` |
| `check: { repo, read-data-subset? }` | `restic check`, optional mit Lesen eines Teils der Daten (`5%`, `1/10`) | `repo` |
| `copy: { from, to }` | `restic copy` aller Snapshots von `from` nach `to` | beide |
| `run: { command, ... }` | ein beliebiges Programm | die Repos in `lock` |

`retain` wendet die Richtlinie auf jede Quelle einzeln an: `restic forget --tag source:<name> --group-by host`, einmal
für jede Quelle, die Snapshots im Repo hat, auch für Quellen, die nicht mehr in der Konfiguration stehen. Eine Quelle
behält einen Verlauf, wenn sich ihre Pfade oder anderen Tags ändern (eine Datenbank kommt zu einer postgres-Quelle
hinzu, ein Schritt bekommt ein zusätzliches Tag). Snapshots ohne `source:`-Tag (bevor rescade sie markierte oder von
Hand erstellt) werden wie bisher behandelt, gruppiert nach Host und Pfaden: rescade fragt `restic forget --dry-run`,
was die Richtlinie entfernt, und vergisst davon nur die unmarkierten Snapshots. Alte unmarkierte Snapshots mit
denselben Pfaden wie neue markierte einer `files`-Quelle laufen aus, während die neuen hinzukommen.

`prune` nimmt eine exklusive Sperre auf das Repo und dauert bei einem großen Repo lange. In einer eigenen Kaskade mit
`on-busy: wait` blockiert es die häufigen Backups nicht:

```yaml
  maintenance:
    schedule: "0 4 * * 0"
    on-busy: wait
    wait-timeout: 6h
    steps:
      - prune: { repo: system-local }
      - prune: { repo: system-offsite }
```

### Der Schritt `run` {#the-run-step}

```yaml
      - name: Dump databases
        run:
          command: [pg_dumpall, --file, /var/backups/pg.sql]
          env: { PGHOST: /run/postgresql }
          cwd: /var/backups
          timeout: 30m
          lock: [system-local]
```

- **`command`** ist eine Liste: das Programm und seine Argumente, ohne Shell ausgeführt. Mit **`shell: true`** ist es
  eine einzelne Zeichenkette, die `/bin/sh -c` ausführt.
- **`env`** ist die gesamte Umgebung des Programms: Von der Umgebung des Daemons wird nichts weitergegeben, Geheimnisse
  des Daemons gelangen also nicht in Skripte. Ohne `PATH` wird das Programm im Standardpfad des Systems gesucht.
- **`timeout`** stoppt das Programm (SIGTERM, dann SIGKILL); standardmäßig 1 Stunde.
- **`lock`** nennt Repos, die der Schritt während seiner Ausführung belegt, als wäre er ein restic-Schritt auf ihnen.
  Verwenden Sie es für Skripte, die selbst restic aufrufen.

Ein Exit-Code ungleich null lässt den Schritt fehlschlagen.

## Benachrichtigungen {#notifications}

```yaml
notifications:
  ops:
    url: ${NOTIFY_URL}
    events: [failed, interrupted, recovered]
    cascades: [system]
```

Siehe [Benachrichtigungen](./notifications).

## Änderungen übernehmen {#applying-changes}

Der Daemon liest die Konfiguration beim Start und erneut bei SIGHUP, `rescade reload`, `POST /api/reload` oder Reload
config in der Weboberfläche. Eine Konfiguration mit Fehlern wird gemeldet (im Log, im Status, in der Weboberfläche und,
wenn eingerichtet, per Benachrichtigung), und die alte bleibt in Gebrauch. Laufende Läufe enden mit der Konfiguration,
mit der sie begonnen haben.

Ein vollständiges Beispiel mit mehreren Kaskaden, externen Kopien auf jedem Backend und Benachrichtigungen liegt in
[examples/config](https://github.com/artss/rescade/tree/main/examples/config).
