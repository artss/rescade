# Einführung {#introduction}

rescade führt [restic](https://restic.net)-Befehle in **Kaskaden** aus: geordneten Listen von Schritten wie
„`/etc` ins lokale Repo sichern, alte Snapshots vergessen, die neuen extern kopieren“. Kaskaden laufen nach
Cron-Zeitplan oder von Hand. Alles wird in YAML-Dateien beschrieben, und ein kleiner Daemon führt es aus, speichert
den Verlauf in SQLite und stellt eine HTTP-API und eine Weboberfläche bereit.

## Die Bestandteile {#the-parts}

- **`rescaded`** ist der Daemon. Er verwaltet den Zeitplan, führt die Kaskaden aus, speichert Verlauf und Logs und
  stellt API und Weboberfläche bereit. Seine Einstellungen kommen aus Optionen und Umgebungsvariablen, die
  Backup-Konfiguration aus YAML-Dateien.
- **`rescade`** ist der Kommandozeilen-Client. Er startet und bricht Läufe ab, zeigt ihren Zustand und ihre Logs,
  durchsucht Snapshots und stellt sie wieder her, alles über den Daemon. Zwei Befehle funktionieren ohne Daemon:
  `rescade validate` prüft eine Konfiguration, und `rescade run --local` führt eine Kaskade im Vordergrund aus.
- **Die Weboberfläche** liefert der Daemon unter seiner eigenen Adresse aus. Sie zeigt Kaskaden, Läufe mit Live-Logs,
  Repos und Snapshots, kann Dateien wiederherstellen und (optional) die Konfiguration bearbeiten.

Das [Docker-Image](./install#docker) enthält all das zusammen mit restic und shoutrrr.

## Die Konfiguration auf einen Blick {#the-config-in-one-look}

```yaml
repos:
  home-local:
    path: /mnt/backups/home
    password: ${HOME_LOCAL_PASSWORD}
    retention: { daily: 14, weekly: 8, monthly: 12 }
  home-offsite:
    path: sftp:backup.example.lan:backups/home
    password: ${HOME_OFFSITE_PASSWORD}
    from: home-local

sources:
  home:
    include: [/home]
    exclude: ["**/node_modules", "/home/*/.cache"]

cascades:
  home:
    schedule: "0 */6 * * *"
    steps:
      - backup: { source: home, repo: home-local }
      - retain: { repo: home-local }
      - copy: { from: home-local, to: home-offsite }
```

- **Repos** (`repos`) sind restic-Repositories: wo sie liegen, das Passwort (aus der Umgebung), was behalten wird.
- **Quellen** (`sources`) sagen, was gesichert wird: Pfade, Ausschlüsse, Tags oder ein PostgreSQL-Server.
- **Kaskaden** (`cascades`) sind die Schritte und wann sie laufen.
- **Benachrichtigungen** (`notifications`, optional) sagen, wer informiert wird, wenn etwas schiefgeht.

[Konfiguration](./configuration) erklärt jeden Teil, die [Konfigurationsreferenz](../reference/config) listet jeden
Schlüssel.

## Was rescade Ihnen abnimmt {#what-rescade-does-for-you}

- Prüft jedes Repo vor einem Schritt und initialisiert die, die es noch nicht gibt (ein Repo mit `from` wird mit den
  Chunker-Parametern seiner Quelle angelegt, damit Kopien zwischen beiden deduplizieren).
- Führt Schritte auf verschiedenen Repos parallel aus und nie zwei eigene restic-Befehle gleichzeitig auf einem Repo.
- Stoppt eine Kaskade beim ersten fehlgeschlagenen Schritt und hält den Grund fest: den Exit-Code und das Ende der
  Ausgabe von restic.
- Bewahrt den Verlauf der Läufe mit ihren Logs so lange auf, wie Sie es festlegen.
- Zeigt veraltete restic-Sperren, unerreichbare Repos und falsche Passwörter im Zustand der Repos.
- Sendet Benachrichtigungen, wenn eine Kaskade fehlschlägt und wenn sie wieder funktioniert.

## Voraussetzungen {#requirements}

- restic 0.17 oder neuer. Ältere Versionen melden ein fehlendes Repo oder ein falsches Passwort nicht mit eigenen
  Exit-Codes, und rescade warnt vor ihnen. PostgreSQL-Quellen brauchen restic 0.19 und die PostgreSQL-Client-Programme;
  das Image enthält beides.
- Node.js 26 oder neuer, sofern Sie nicht das Docker-Image verwenden.
- Linux. macOS taugt für die Entwicklung; Windows wird nicht unterstützt.
