# Installation {#installation}

rescade läuft entweder aus dem Docker-Image oder aus dem Quellcode mit Node.js. Das Image ist der einfachere Weg: Es
enthält Daemon, CLI, Weboberfläche, restic, shoutrrr und die PostgreSQL-Client-Programme, und deren Versionen sind
zusammen erprobt.

## Docker {#docker}

Das Image ist `ghcr.io/artss/rescade` für `linux/amd64` und `linux/arm64`. Tags: `latest`, die Version `X.Y.Z`
und die Reihe `X.Y`.

### 1. Ein Verzeichnis vorbereiten {#_1-prepare-a-directory}

```sh
mkdir rescade && cd rescade
mkdir config ssh
(umask 077; openssl rand -hex 32 > token)   # das API-Token, wird auch in der Weboberfläche eingegeben
touch rescade.env && chmod 600 rescade.env  # Repo-Passwörter und andere Geheimnisse
```

Der Daemon erzeugt nie selbst ein Token: Ohne Token startet er nicht.

### 2. `docker-compose.yaml` schreiben {#_2-write-docker-compose-yaml}

```yaml
services:
  rescade:
    image: ghcr.io/artss/rescade:latest
    restart: unless-stopped
    # restic schreibt den Hostnamen in jeden Snapshot und sucht den Eltern-Snapshot nach Host und Pfaden;
    # ohne festen Namen ist jeder neu erstellte Container ein neuer Host, und jedes Backup liest alle Dateien neu
    hostname: myserver
    # mehr als die 30 s von restic zwischen SIGTERM und SIGKILL, damit Läufe als interrupted enden und ihren Zustand behalten
    stop_grace_period: 1m
    ports:
      - "127.0.0.1:8765:8765"
    environment:
      TZ: Europe/Berlin
      RESCADE_RESTORE_DIR: /restore
    env_file: rescade.env
    secrets:
      - rescade_token
    volumes:
      - ./config:/etc/rescade/config:ro
      # Verlauf, Logs, Cache von restic und known_hosts der sftp-Hosts
      - rescade-data:/var/lib/rescade
      # der ssh-Schlüssel für sftp-Repos (optional)
      - ./ssh:/root/.ssh:ro
      # ein lokales Repo
      - /mnt/backups:/backups
      # Backup-Quellen, nur lesbar, unter /host
      - /home:/host/home:ro
      - /etc:/host/etc:ro
      # wohin wiederhergestellte Dateien kommen
      - /srv/restore:/restore

secrets:
  rescade_token:
    file: ./token

volumes:
  rescade-data:
```

Dieselbe Datei mit ausführlicheren Kommentaren (auf Englisch) liegt in
[examples/docker](https://github.com/artss/rescade/tree/main/examples/docker).

Worauf es ankommt:

- **`hostname`.** restic schreibt den Hostnamen in jeden Snapshot und sucht den Eltern-Snapshot nach Host und Pfaden.
  Ein Container bekommt bei jeder Neuerstellung einen neuen Namen, ohne `hostname:` liest also jedes Backup alle
  Dateien erneut. Verwenden Sie dafür nicht `RESTIC_HOST`: restic nimmt ihn auch als Standard-Hostfilter von `forget`,
  `copy` und `check`, und `retain` würde stillschweigend nur die Snapshots dieses Hosts anfassen.
- **Wo Quellen eingehängt werden.** Wählen Sie Pfade im Container, die sich nicht mit denen des Images überschneiden
  (`/etc`, `/usr`, `/var/lib/rescade`, ...) und die sich später nicht ändern: Snapshots speichern die Pfade, und ein
  neuer Pfad lässt das nächste Backup alles neu lesen. Ein Präfix `/host` ist eine sichere Wahl: `/home:/host/home:ro`
  und `/host/home` in der Konfiguration. Hängen Sie Quellen nur lesbar ein.
- **Root.** Der Daemon läuft im Container als root, damit restic jede Datei der Quellen lesen kann.
- **ssh-Schlüssel.** Eingehängte Dateien behalten Besitzer und Rechte vom Host, und ssh läuft im Container als root:
  Es lehnt eine `config` ab, die nicht root gehört, und ignoriert einen Schlüssel, den andere lesen dürfen. Führen Sie
  `sudo chown root:root ssh/* && sudo chmod 600 ssh/*` aus. `known_hosts` ist nicht nötig: Das Image akzeptiert einen
  Host-Schlüssel bei der ersten Verbindung und merkt ihn sich im Datenvolume (siehe [sftp](./backends#sftp)).
- **Docker Desktop unter macOS** kann per Bind-Mount eingehängte Host-Verzeichnisse nicht sichern: restic setzt
  `O_NOATIME` auf jede Datei, die es liest, und die Dateifreigabe von Docker Desktop beantwortet jedes solche Lesen mit
  `input/output error`. Benannte Volumes funktionieren dort; auf Linux-Hosts sind Bind-Mounts nicht betroffen.

### 3. Eine Konfiguration schreiben {#_3-write-a-config}

Pfade in der Konfiguration sind so, wie der Container sie sieht. `config/rescade.yaml`:

```yaml
repos:
  home-local:
    path: /backups/home
    password: ${HOME_LOCAL_PASSWORD}
    retention: { hourly: 24, daily: 7, weekly: 4, monthly: 12 }

sources:
  home:
    include: [/host/home, /host/etc]
    exclude:
      - "/host/home/*/.cache"
      - "**/node_modules"

cascades:
  home:
    schedule: "0 */6 * * *"
    steps:
      - backup: { source: home, repo: home-local }
      - retain: { repo: home-local }

  maintenance:
    schedule: "0 4 * * 0"
    on-busy: wait
    steps:
      - prune: { repo: home-local }
```

Und das Passwort in `rescade.env`:

```sh
HOME_LOCAL_PASSWORD=a-long-random-password
```

::: warning Bewahren Sie die Repo-Passwörter auch woanders auf
Ohne sein Passwort lässt sich ein restic-Repository nicht lesen. Bewahren Sie eine Kopie von `rescade.env` außerhalb
der gesicherten Maschine auf.
:::

### 4. Starten {#_4-start-it}

```sh
docker compose up -d
docker compose logs -f rescade
```

Beim Start prüft der Daemon jedes Repo und initialisiert die fehlenden. Er verweigert den Start bei Fehlern in der
Konfiguration und bei einem erreichbaren Repo, das er nicht verwenden kann (falsches Passwort, fehlgeschlagenes init);
unerreichbare Repos erscheinen nur im Zustand der Repos. Sobald er `rescade daemon started` meldet, öffnen Sie
<http://127.0.0.1:8765/> und geben das Token aus `./token` ein.

Die CLI steckt im selben Container:

```sh
docker compose exec rescade rescade status
docker compose exec rescade rescade run home
```

Nach Änderungen an der Konfiguration lesen Sie sie mit `docker compose kill -s HUP rescade` neu ein (oder mit
`rescade reload`, oder Reload config in der Weboberfläche). Eine Konfiguration mit Fehlern wird gemeldet, und die alte
bleibt in Gebrauch.

### Aktualisieren {#updating}

```sh
docker compose pull && docker compose up -d
```

Verlauf, Logs und der Cache von restic liegen im Volume `rescade-data` und überstehen das Update. Läufe, die gerade
laufen, enden als `interrupted`.

## Aus dem Quellcode {#from-source}

Für einen Host ohne Docker. Sie brauchen:

- **Node.js 26** oder neuer, von [nodejs.org](https://nodejs.org) oder aus den Paketen Ihrer Distribution.
- **pnpm**: `npm install -g pnpm`.
- **restic 0.17** oder neuer. Pakete der Distributionen können älter sein (Ubuntu 24.04 liefert 0.16.4); die
  [Release-Binaries](https://github.com/restic/restic/releases) funktionieren immer.
- **restic 0.19** oder neuer für [PostgreSQL-Quellen](./postgres), und den PostgreSQL-Client (`psql`, `pg_dump`,
  `pg_dumpall`) in einer Hauptversion, die nicht älter ist als Ihr neuester Server: zum Beispiel
  `postgresql-client-19` von [apt.postgresql.org](https://wiki.postgresql.org/wiki/Apt). Geben Sie ihn mit
  `--pg-bin-dir` an, wenn es nicht der aus `PATH` ist (Debian legt jede Version unter
  `/usr/lib/postgresql/<major>/bin` ab).
- **shoutrrr**, nur für [Benachrichtigungen](./notifications), aus seinen
  [Releases](https://github.com/nicholas-fedor/shoutrrr/releases).

### Bauen und installieren {#build-and-install}

```sh
git clone https://github.com/artss/rescade.git
cd rescade
git checkout "$(git describe --tags --abbrev=0)"   # das neueste Release; main geht auch
pnpm install --frozen-lockfile
pnpm build
rm -rf /tmp/rescade
pnpm --filter @rescade/daemon deploy --prod /tmp/rescade/daemon
pnpm --filter @rescade/cli deploy --prod /tmp/rescade/cli
sudo mkdir -p /opt/rescade
sudo cp -r /tmp/rescade/daemon /tmp/rescade/cli /opt/rescade/
```

`pnpm deploy` kopiert ein Paket nur mit seinen Laufzeitabhängigkeiten; die Kopie des Daemons enthält die gebaute
Weboberfläche. Dann zwei kleine Wrapper:

```sh
printf '#!/bin/sh\nexec node /opt/rescade/daemon/dist/index.js "$@"\n' | sudo tee /usr/local/bin/rescaded
printf '#!/bin/sh\nexec node /opt/rescade/cli/dist/index.js "$@"\n' | sudo tee /usr/local/bin/rescade
sudo chmod +x /usr/local/bin/rescaded /usr/local/bin/rescade
```

### Token, Konfiguration und Geheimnisse {#token-config-and-secrets}

```sh
sudo mkdir -p /etc/rescade/config
sudo install -m 600 /dev/null /etc/rescade/token
openssl rand -hex 32 | sudo tee /etc/rescade/token > /dev/null
sudo install -m 600 /dev/null /etc/rescade/rescade.env
```

Schreiben Sie die Konfiguration nach `/etc/rescade/config/*.yaml` (siehe das [Docker-Beispiel oben](#_3-write-a-config)
mit Host-Pfaden statt `/host/...`, und [Konfiguration](./configuration)) und die Passwörter nach
`/etc/rescade/rescade.env`. Prüfen Sie sie:

```sh
sudo sh -c 'set -a; . /etc/rescade/rescade.env; rescade validate --config-dir /etc/rescade/config'
```

### systemd {#systemd}

`/etc/systemd/system/rescaded.service`:

```ini
[Unit]
Description=rescade: restic cascades
After=network-online.target
Wants=network-online.target
# die lokalen Repos und die Quellen müssen eingehängt sein, bevor der Daemon sie ansieht
RequiresMountsFor=/mnt/backups

[Service]
ExecStart=/usr/local/bin/rescaded --config-dir /etc/rescade/config --restore-dir /srv/restore
ExecReload=/bin/kill -HUP $MAINPID
EnvironmentFile=/etc/rescade/rescade.env
# der Daemon stoppt restic selbst (SIGTERM, nach 30 s SIGKILL) und markiert die Läufe als interrupted
KillMode=mixed
TimeoutStopSec=60
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

Der Daemon läuft als root, damit restic jede Datei lesen kann; das Token liest er aus `/etc/rescade/token`, den
Verlauf hält er in `/var/lib/rescade`. Ohne `--restore-dir` ist das Wiederherstellen ausgeschaltet.

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now rescaded
journalctl -u rescaded -f
```

`systemctl reload rescaded` liest die Konfiguration neu ein. Das eigene Log des Daemons sind JSON-Zeilen auf stdout,
die journald aufbewahrt.

### Der Client {#the-client}

Die CLI sucht das Token in `~/.config/rescade/token` (oder `$RESCADE_TOKEN_FILE`, `$RESCADE_TOKEN`):

```sh
mkdir -p ~/.config/rescade
sudo install -m 600 -o "$USER" /etc/rescade/token ~/.config/rescade/token
rescade status
```

Die Weboberfläche ist unter <http://127.0.0.1:8765/> erreichbar. Um sie von anderen Rechnern zu öffnen, stellen Sie
einen Reverse-Proxy mit TLS davor oder setzen `RESCADE_ADDR` und `RESCADE_ALLOWED_HOSTS` (siehe
[Daemon-Einstellungen](../reference/daemon)).

### Aktualisieren {#updating-1}

```sh
cd rescade && git fetch --tags && git checkout vX.Y.Z
pnpm install --frozen-lockfile && pnpm build
rm -rf /tmp/rescade
pnpm --filter @rescade/daemon deploy --prod /tmp/rescade/daemon
pnpm --filter @rescade/cli deploy --prod /tmp/rescade/cli
sudo systemctl stop rescaded
sudo rm -rf /opt/rescade/daemon /opt/rescade/cli
sudo cp -r /tmp/rescade/daemon /tmp/rescade/cli /opt/rescade/
sudo systemctl start rescaded
```

Die Verlaufsdatenbank wird beim ersten Start an Ort und Stelle aktualisiert.
