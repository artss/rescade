# Wiederherstellen {#restoring}

rescade durchsucht Snapshots und stellt sie in ein Verzeichnis wieder her, das der Daemon festlegt. Sie an ihre Quelle
zurückzuspielen (Dateien an ihren Ort, Datenbanken in ihren Server) ist ausgeschaltet, sofern der Daemon es nicht
erlaubt, und dann nur über die CLI möglich; siehe [In die Quelle wiederherstellen](#restoring-into-the-source).

## Einschalten {#enabling-it}

Wiederherstellen ist ausgeschaltet, bis der Daemon ein Wiederherstellungsverzeichnis hat: `--restore-dir` oder
`RESCADE_RESTORE_DIR`. Weder CLI noch Weboberfläche können ein anderes wählen. Das Verzeichnis wird angelegt, wenn es
fehlt (mit Rechten 700: wiederhergestellte Dateien sind oft Geheimnisse); ein vorhandenes darf schon Dateien enthalten.

In Docker hängen Sie ein beschreibbares Verzeichnis ein und lassen die Variable darauf zeigen:

```yaml
    environment:
      RESCADE_RESTORE_DIR: /restore
    volumes:
      - /srv/restore:/restore
```

## Snapshots durchsuchen {#browsing-snapshots}

```sh
rescade snapshots system-local          # neueste zuerst
rescade ls system-local c8b33f97 /etc   # ein Verzeichnis eines Snapshots
```

In der Weboberfläche öffnen Sie ein Repo auf der Seite Repos: Sie zeigt den Zustand des Repos und seine Snapshots, und
ein Snapshot öffnet sich als Baum, der jedes Verzeichnis beim Aufklappen lädt. Ein Snapshot, den ein `backup`-Schritt
erstellt hat, ist auch von seinem Lauf aus verlinkt.

Das Durchsuchen wartet nicht auf den Mutex des Repos und funktioniert daher während eines langen Backups. Gegen die
exklusive Sperre eines laufenden `prune` versucht es es 10 Sekunden lang und gibt dann auf.

## Wiederherstellen {#restoring-1}

```sh
rescade restore system-local c8b33f97                       # der ganze Snapshot
rescade restore system-local c8b33f97 /etc/samba /root/.ssh # nur diese Pfade, mit allem darunter
rescade restore system-local latest --source system         # der neueste Snapshot der Quelle system
```

`latest` ist der neueste Snapshot des Repos oder der mit `--source` genannten Quelle. Bei einem Repo mit Snapshots
mehrerer Quellen muss die Quelle genannt werden. Mit einer ID stellt `--source` sicher, dass der Snapshot von dieser
Quelle stammt.

In der Weboberfläche haken Sie Dateien und Verzeichnisse im Snapshot-Baum an und drücken Restore.

Die Dateien landen in `<restore dir>/<short id>/<voller Pfad im Snapshot>`:
`/srv/restore/c8b33f97/etc/samba/smb.conf`. Eine erneute Wiederherstellung desselben Snapshots verwendet dasselbe
Verzeichnis: restic ergänzt Fehlendes und überschreibt Abweichendes, und es löscht nichts.

Eine Wiederherstellung ist ein Lauf wie der einer Kaskade: Sie hat ein Log, kann abgebrochen werden und bleibt im
Verlauf. Sie hält den Mutex des Repos, wartet also auf ein laufendes Backup oder prune, und diese warten auf sie. Ein
Pfad, der nicht im Snapshot ist, lässt die Wiederherstellung fehlschlagen, statt nichts wiederherzustellen.

## In die Quelle wiederherstellen {#restoring-into-the-source}

`--to-source <name>` spielt einen Snapshot dorthin zurück, wo die Quelle ist, über das, was jetzt dort liegt. Das ist
ausgeschaltet, sofern der Daemon nicht mit `--restore-to-source` (`RESCADE_RESTORE_TO_SOURCE=1`) läuft: Damit kann
jeder mit dem Token die Dateien und Datenbanken der Quellen überschreiben. Die CLI verlangt zusätzlich `--yes`:

```sh
rescade restore home-local latest --to-source home --yes                   # der neueste Snapshot von home
rescade restore db-local 3f1a2b4c --to-source firefly-db --yes --allow-non-empty
```

- Der Snapshot muss vom Typ der Quelle sein (Tag `type:`; ein Snapshot ohne ist `files`). Er darf von einer anderen
  Quelle dieses Typs stammen, zum Beispiel eine Produktionsdatenbank, die in einen Staging-Server geladen wird.
- **Dateien** gehen an ihre eigenen Pfade (`restic restore --target /`), nur die innerhalb der `include`-Pfade der
  Quelle (und der angegebenen Pfade). Der Daemon muss dort schreiben dürfen: In Quellen, die nur lesbar in den
  Container eingehängt sind, lässt sich nicht wiederherstellen.
- **Datenbanken**: Jeder Dump des Snapshots wird in seine Datenbank auf dem Server der Quelle geladen, siehe
  [PostgreSQL-Datenbanken](./postgres#restoring).
- Ein Ziel, in dem etwas ist (eine Datei oder ein nicht leeres Verzeichnis, eine Datenbank mit Tabellen), wird ohne
  `--allow-non-empty` abgelehnt; die Prüfung erfolgt, bevor irgendetwas geschrieben wird.

## In Docker erstellte Snapshots {#snapshots-made-in-docker}

Wenn Quellen unter `/host` eingehängt sind, enthalten die Snapshots Pfade `/host/...`, und die wiederhergestellten
Dateien ebenso: `/srv/restore/c8b33f97/host/home/user/notes.txt`. Um mit restic selbst direkt an Ort und Stelle auf
dem Host wiederherzustellen, entfernen Sie das Präfix:

```sh
restic -r /mnt/backups/home restore c8b33f97:/host/home --target /home
```

## Wer was sehen kann {#who-can-see-what}

Jeder mit dem API-Token sieht Namen, Größen und Zeiten der Dateien in den Backups und kann sie ins
Wiederherstellungsverzeichnis wiederherstellen, mit `--restore-to-source` auch in die Quellen. Den Inhalt von Dateien
gibt die API nie heraus.
