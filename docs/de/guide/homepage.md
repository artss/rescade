# Homepage-Widget {#homepage-widget}

[homepage](https://gethomepage.dev) zeigt rescade über sein Widget `customapi`. `GET /api/summary` liefert flache
Felder, die dafür gemacht sind: `cascades`, `running`, `queued`, `success`, `warning`, `failed` (Kaskaden nach ihrem
letzten beendeten Lauf; `failed` schließt `interrupted` ein), `lastRunAt`, `nextRunAt` (Epoch in ms, `null`, wenn es
keinen gibt), `repos` und `repoProblems` (Repos, deren letzte Prüfung fehlgeschlagen ist). Ein Block zeigt bis zu vier
davon:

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

Das letzte Ergebnis jeder Kaskade passt in eine `dynamic-list` über `GET /api/cascades`:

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

Geben Sie homepage das Token als `HOMEPAGE_VAR_RESCADE_TOKEN` oder als Datei über `HOMEPAGE_FILE_RESCADE_TOKEN` (dann
<code v-pre>{{HOMEPAGE_FILE_RESCADE_TOKEN}}</code> im YAML), um das Docker-Secret wiederzuverwenden. homepage fragt den
Daemon von seinem eigenen Server aus ab, der Daemon muss also von dort erreichbar sein (ein gemeinsames
Docker-Netzwerk, nicht nur der Port auf `127.0.0.1`), und wenn `RESCADE_ALLOWED_HOSTS` gesetzt ist, muss der Name in
`url` (oben `rescade`) darin stehen.

<img width="371" height="426" alt="Das rescade-Widget in homepage" src="https://github.com/user-attachments/assets/1ff30b05-2966-4ca8-b3b7-a237acfe5aed" />
