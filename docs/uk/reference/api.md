# HTTP API {#http-api}

Демон надає JSON API під `/api`; CLI і вебінтерфейс нічим іншим не користуються. Кожен запит потребує токена:

```sh
curl -H "Authorization: Bearer $(cat /etc/rescade/token)" http://127.0.0.1:8765/api/status
```

Повний опис — документ OpenAPI 3.1, який демон віддає на `/api/openapi.json`, зі Swagger UI на `/api/docs` (обидва
без токена; Authorize у Swagger UI приймає його для «Try it out»). Той самий документ є в репозиторії:
[docs/openapi.json](https://github.com/artss/rescade/blob/main/docs/openapi.json).

## Ендпоінти {#endpoints}

| | |
| --- | --- |
| `GET /api/status` | версія, час старту, шлях до конфігурації, останнє перезавантаження та його помилки, `restoreDir` |
| `GET /api/cascades` | каскади з останнім, поточним і наступним запуском |
| `POST /api/cascades/:name/run` | запустити каскад; 202 із запуском |
| `GET /api/runs?cascade=&limit=&offset=&before=` | історія, найновіші першими; загальна кількість у `X-Total-Count` |
| `GET /api/runs/:id` | запуск і його кроки |
| `GET /api/runs/:id/log?step=&after=` | рядки журналу; `after` — id останнього вже побаченого рядка |
| `POST /api/runs/:id/cancel` | скасувати запуск |
| `POST /api/runs/:id/rerun` | запустити провалений каскад знову з проваленого кроку; 202 з новим запуском |
| `GET /api/repos` | стан репозиторіїв, хто їх утримує, блокування restic; паролі в URL приховано |
| `GET /api/repos/:name/snapshots` | знімки, найновіші першими |
| `GET /api/repos/:name/snapshots/:id/ls?path=` | каталог знімка |
| `POST /api/repos/:name/snapshots/:id/restore` | відновлення, тіло `{ "paths": [...] }` (необов’язкове); 202 із запуском |
| `GET /api/events?run=\|cascade=` | server-sent events: `run`, `step`, `log`, `repo` |
| `POST /api/reload` | перечитати конфігурацію; 200 з `{ at, ok, errors }`, також коли конфігурація зламана |
| `POST /api/notifications/:name/test` | надіслати пробне повідомлення |
| `GET /api/summary` | пласкі лічильники для дашбордів, див. [Віджет для homepage](../guide/homepage) |
| `GET /api/config/files`, `GET\|PUT\|DELETE /api/config/files/:name`, `POST /api/config/files/:name/rename`, `POST /api/config/check` | файли конфігурації, з `--config-edit` |
| `GET /api/config/schema` | JSON Schema файлу конфігурації |
| `GET /api/health` | `{ "ok": true }`, без токена |

Помилки — `{ "error": "..." }` з 400 (неправильні параметри), 401 (токен), 403 (`Host`), 404, 409 (конфлікт: запуск
не йде, відновлення чи редагування конфігурації вимкнене...), 502 (restic провалився), 503 (демон зупиняється), 504
(репозиторій не відповів вчасно). Тексти помилок — англійською.

## Як стежити за запуском {#following-a-run}

Рядки журналу мають `id`, що зростає через усі запуски, і подія `log` теж його несе. Щоб стежити за запуском без
пропусків і дублів, спершу підпишіться на `/api/events?run=<id>`, потім запросіть `/api/runs/<id>/log` і відкидайте
події з `id`, не більшим за останній отриманий рядок. Після обриву з’єднання надолужуйте через `?after=<id>`.

## Браузери {#browsers}

Звернення з інших origin дозволені лише з тих, що в `RESCADE_CORS_ORIGINS`. `EventSource` не вміє надсилати заголовок
`Authorization`, тож читайте потік подій через `fetch`.
