---
layout: home

hero:
  name: rescade
  text: restic nach Zeitplan, in Kaskaden
  tagline: Beschreiben Sie Backups, Kopien, Aufbewahrung und Prüfungen in YAML; ein kleiner Daemon führt sie aus, speichert den Verlauf und zeigt alles in einer Weboberfläche.
  actions:
    - theme: brand
      text: Loslegen
      link: /de/guide/introduction
    - theme: alt
      text: Installation
      link: /de/guide/install
    - theme: alt
      text: GitHub
      link: https://github.com/artss/rescade

features:
  - title: Kaskaden
    details: Eine Kaskade ist eine Liste von Schritten (backup, retain, prune, check, copy, run), die nacheinander laufen, nach Cron-Zeitplan oder von Hand. Der erste fehlgeschlagene Schritt stoppt sie.
  - title: Einfaches YAML
    details: Ein Verzeichnis mit Dateien, strenge Prüfung mit Datei, Zeile und Spalte für jeden Fehler, ${VAR} für Geheimnisse aus der Umgebung.
  - title: Jedes restic-Backend
    details: Lokal, sftp, rest-server, S3, B2, Azure, Google Cloud Storage, Swift, rclone. Fehlende Repos werden initialisiert, Kopien behalten die Chunker-Parameter.
  - title: Sicher parallel
    details: Jeder Schritt belegt die Repos, die er berührt; so laufen Kaskaden auf verschiedenen Repos nebeneinander und streiten nie um dasselbe Repo.
  - title: Weboberfläche und CLI
    details: Live-Logs, Verlauf, Zustand der Repos und restic-Sperren, Snapshot-Browser und Wiederherstellung; dasselbe über den Befehl rescade und die HTTP-API.
  - title: Benachrichtigungen
    details: Fehler, Warnungen, Wiederherstellungen und Repo-Probleme an Telegram, Slack, Discord, ntfy, E-Mail und mehr über shoutrrr.
---
