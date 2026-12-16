# Daemon-Einstellungen {#daemon-settings}

`rescaded` bezieht seine Einstellungen aus Optionen und Umgebungsvariablen, nie aus der YAML-Konfiguration. Eine
Option hat Vorrang vor ihrer Variable. Das Docker-Image setzt die mit „Image“ markierten.

## Optionen und Variablen {#flags-and-variables}

| Option | Variable | Standard | |
| --- | --- | --- | --- |
| `--addr <host:port>` | `RESCADE_ADDR` | `127.0.0.1:8765` (Image: `0.0.0.0:8765`) | wo API und Weboberfläche lauschen |
| `--config-dir <path>` | `RESCADE_CONFIG_DIR` | `./config` (Image: `/etc/rescade/config`) | ein Verzeichnis mit `*.yaml`-Dateien oder eine einzelne Datei |
| `--config-edit` | `RESCADE_CONFIG_EDIT=1` | aus | der Weboberfläche erlauben, die Konfigurationsdateien zu lesen und zu ändern ([warum es aus ist](../guide/web-ui#editing-the-config)) |
| `--data-dir <path>` | `RESCADE_DATA_DIR` | `/var/lib/rescade` | die Verlaufsdatenbank `rescade.db` |
| `--restore-dir <path>` | `RESCADE_RESTORE_DIR` | nicht gesetzt: Wiederherstellen aus | wohin Snapshots [wiederhergestellt](../guide/restore) werden; wird angelegt, wenn es fehlt |
| `--restore-to-source` | `RESCADE_RESTORE_TO_SOURCE=1` | aus | der Wiederherstellung erlauben, Snapshots in ihre Quellen zurückzuspielen, über deren Dateien und Datenbanken ([Wiederherstellen](../guide/restore#restoring-into-the-source)) |
| `--token-file <path>` | `RESCADE_TOKEN_FILE` | `/etc/rescade/token` (Image: `/run/secrets/rescade_token`) | das API-Token |
| | `RESCADE_TOKEN` | | das API-Token selbst, statt einer Datei |
| `--restic <path>` | `RESCADE_RESTIC` | `restic` aus `PATH` | die restic-Binärdatei |
| `--pg-bin-dir <path>` | `RESCADE_PG_BIN_DIR` | `PATH` | das Verzeichnis von `psql`, `pg_dump` und `pg_dumpall`, für postgres-Quellen |
| `--shoutrrr <path>` | `RESCADE_SHOUTRRR` | `shoutrrr` aus `PATH` | die shoutrrr-Binärdatei, für [Benachrichtigungen](../guide/notifications) |
| `--log-level <level>` | `RESCADE_LOG_LEVEL` | `info` | `trace`, `debug`, `info`, `warn`, `error` |
| | `RESCADE_REPO_CHECK_TIMEOUT` | `2m` | wie lange auf die Antwort eines Repos auf `restic cat config` und auf die Prüfung einer Quelle gewartet wird |
| | `RESCADE_HISTORY_RETENTION` | `180d` | wie lange beendete Läufe aufbewahrt werden; `0` = für immer |
| | `RESCADE_LOG_RETENTION` | `30d` | wie lange die Log-Zeilen beendeter Läufe aufbewahrt werden; `0` = so lange wie der Lauf |
| | `RESCADE_ALLOWED_HOSTS` | nicht gesetzt: alle | akzeptierte Werte des Headers `Host`, kommagetrennt |
| | `RESCADE_CORS_ORIGINS` | keine | Origins, die die API aus einem Browser aufrufen dürfen, kommagetrennt |
| | `RESCADE_PUBLIC_URL` | nicht gesetzt: keine Links | die Weboberfläche, wie Leute sie öffnen (`https://backup.example.com`), für Links in Benachrichtigungen |

Zeitdauern sind eine Zahl mit Einheit: `30s`, `5m`, `2h`, `90d`. Der neueste Lauf jeder Kaskade wird von den
Aufbewahrungseinstellungen nie gelöscht.

restic selbst erhält die Umgebung des Daemons (ohne `RESTIC_REPOSITORY*` und `RESTIC_PASSWORD*`, die rescade pro Repo
setzt) mit dem `env` des Repos darüber. Im Image ist `RESTIC_CACHE_DIR=/var/lib/rescade/cache`, der Cache von restic
liegt also im Datenvolume.

## Das Token {#the-token}

Das API-Token ist Pflicht; ohne Token startet der Daemon nicht und erzeugt auch keines. Legen Sie es so an:

```sh
(umask 077; openssl rand -hex 32 > /etc/rescade/token)
```

Der Daemon warnt, wenn die Token-Datei für andere lesbar ist. Dasselbe Token erhält die CLI, und es wird in der
Weboberfläche eingegeben.

## `RESCADE_ALLOWED_HOSTS` {#rescade-allowed-hosts}

Ohne die Variable wird jeder `Host` akzeptiert: Daten und Steuerung brauchen ohnehin das Token. Mit ihr bekommen
Anfragen mit einem `Host`-Header, der nicht in der Liste steht, 403:

- `host:port` wird nur auf diesem Port akzeptiert;
- `host` auf jedem Port und ohne Port (ein Reverse-Proxy auf 80/443).

`localhost`, `127.0.0.1`, `[::1]` und der Host aus `RESCADE_ADDR` mit dem Port des Daemons werden immer akzeptiert.

## Signale {#signals}

| Signal | Wirkung |
| --- | --- |
| `SIGHUP` | die Konfiguration neu einlesen; eine fehlerhafte wird gemeldet und die alte behalten |
| `SIGTERM`, `SIGINT` | stoppen: keine neuen Läufe, laufende werden abgebrochen und enden als `interrupted`; ein zweites Signal beendet sofort |

## Beim Start {#at-start}

Der Daemon liest die Konfiguration und prüft jedes Repo (`restic cat config`), wobei er die fehlenden initialisiert.
Er verweigert den Start bei Fehlern in der Konfiguration und bei einem erreichbaren Repo, das er nicht verwenden kann
(falsches Passwort, fehlgeschlagenes init); unerreichbare Repos erscheinen nur im Zustand der Repos. Außerdem prüft er
die Version von restic und warnt vor einer, die älter als 0.17 ist. Läufe, die ein Absturz als `running` oder `queued`
hinterlassen hat, werden als `interrupted` markiert.

Der Daemon schreibt sein Log als JSON-Zeilen auf stdout.
