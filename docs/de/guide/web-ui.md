# Weboberfläche {#web-interface}

Der Daemon liefert die Weboberfläche unter seiner eigenen Adresse aus, standardmäßig <http://127.0.0.1:8765/>. Sie
fragt das API-Token einmal pro Browser-Tab ab; „Remember“ speichert es im Browser. Die Oberfläche selbst ist auf
Englisch.

<p>
  <img height="240" alt="Kaskaden" src="https://github.com/user-attachments/assets/b30336b8-de3b-47f6-a75b-9be179cbc456" />
  <img height="240" alt="Ein Lauf" src="https://github.com/user-attachments/assets/660f1922-38c4-4036-a0a2-4cfe83beb98b" />
  <img height="240" alt="Repos" src="https://github.com/user-attachments/assets/21d246fa-1762-4c18-a8cc-b7b7a9f78f95" />
</p>

## Seiten {#pages}

- **Cascades**: jede Kaskade mit ihrem letzten und nächsten Lauf und dem laufenden; Run startet sie, und nach einem
  fehlgeschlagenen Lauf setzt Rerun from failed sie ab dem fehlgeschlagenen Schritt fort. Kaskaden mit `group` stehen
  unter einer einklappbaren Überschrift.
- **Runs**: der Verlauf, filterbar nach Kaskade, 50 Läufe pro Seite.
- **Ein Lauf**: seine Schritte mit Status, Zusammenfassung und dem Ende der Ausgabe von restic, das Live-Log, Cancel
  und Rerun from failed.
- **Repos**: der Zustand jedes Repos (ok, unreachable, wrong password...), welcher Lauf es belegt, die Sperren von
  restic (veraltete markiert). Ein Repo öffnet sich mit seinen Snapshots; ein Snapshot öffnet sich als Dateibaum zum
  [Wiederherstellen](./restore).
- **Config** (nur mit `--config-edit`, siehe unten).

Alles aktualisiert sich live über einen Ereignisstrom vom Daemon. Das Menü im Kopfbereich enthält Reload config, das
die Konfigurationsdateien neu einliest; solange ein Neuladen gescheitert ist, bleibt eine Warnung sichtbar.

## Die Konfiguration bearbeiten {#editing-the-config}

Mit `--config-edit` (`RESCADE_CONFIG_EDIT=1`) listet die Seite Config die Konfigurationsdateien auf (hinzufügen,
umbenennen, löschen) und bearbeitet sie in einem YAML-Editor mit Vervollständigung und Beschreibungen der Schlüssel,
wobei dort, wo ein Feld auf ein Repo, eine Quelle oder eine Kaskade verweist, deren Namen angeboten werden. Während Sie
tippen, wird sofort markiert, was nicht zum Dateiformat passt, und der Daemon prüft die ungespeicherten Änderungen
(Verweise, `${VAR}`, Backends, Cron) nach einer kurzen Pause.

Save (oder Strg/Cmd+S) schreibt die Datei und lädt die Konfiguration neu. Eine Datei mit Fehlern wird trotzdem
gespeichert, und die zuvor geladene Konfiguration bleibt in Gebrauch: Eine Änderung passt manchmal nur zusammen mit
einer Änderung in einer anderen Datei. Beheben Sie den Fehler, bevor der Daemon neu startet, sonst startet er nicht.
Ein Speichern über eine Datei, die sich seit dem Öffnen auf der Festplatte geändert hat, wird abgelehnt; Revert liest
sie neu ein.

::: danger Aus gutem Grund standardmäßig aus
Mit eingeschalteter Bearbeitung der Konfiguration kann jeder mit dem Token den Daemon einen beliebigen Befehl
ausführen lassen (ein `run`-Schritt), unter seinem Benutzer, im Docker-Image root, und die Umgebung des Daemons über
`${VAR}` lesen. Ohne sie steuert das Token nur Kaskaden.
:::

In Docker hängen Sie dafür das Konfigurationsverzeichnis beschreibbar ein (ohne `:ro`).

## Von anderen Rechnern aus öffnen {#opening-it-from-other-machines}

Der Daemon lauscht standardmäßig auf `127.0.0.1` (im Docker-Beispiel ist der Port ebenfalls auf `127.0.0.1`
veröffentlicht). Um ihn von anderswo zu erreichen:

- stellen Sie einen Reverse-Proxy mit TLS davor und setzen Sie `RESCADE_PUBLIC_URL` auf die Adresse, die Leute öffnen
  (für Links in Benachrichtigungen);
- setzen Sie `RESCADE_ALLOWED_HOSTS` auf die Namen, unter denen er geöffnet wird, damit der Daemon Anfragen mit jedem
  anderen `Host` ablehnt (ein Schutz gegen DNS-Rebinding).

Alle Daten und jede Steuerung brauchen das Token im Header `Authorization`, den ein Browser nie von sich aus hinzufügt.
Ohne Token liefert der Daemon nur die statischen Dateien der Oberfläche, die Health-Prüfung und die API-Beschreibung.
