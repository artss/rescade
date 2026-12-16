// German words of the config reference (docs/de/reference/config.md), see config-reference.ts. The descriptions
// are keyed by the English text of DESCRIPTIONS in core's jsonschema.ts: when one changes there, the test names it.
import type { Strings } from "./config-reference.js";

export const DE: Strings = {
  header: `---
outline: [2, 3]
---

# Konfigurationsreferenz {#config-reference}

<!-- Generated from the config schema by scripts/config-reference.ts; do not edit by hand. -->

Alle Schlüssel, die eine Konfigurationsdatei enthalten darf. Ein Schlüssel, der hier nicht steht, ist ein Fehler. Wie
die Teile zusammenspielen, erklärt die [Anleitung zur Konfiguration](../guide/configuration); ein vollständiges
Beispiel ist [examples/config](https://github.com/artss/rescade/tree/main/examples/config).

Eine Konfigurationsdatei hat bis zu vier Abschnitte: \`repos\`, \`sources\`, \`cascades\` und \`notifications\`. Jeder
ist eine Zuordnung von Namen zu Einträgen; die Einträge aller Dateien werden nach Namen zusammengeführt, und derselbe
Name in zwei Dateien ist ein Fehler. Namen beginnen mit einem Buchstaben oder einer Ziffer und bestehen aus
Buchstaben, Ziffern, \`.\`, \`_\` und \`-\`.

Jeder Wert kann mit \`\${VAR}\` oder \`\${VAR:-default}\` aus der Umgebung des Daemons gelesen werden; \`$$\` steht für
ein wörtliches \`$\`.

### Zeitdauern {#durations}

Eine Zeitdauer ist eine Zahl mit Einheit: \`250ms\`, \`30s\`, \`10m\`, \`2h\`, \`1d\`.
`,
  stepsHeading: "## Schritte {#steps}",
  stepsIntro: `Jeder Schritt ist eine Zuordnung mit genau einem Aktionsschlüssel (\`backup\`, \`retain\`, \`prune\`, \`check\`,
\`copy\` oder \`run\`) und einem optionalen \`name\`:

\`\`\`yaml
steps:
  - backup: { source: home, repo: home-local }
  - name: Dump databases
    run:
      command: [/usr/local/bin/dump-databases.sh]
\`\`\`

| Schlüssel | Typ | Pflicht | Beschreibung |
| --- | --- | --- | --- |
| \`name\` | Zeichenkette | | Name des Schritts in Läufen und Logs. |
`,
  sourceIntros: {
    files: "Dateien und Verzeichnisse auf der Festplatte; der Standardtyp, `type` kann also entfallen.",
    postgres:
      "Ein PostgreSQL-Server, über das Netzwerk erreicht: Jeder Lauf sichert die Datenbanken als reines SQL (pg_dump, " +
      "oder pg_dumpall für `all`) in einen Snapshot. Das Passwort erhalten die Client-Programme als `PGPASSWORD`, nie " +
      "als Argument.",
  },
  tableHead: "| Schlüssel | Typ | Pflicht | Beschreibung |",
  yes: "ja",
  types: {
    steps: "Liste von [Schritten](#steps)",
    ref: { repos: "Repo-Name", sources: "Quellenname", cascades: "Kaskadenname" },
    refs: { repos: "Repo-Namen", sources: "Quellennamen", cascades: "Kaskadennamen" },
    mappingSee: (link) => `Zuordnung, siehe ${link}`,
    mapping: "Zuordnung",
    mappingOfStrings: "Zuordnung von Zeichenketten",
    or: "oder",
    oneOf: (values) => `eins von ${values}`,
    listOf: (item) => `Liste von ${item}`,
    duration: "[Zeitdauer](#durations)",
    string: "Zeichenkette",
    strings: "Zeichenketten",
    integer: "Ganzzahl",
    integerMin0: "Ganzzahl ≥ 0",
    boolean: "Boolean",
  },
  descriptions: {
    "restic repositories by name": "restic-Repositories nach Namen",
    "A restic repository": "Ein restic-Repository",
    "Heading the repo is shown under in the web UI": "Überschrift, unter der das Repo in der Weboberfläche erscheint",
    'Where the repository is, as restic takes it: "/mnt/backup", "sftp:host:/dir", "s3:...", "rest:..."':
      'Wo das Repository liegt, so wie restic es erwartet: "/mnt/backup", "sftp:host:/dir", "s3:...", "rest:..."',
    "The repository password; give it as ${VAR} from the daemon's environment":
      "Das Passwort des Repositorys; als ${VAR} aus der Umgebung des Daemons angeben",
    "Repo this one is made from: init copies its chunker parameters, so copy between them deduplicates":
      "Repo, aus dem dieses erstellt wird: init übernimmt seine Chunker-Parameter, damit copy zwischen beiden dedupliziert",
    "What retain keeps (restic forget --keep-*); at least one field":
      "Was retain behält (restic forget --keep-*); mindestens ein Feld",
    "Keep the last N snapshots": "Die letzten N Snapshots behalten",
    "Keep the last N hourly snapshots": "Je einen Snapshot pro Stunde für die letzten N Stunden mit Snapshots behalten",
    "Keep the last N daily snapshots": "Je einen Snapshot pro Tag für die letzten N Tage mit Snapshots behalten",
    "Keep the last N weekly snapshots": "Je einen Snapshot pro Woche für die letzten N Wochen mit Snapshots behalten",
    "Keep the last N monthly snapshots": "Je einen Snapshot pro Monat für die letzten N Monate mit Snapshots behalten",
    "Keep the last N yearly snapshots": "Je einen Snapshot pro Jahr für die letzten N Jahre mit Snapshots behalten",
    'Keep all snapshots within this time of the latest, e.g. "2y6m", "30d"':
      'Alle Snapshots innerhalb dieser Zeit vor dem neuesten behalten, z. B. "2y6m", "30d"',
    "Environment for restic on this repo: backend keys and tokens, values as ${VAR}":
      "Umgebung für restic bei diesem Repo: Schlüssel und Tokens des Backends, Werte als ${VAR}",
    "Backend options, passed as -o key=value": "Backend-Optionen, übergeben als -o key=value",
    "What to back up, by name": "Was gesichert wird, nach Namen",
    "A backup source": "Eine Backup-Quelle",
    "Kind of source: files (the default) or postgres": "Art der Quelle: files (Standard) oder postgres",
    "Paths to back up": "Zu sichernde Pfade",
    'Patterns to leave out (restic --exclude); quote globs such as "**/.cache"':
      'Auszulassende Muster (restic --exclude); Globs wie "**/.cache" in Anführungszeichen setzen',
    "Tags of the snapshots": "Tags der Snapshots",
    "Do not cross file system boundaries": "Dateisystemgrenzen nicht überschreiten",
    "Leave out directories with a CACHEDIR.TAG": "Verzeichnisse mit einer CACHEDIR.TAG auslassen",
    "PostgreSQL server to connect to over the network": "PostgreSQL-Server, mit dem über das Netzwerk verbunden wird",
    "Port of the server (default 5432)": "Port des Servers (Standard 5432)",
    "Login of the dumps": "Login, mit dem die Dumps erstellt werden",
    "Password of the login; give it as ${VAR} from the daemon's environment (passed as PGPASSWORD)":
      "Passwort des Logins; als ${VAR} aus der Umgebung des Daemons angeben (übergeben als PGPASSWORD)",
    'Databases to dump with pg_dump, or "all" for the whole cluster with pg_dumpall':
      'Datenbanken für pg_dump, oder "all" für den ganzen Cluster mit pg_dumpall',
    "libpq sslmode (PGSSLMODE)": "sslmode von libpq (PGSSLMODE)",
    "Steps run in order, on a schedule or by hand": "Schritte, nacheinander ausgeführt, nach Zeitplan oder von Hand",
    "A cascade": "Eine Kaskade",
    "Heading the cascade is shown under in the web UI": "Überschrift, unter der die Kaskade in der Weboberfläche erscheint",
    "Shown on the cascade's card": "Wird auf der Karte der Kaskade angezeigt",
    'A cron expression such as "0 3 * * *", or a list of them; none = only by hand':
      'Ein Cron-Ausdruck wie "0 3 * * *" oder eine Liste davon; ohne = nur von Hand',
    'Time zone of the schedule, e.g. "Europe/Berlin"; default: the daemon\'s':
      'Zeitzone des Zeitplans, z. B. "Europe/Berlin"; Standard: die des Daemons',
    "When a step's repo is busy: skip the run (default) or wait for the repo":
      "Wenn das Repo eines Schritts belegt ist: den Lauf überspringen (Standard) oder auf das Repo warten",
    'With on-busy: wait, how long each step waits, e.g. "30m"; none = no limit':
      'Bei on-busy: wait, wie lange jeder Schritt wartet, z. B. "30m"; ohne = unbegrenzt',
    "The steps; the first that fails stops the cascade": "Die Schritte; der erste, der fehlschlägt, stoppt die Kaskade",
    "restic backup of a source into a repo": "restic backup einer Quelle in ein Repo",
    "The source to back up": "Die zu sichernde Quelle",
    "The repo to back up into": "Das Repo, in das gesichert wird",
    "Tags added to the source's own": "Tags zusätzlich zu denen der Quelle",
    "restic forget by the repo's retention, without pruning": "restic forget nach der retention des Repos, ohne prune",
    "The repo to forget snapshots in": "Das Repo, in dem Snapshots vergessen werden",
    "restic prune: remove data no snapshot uses": "restic prune: Daten entfernen, die kein Snapshot mehr nutzt",
    "The repo to prune": "Das Repo für prune",
    'restic --max-unused, e.g. "5%"': 'restic --max-unused, z. B. "5%"',
    "restic check": "restic check",
    "The repo to check": "Das zu prüfende Repo",
    'Also read this part of the data, e.g. "1/10" or "5%"': 'Zusätzlich diesen Teil der Daten lesen, z. B. "1/10" oder "5%"',
    "restic copy of snapshots from one repo to another": "restic copy von Snapshots aus einem Repo in ein anderes",
    "The repo to copy from": "Das Repo, aus dem kopiert wird",
    "The repo to copy to": "Das Repo, in das kopiert wird",
    "Run a program": "Ein Programm ausführen",
    "The program and its arguments as a list; a single string with shell: true":
      "Das Programm und seine Argumente als Liste; eine einzelne Zeichenkette bei shell: true",
    "Run command through /bin/sh -c": "command über /bin/sh -c ausführen",
    "The program's environment; nothing of the daemon's is passed on":
      "Die Umgebung des Programms; von der Umgebung des Daemons wird nichts weitergegeben",
    "Working directory": "Arbeitsverzeichnis",
    'Stop the program after this long, e.g. "30m" (default 1h)':
      'Das Programm nach dieser Zeit stoppen, z. B. "30m" (Standard 1h)',
    "Repos the step holds while it runs, as restic steps do":
      "Repos, die der Schritt während seiner Ausführung belegt, wie es restic-Schritte tun",
    "Messages about runs and repos through shoutrrr, by name": "Nachrichten über Läufe und Repos per shoutrrr, nach Namen",
    "A notification": "Eine Benachrichtigung",
    'shoutrrr URL, e.g. "telegram://TOKEN@telegram?chats=CHAT"; give secrets as ${VAR}':
      'shoutrrr-URL, z. B. "telegram://TOKEN@telegram?chats=CHAT"; Geheimnisse als ${VAR} angeben',
    "What to tell about; default: failed, interrupted, warning, recovered, reload-failed, repo-problem":
      "Worüber berichtet wird; Standard: failed, interrupted, warning, recovered, reload-failed, repo-problem",
    "Only these cascades (and repos they touch); default: all":
      "Nur diese Kaskaden (und die Repos, die sie berühren); Standard: alle",
  },
};
