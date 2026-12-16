# Віджет для homepage {#homepage-widget}

[homepage](https://gethomepage.dev) показує rescade через свій віджет `customapi`. `GET /api/summary` віддає пласкі
поля, зроблені для нього: `cascades`, `running`, `queued`, `success`, `warning`, `failed` (каскади за їхнім останнім
завершеним запуском; `failed` включає `interrupted`), `lastRunAt`, `nextRunAt` (epoch у мс, `null`, коли його
немає), `repos` і `repoProblems` (репозиторії, остання перевірка яких провалилася). Блок показує до чотирьох із них:

```yaml
# services.yaml
- Backups:
    - rescade:
        href: http://backup.lan:8765/
        description: restic cascades
        widget:
          type: customapi
          url: http://rescade:8765/api/summary
          refreshInterval: 60000
          headers:
            Authorization: Bearer {{HOMEPAGE_VAR_RESCADE_TOKEN}}
          mappings:
            - field: running
              label: Running
            - field: failed
              label: Failed
            - field: repoProblems
              label: Repo problems
            - field: nextRunAt
              label: Next
              format: relativeDate
              style: short
              numeric: auto
```

Останній результат кожного каскаду підходить для `dynamic-list` поверх `GET /api/cascades`:

```yaml
        widget:
          type: customapi
          url: http://rescade:8765/api/cascades
          headers:
            Authorization: Bearer {{HOMEPAGE_VAR_RESCADE_TOKEN}}
          display: dynamic-list
          mappings:
            name: name
            label: lastRun.status
            target: http://backup.lan:8765/runs?cascade={name}
```

Передайте homepage токен як `HOMEPAGE_VAR_RESCADE_TOKEN` або файлом через `HOMEPAGE_FILE_RESCADE_TOKEN` (тоді
<code v-pre>{{HOMEPAGE_FILE_RESCADE_TOKEN}}</code> у YAML), щоб використати той самий секрет Docker. homepage
звертається до демона зі свого сервера, тож демон має бути досяжний звідти (спільна мережа Docker, а не лише порт
на `127.0.0.1`), а якщо задано `RESCADE_ALLOWED_HOSTS`, ім’я з `url` (вище це `rescade`) має бути в ньому.

<img width="371" height="426" alt="Віджет rescade у homepage" src="https://github.com/user-attachments/assets/1ff30b05-2966-4ca8-b3b7-a237acfe5aed" />
