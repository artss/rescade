# HTTP-API {#http-api}

Der Daemon stellt unter `/api` eine JSON-API bereit; CLI und Weboberfläche nutzen nichts anderes. Jede Anfrage braucht
das Token:

```sh
curl -H "Authorization: Bearer $(cat /etc/rescade/token)" http://127.0.0.1:8765/api/status
```

Die vollständige Beschreibung ist ein OpenAPI-3.1-Dokument, das der Daemon unter `/api/openapi.json` ausliefert, mit
Swagger UI unter `/api/docs` (beides ohne Token; Authorize in Swagger UI nimmt es für „Try it out“ entgegen). Dasselbe
Dokument liegt im Repository: [docs/openapi.json](https://github.com/artss/rescade/blob/main/docs/openapi.json).

## Endpunkte {#endpoints}

| | |
| --- | --- |
| `GET /api/status` | Version, Startzeit, Konfigurationspfad, das letzte Neuladen und seine Fehler, `restoreDir` |
| `GET /api/cascades` | Kaskaden mit ihrem letzten, aktuellen und nächsten Lauf |
| `POST /api/cascades/:name/run` | eine Kaskade starten; 202 mit dem Lauf |
| `GET /api/runs?cascade=&limit=&offset=&before=` | der Verlauf, neueste zuerst; die Gesamtzahl in `X-Total-Count` |
| `GET /api/runs/:id` | ein Lauf und seine Schritte |
| `GET /api/runs/:id/log?step=&after=` | Log-Zeilen; `after` ist die ID der letzten bereits gesehenen Zeile |
| `POST /api/runs/:id/cancel` | einen Lauf abbrechen |
| `POST /api/runs/:id/rerun` | eine fehlgeschlagene Kaskade ab dem fehlgeschlagenen Schritt erneut ausführen; 202 mit dem neuen Lauf |
| `GET /api/repos` | Zustand der Repos, Belegungen, restic-Sperren; Passwörter in URLs werden verborgen |
| `GET /api/repos/:name/snapshots` | Snapshots, neueste zuerst |
| `GET /api/repos/:name/snapshots/:id/ls?path=` | ein Verzeichnis eines Snapshots |
| `POST /api/repos/:name/snapshots/:id/restore` | wiederherstellen, Body `{ "paths": [...] }` (optional); 202 mit dem Lauf |
| `GET /api/events?run=\|cascade=` | Server-Sent Events: `run`, `step`, `log`, `repo` |
| `POST /api/reload` | die Konfiguration neu einlesen; 200 mit `{ at, ok, errors }`, auch wenn die Konfiguration fehlerhaft ist |
| `POST /api/notifications/:name/test` | eine Testnachricht senden |
| `GET /api/summary` | flache Zähler für Dashboards, siehe [Homepage-Widget](../guide/homepage) |
| `GET /api/config/files`, `GET\|PUT\|DELETE /api/config/files/:name`, `POST /api/config/files/:name/rename`, `POST /api/config/check` | Konfigurationsdateien, mit `--config-edit` |
| `GET /api/config/schema` | JSON Schema einer Konfigurationsdatei |
| `GET /api/health` | `{ "ok": true }`, ohne Token |

Fehler sind `{ "error": "..." }` mit 400 (falsche Parameter), 401 (Token), 403 (`Host`), 404, 409 (Konflikt: der Lauf
läuft nicht, Wiederherstellen oder Bearbeiten der Konfiguration ist aus...), 502 (restic ist fehlgeschlagen), 503 (der
Daemon wird gestoppt), 504 (das Repo hat nicht rechtzeitig geantwortet). Die Fehlertexte sind auf Englisch.

## Einem Lauf folgen {#following-a-run}

Log-Zeilen haben eine `id`, die über alle Läufe hinweg wächst, und das Ereignis `log` trägt sie ebenfalls. Um einem
Lauf ohne Lücken und Duplikate zu folgen, abonnieren Sie zuerst `/api/events?run=<id>`, holen dann
`/api/runs/<id>/log` und verwerfen Ereignisse mit einer `id`, die nicht größer ist als die der zuletzt geholten Zeile.
Nach einem Verbindungsabbruch holen Sie mit `?after=<id>` auf.

## Browser {#browsers}

Cross-Origin-Aufrufe sind nur von den Origins in `RESCADE_CORS_ORIGINS` erlaubt. `EventSource` kann den Header
`Authorization` nicht senden, lesen Sie den Ereignisstrom also mit `fetch`.
