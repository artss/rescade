# HTTP API

The daemon serves a JSON API under `/api`; the CLI and the web interface use nothing else. Every request needs the
token:

```sh
curl -H "Authorization: Bearer $(cat /etc/rescade/token)" http://127.0.0.1:8765/api/status
```

The full description is an OpenAPI 3.1 document, served by the daemon at `/api/openapi.json` with Swagger UI at
`/api/docs` (both without the token; Authorize in Swagger UI takes it for "Try it out"). The same document is in the
repository: [docs/openapi.json](https://github.com/artss/rescade/blob/main/docs/openapi.json).

## Endpoints

| | |
| --- | --- |
| `GET /api/status` | version, start time, config path, the latest reload and its errors, `restoreDir` |
| `GET /api/cascades` | cascades with their last, current and next runs |
| `POST /api/cascades/:name/run` | start a cascade; 202 with the run |
| `GET /api/runs?cascade=&limit=&offset=&before=` | the history, newest first; the total in `X-Total-Count` |
| `GET /api/runs/:id` | a run and its steps |
| `GET /api/runs/:id/log?step=&after=` | log lines; `after` is the id of the last line already seen |
| `POST /api/runs/:id/cancel` | cancel a run |
| `POST /api/runs/:id/rerun` | run a failed cascade again from its failed step; 202 with the new run |
| `GET /api/repos` | repo state, holders, restic locks; passwords in URLs are hidden |
| `GET /api/repos/:name/snapshots` | snapshots, newest first |
| `GET /api/repos/:name/snapshots/:id/ls?path=` | a directory of a snapshot |
| `POST /api/repos/:name/snapshots/:id/restore` | restore, body `{ "paths": [...] }` (optional); 202 with the run |
| `GET /api/events?run=\|cascade=` | server-sent events: `run`, `step`, `log`, `repo` |
| `POST /api/reload` | reread the config; 200 with `{ at, ok, errors }`, also when the config is broken |
| `POST /api/notifications/:name/test` | send a test message |
| `GET /api/summary` | flat counts for dashboards, see [Homepage widget](../guide/homepage) |
| `GET /api/config/files`, `GET\|PUT\|DELETE /api/config/files/:name`, `POST /api/config/files/:name/rename`, `POST /api/config/check` | config files, with `--config-edit` |
| `GET /api/config/schema` | JSON Schema of a config file |
| `GET /api/health` | `{ "ok": true }`, without the token |

Errors are `{ "error": "..." }` with 400 (bad parameters), 401 (token), 403 (`Host`), 404, 409 (conflict: the run is
not running, restore or config editing is off...), 502 (restic failed), 503 (the daemon is stopping), 504 (the repo
did not answer in time).

## Following a run

Log lines have an `id` that grows across all runs, and the `log` event carries it too. To follow a run without gaps or
duplicates, subscribe to `/api/events?run=<id>` first, then fetch `/api/runs/<id>/log`, and drop events with an `id`
not greater than the last line fetched. After a broken connection, catch up with `?after=<id>`.

## Browsers

Cross-origin calls are allowed only from the origins in `RESCADE_CORS_ORIGINS`. `EventSource` cannot send the
`Authorization` header, so read the event stream with `fetch`.
