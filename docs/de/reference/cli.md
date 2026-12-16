# Kommandozeile {#command-line}

`rescade` ist der Client des Daemons. Zwei Befehle funktionieren ohne ihn: `validate` und `run --local`.

## Ohne den Daemon {#without-the-daemon}

```sh
rescade validate [--config-dir <path>] [--allow-missing-env] [--online] [--pg-bin-dir <path>] [--json]
rescade run --local <cascade> [--config-dir <path>] [--restic <path>] [--pg-bin-dir <path>]
```

- **`validate`** prüft eine Konfiguration und gibt jeden Fehler und jede Warnung als `Datei:Zeile:Spalte` aus.
  `--allow-missing-env` meldet nicht gesetzte `${VAR}` als Warnungen, um eine Konfiguration ohne ihre Geheimnisse zu
  prüfen. `validate` geht nur auf Wunsch ins Netzwerk: `--online` verbindet sich zusätzlich mit den Quellen, die sich
  prüfen lassen (postgres: Login, Datenbanken, Serverversion gegenüber dem mitgelieferten `pg_dump`). Eine Quelle, die
  antwortet, aber nicht gesichert werden kann, ist ein Fehler, eine, die nicht antwortet, eine Warnung; beides wird an
  der Stelle der Quelle in der Konfiguration gemeldet. `--online` lässt sich nicht mit `--allow-missing-env`
  kombinieren.
- **`run --local`** führt eine Kaskade im Vordergrund aus, ohne den Daemon: zur Fehlersuche und für Notfälle. Es
  schreibt nicht in den Verlauf des Daemons und weiß nichts von dessen Läufen, führen Sie es also nicht auf Repos aus,
  an denen der Daemon arbeitet. Das erste Strg+C stoppt den aktuellen Schritt (SIGTERM, dann SIGKILL), das zweite
  beendet sofort.

`--config-dir` ist standardmäßig `$RESCADE_CONFIG_DIR`, dann `./config`; `--restic` `$RESCADE_RESTIC`, dann `restic`;
`--pg-bin-dir` (das Verzeichnis von `psql`, `pg_dump` und `pg_dumpall`) `$RESCADE_PG_BIN_DIR`, dann `PATH`.
`$RESCADE_REPO_CHECK_TIMEOUT` begrenzt die Prüfungen von Repos und Quellen, wie im Daemon.

## Über den Daemon {#through-the-daemon}

| Befehl | |
| --- | --- |
| `rescade status` | der Daemon, seine Konfiguration, Kaskaden mit ihrem letzten und nächsten Lauf |
| `rescade run <cascade> [--detach]` | eine Kaskade starten und ihrem Log folgen; Strg+C bricht den Lauf ab |
| `rescade rerun <run> [--detach]` | die Kaskade eines fehlgeschlagenen Laufs ab dem fehlgeschlagenen Schritt erneut ausführen |
| `rescade cancel <run>` | einen Lauf abbrechen |
| `rescade runs [--cascade <name>] [--limit <n>] [--before <id>]` | der Verlauf, neueste zuerst |
| `rescade show <run>` | ein Lauf und seine Schritte |
| `rescade log <run> [--step <n>]` | das Log eines Laufs (Schritte zählen ab 1) |
| `rescade repos` | Zustand der Repos und welche Läufe sie belegen |
| `rescade snapshots <repo>` | Snapshots eines Repos, neueste zuerst |
| `rescade ls <repo> <snapshot> [path]` | was in einem Verzeichnis eines Snapshots liegt (Standard `/`) |
| `rescade restore <repo> <snapshot\|latest> [path...] [--source <name>] [--detach]` | den Snapshot oder nur diese Pfade nach `<restore dir>/<short id>/` wiederherstellen |
| `rescade restore <repo> <snapshot\|latest> [path...] --to-source <name> --yes [--allow-non-empty]` | in die Quelle selbst wiederherstellen: Dateien an ihren Ort, Datenbanken in ihren Server ([wie](../guide/restore#restoring-into-the-source)) |
| `rescade reload` | den Daemon die Konfiguration neu einlesen lassen, wie SIGHUP |
| `rescade notify-test <name>` | eine Testnachricht über eine Benachrichtigung senden |

`--detach` startet den Lauf nur und gibt seine ID aus. Für `restore`: `--source` nennt die Quelle, von der der Snapshot
stammen muss (und deren neuester Snapshot `latest` ist), `--to-source` die Quelle, in die wiederhergestellt wird
(`latest` ist dann deren neuester Snapshot, sofern `--source` nichts anderes sagt), `--yes` bestätigt das, und
`--allow-non-empty` erlaubt, Dateien oder Datenbanken zu überschreiben, die etwas enthalten.

## Optionen {#options}

| Option | |
| --- | --- |
| `--url <url>` | der Daemon; Standard `$RESCADE_URL`, dann `http://127.0.0.1:8765` |
| `--token-file <path>` | das API-Token; Standard `$RESCADE_TOKEN`, `$RESCADE_TOKEN_FILE`, dann `~/.config/rescade/token` |
| `--json` | maschinenlesbare Ausgabe |
| `-h`, `--help` | Hilfe |
| `-V`, `--version` | die Version von rescade |

`rescade status` warnt, wenn sich die Versionen von CLI und Daemon unterscheiden.

## Exit-Codes {#exit-codes}

| Befehl | Codes |
| --- | --- |
| `validate` | 0 gültig, 1 Fehler in der Konfiguration (mit `--online` auch: eine Quelle hat ihre Prüfung nicht bestanden), 2 falscher Aufruf |
| `run` | 0 success, 3 warning, 1 failed, interrupted oder Konfigurationsfehler, 130 cancelled, 75 skipped (Repos belegt oder die Kaskade läuft bereits), 2 falscher Aufruf |
| `rerun` | wie `run`; 1 auch, wenn der Lauf nicht wiederholt werden kann |
| `restore` | 0 success, 3 warning, 1 failed oder interrupted, 130 cancelled, 2 falscher Aufruf |
| `reload` | 0 neu geladen, 1 Fehler in der neuen Konfiguration (der Daemon behält die alte) oder keine Verbindung |
| die übrigen | 0 erledigt, 1 Fehler vom Daemon oder keine Verbindung, 2 falscher Aufruf |
