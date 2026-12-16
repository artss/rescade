# Wie Läufe ablaufen {#how-runs-behave}

Ein **Lauf** ist eine Ausführung einer Kaskade, gestartet durch ihren Zeitplan oder von Hand (`rescade run`, Run in
der Weboberfläche, `POST /api/cascades/:name/run`). Läufe, ihre Schritte und Logs werden im Verlauf des Daemons
aufbewahrt.

## Status {#statuses}

| Status | Bedeutung |
| --- | --- |
| `queued` | wartet auf ein belegtes Repo (`on-busy: wait`) |
| `running` | ein Schritt läuft |
| `success` | jeder Schritt war erfolgreich |
| `warning` | beendet, aber ein Schritt hat eine Warnung gemeldet |
| `failed` | ein Schritt ist fehlgeschlagen; die Schritte danach wurden übersprungen |
| `cancelled` | von Hand abgebrochen |
| `skipped` | nicht ausgeführt: seine Repos waren belegt, oder die Kaskade lief bereits |
| `interrupted` | der Daemon wurde während des Laufs gestoppt (oder ist abgestürzt) |

Schritte haben dieselben Status. Ein fehlgeschlagener Schritt hält den Grund fest: seinen Exit-Code und das Ende der
Ausgabe von restic.

## Schritt für Schritt {#step-by-step}

- Vor jedem Schritt werden seine Repos mit `restic cat config` geprüft. Ein Repo, das nicht existiert, wird
  initialisiert (aus seinem `from`-Repo, falls vorhanden). Ein falsches Passwort oder ein fehlgeschlagenes init lässt
  den Schritt fehlschlagen. Ein unerreichbares Repo lässt den Schritt fehlschlagen und wird nie initialisiert. Die
  Prüfung hat ein Zeitlimit (`RESCADE_REPO_CHECK_TIMEOUT`, standardmäßig 2 Minuten): restic wiederholt Versuche bei
  einem unerreichbaren REST- oder S3-Backend minutenlang.
- Die Prüfung liest auch die restic-Sperren des Repos. Eine Sperre, die älter als 30 Minuten ist, erscheint im Zustand
  des Repos als veraltet; rescade entfernt Sperren nie selbst.
- Ein fehlgeschlagener Schritt stoppt die Kaskade; die übrigen Schritte sind `skipped`.
- `backup` mit Exit-Code 3 (einige Dateien konnten nicht gelesen werden) ist eine `warning`, und die Kaskade läuft
  weiter.
- Vor jedem `copy` werden die Chunker-Parameter beider Repos verglichen; unterscheiden sie sich (die Kopien werden
  nicht deduplizieren), bekommt der Schritt eine `warning`.
- restic-Schritte haben kein Zeitlimit; `run`-Schritte schon (standardmäßig 1 Stunde).

## Belegte Repos {#busy-repos}

Jeder Schritt hält einen Mutex auf jedem Repo, das er berührt: sein Repo bei `backup`, `retain`, `prune` und `check`,
beide Repos bei `copy`, die Repos in `lock` bei `run`. Er nimmt alle auf einmal oder keines, Schritte blockieren sich
also nie gegenseitig, und wartende Schritte werden der Reihe nach bedient. Die Sperre gilt pro Schritt, nicht pro
Kaskade: Kaskaden auf verschiedenen Repos laufen parallel, und zwei Kaskaden auf einem Repo wechseln sich Schritt für
Schritt ab.

Findet ein Schritt eines seiner Repos belegt vor, entscheidet `on-busy` der Kaskade:

- `skip` (Standard): Der Schritt und der Rest des Laufs sind `skipped`, und der Lauf ist `skipped` mit Grund (zum
  Beispiel `prune system-local: repo "system-local" is busy: held by run 41 (cascade "system")`). Bereits erledigte
  Schritte bleiben, wie sie sind.
- `wait`: Der Lauf ist `queued`, bis das Repo frei ist. `wait-timeout` begrenzt jedes Warten; läuft es ab, ist es wie
  `skip`.

Eine Kaskade läuft nie zweimal gleichzeitig, egal was `on-busy` sagt: Ein Lauf, der ausgelöst wird, während der
vorige noch läuft, wird als `skipped` festgehalten.

## Abbrechen {#cancelling}

`rescade cancel <run>`, Cancel in der Weboberfläche oder Strg+C in `rescade run` brechen einen Lauf ab: restic bekommt
SIGTERM und, wenn es sich nach 30 Sekunden nicht beendet hat, SIGKILL. Ein wartender Lauf wird einfach verworfen.

## Eine fehlgeschlagene Kaskade erneut ausführen {#running-a-failed-cascade-again}

Ein Lauf, der mit `failed`, `cancelled`, `interrupted` oder `skipped` (mit Schritten) endete, kann ab dem Schritt neu
gestartet werden, der nicht fertig wurde: `rescade rerun <run>` oder Rerun from failed in der Weboberfläche. Die
Schritte davor werden nicht wiederholt. Hat sich die Konfiguration inzwischen geändert, müssen die Schritte davor noch
dieselben sein; der fehlgeschlagene Schritt und die folgenden dürfen sich geändert haben (meist ist genau das die
Korrektur).

## Den Daemon stoppen {#stopping-the-daemon}

Bei SIGTERM hört der Daemon auf zu planen, bricht laufende Läufe ab (SIGTERM an restic), markiert sie als
`interrupted` und beendet sich. Ein zweites Signal beendet ihn sofort. Nach einem Absturz werden Läufe, die `running`
oder `queued` geblieben sind, beim nächsten Start als `interrupted` markiert. Geben Sie dem Daemon mehr als
30 Sekunden zum Stoppen (`stop_grace_period: 1m` in compose, `TimeoutStopSec=60` in systemd).

## Verlauf {#history}

Beendete Läufe werden `RESCADE_HISTORY_RETENTION` lang aufbewahrt (standardmäßig 180 Tage), ihre Log-Zeilen
`RESCADE_LOG_RETENTION` lang (30 Tage); der Grund eines Fehlschlags bleibt beim Schritt. `0` bewahrt sie für immer
auf. Der neueste Lauf jeder Kaskade wird immer aufbewahrt. Der Verlauf wird beim Start und stündlich bereinigt.
