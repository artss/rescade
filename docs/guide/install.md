# Installation

rescade runs either from the Docker image or from source with Node.js. The image is the easier way: it holds the
daemon, the CLI, the web interface, restic, shoutrrr and the PostgreSQL client programs, and its versions of them are
known to work together.

## Docker

The image is `ghcr.io/artss/rescade` for `linux/amd64` and `linux/arm64`. Tags: `latest`, the release `X.Y.Z`
and the series `X.Y`.

### 1. Prepare a directory

```sh
mkdir rescade && cd rescade
mkdir config ssh
(umask 077; openssl rand -hex 32 > token)   # the API token, also typed into the web interface
touch rescade.env && chmod 600 rescade.env  # repo passwords and other secrets
```

The daemon never makes up a token itself: without one it does not start.

### 2. Write `docker-compose.yaml`

```yaml
services:
  rescade:
    image: ghcr.io/artss/rescade:latest
    restart: unless-stopped
    # restic writes the host name into each snapshot and finds the parent snapshot by host and paths;
    # without a fixed name every recreated container is a new host and each backup reads all files again
    hostname: myserver
    # more than restic's 30 s between SIGTERM and SIGKILL, so runs end as interrupted and keep their state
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
      # history, logs, restic's cache and known_hosts of sftp hosts
      - rescade-data:/var/lib/rescade
      # the ssh key for sftp repos (optional)
      - ./ssh:/root/.ssh:ro
      # a local repo
      - /mnt/backups:/backups
      # backup sources, read-only, under /host
      - /home:/host/home:ro
      - /etc:/host/etc:ro
      # where restored files go
      - /srv/restore:/restore

secrets:
  rescade_token:
    file: ./token

volumes:
  rescade-data:
```

The same file with more comments is in
[examples/docker](https://github.com/artss/rescade/tree/main/examples/docker).

Things to get right:

- **`hostname`.** restic records the host name in every snapshot and looks for the parent snapshot by host and
  paths. A container gets a new name each time it is recreated, so without `hostname:` every backup reads all files
  again. Do not use `RESTIC_HOST` for this: restic also takes it as the default host filter of `forget`, `copy`
  and `check`, and `retain` would silently touch only that host's snapshots.
- **Where sources are mounted.** Choose paths inside the container that do not collide with the image's own
  (`/etc`, `/usr`, `/var/lib/rescade`, ...) and that will not change later: snapshots record the paths, and a new
  path makes the next backup read everything again. A `/host` prefix is a safe choice: `/home:/host/home:ro`, and
  `/host/home` in the config. Mount sources read-only.
- **Root.** The daemon runs as root in the container so that restic can read any file of the sources.
- **ssh keys.** Mounted files keep their owner and mode from the host, and ssh in the container runs as root: it
  rejects a `config` not owned by root and ignores a key readable by others. Run
  `sudo chown root:root ssh/* && sudo chmod 600 ssh/*`. `known_hosts` is not needed: the image accepts a host key on
  the first connection and remembers it in the data volume (see [sftp](./backends#sftp)).
- **Docker Desktop on macOS** cannot back up bind-mounted host directories: restic sets `O_NOATIME` on each file it
  reads, and Docker Desktop's file sharing fails every such read with `input/output error`. Named volumes work there;
  on Linux hosts bind mounts are not affected.

### 3. Write a config

Paths in the config are as the container sees them. `config/rescade.yaml`:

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

And the password in `rescade.env`:

```sh
HOME_LOCAL_PASSWORD=a-long-random-password
```

::: warning Keep the repo passwords somewhere else too
Without its password a restic repository cannot be read. Keep a copy of `rescade.env` outside the machine
being backed up.
:::

### 4. Start it

```sh
docker compose up -d
docker compose logs -f rescade
```

At start the daemon checks every repo and initializes the missing ones. It refuses to start on errors in the
config and on a reachable repo it cannot use (a wrong password, a failed init); unreachable repos only show up
in the repo state. When it says `rescade daemon started`, open <http://127.0.0.1:8765/> and enter the token
from `./token`.

The CLI is in the same container:

```sh
docker compose exec rescade rescade status
docker compose exec rescade rescade run home
```

After editing the config, reread it with `docker compose kill -s HUP rescade` (or `rescade reload`, or Reload
config in the web interface). A config with errors is reported and the old one stays in use.

### Updating

```sh
docker compose pull && docker compose up -d
```

History, logs and restic's cache live in the `rescade-data` volume and survive the update. Runs in progress at
the time end as `interrupted`.

## From source

For a host without Docker. You need:

- **Node.js 26** or newer, from [nodejs.org](https://nodejs.org) or your distribution's packages.
- **pnpm**: `npm install -g pnpm`.
- **restic 0.17** or newer. Distribution packages can be older (Ubuntu 24.04 ships 0.16.4); the
  [release binaries](https://github.com/restic/restic/releases) always work.
- **restic 0.19** or newer for [PostgreSQL sources](./postgres), and the PostgreSQL client (`psql`, `pg_dump`,
  `pg_dumpall`) of a major version no older than your newest server: `postgresql-client-19` from
  [apt.postgresql.org](https://wiki.postgresql.org/wiki/Apt), for example. Point `--pg-bin-dir` at it when it is not
  the one in `PATH` (Debian puts every version under `/usr/lib/postgresql/<major>/bin`).
- **shoutrrr**, only for [notifications](./notifications), from its
  [releases](https://github.com/nicholas-fedor/shoutrrr/releases).

### Build and install

```sh
git clone https://github.com/artss/rescade.git
cd rescade
git checkout "$(git describe --tags --abbrev=0)"   # the latest release; main works too
pnpm install --frozen-lockfile
pnpm build
rm -rf /tmp/rescade
pnpm --filter @rescade/daemon deploy --prod /tmp/rescade/daemon
pnpm --filter @rescade/cli deploy --prod /tmp/rescade/cli
sudo mkdir -p /opt/rescade
sudo cp -r /tmp/rescade/daemon /tmp/rescade/cli /opt/rescade/
```

`pnpm deploy` copies a package with only its runtime dependencies; the daemon's copy includes the built web
interface. Then two small wrappers:

```sh
printf '#!/bin/sh\nexec node /opt/rescade/daemon/dist/index.js "$@"\n' | sudo tee /usr/local/bin/rescaded
printf '#!/bin/sh\nexec node /opt/rescade/cli/dist/index.js "$@"\n' | sudo tee /usr/local/bin/rescade
sudo chmod +x /usr/local/bin/rescaded /usr/local/bin/rescade
```

### Token, config and secrets

```sh
sudo mkdir -p /etc/rescade/config
sudo install -m 600 /dev/null /etc/rescade/token
openssl rand -hex 32 | sudo tee /etc/rescade/token > /dev/null
sudo install -m 600 /dev/null /etc/rescade/rescade.env
```

Write the config into `/etc/rescade/config/*.yaml` (see the [Docker example above](#_3-write-a-config) with host
paths instead of `/host/...`, and [Configuration](./configuration)) and the passwords into `/etc/rescade/rescade.env`.
Check it:

```sh
sudo sh -c 'set -a; . /etc/rescade/rescade.env; rescade validate --config-dir /etc/rescade/config'
```

### systemd

`/etc/systemd/system/rescaded.service`:

```ini
[Unit]
Description=rescade: restic cascades
After=network-online.target
Wants=network-online.target
# the local repos and the sources must be mounted before the daemon looks at them
RequiresMountsFor=/mnt/backups

[Service]
ExecStart=/usr/local/bin/rescaded --config-dir /etc/rescade/config --restore-dir /srv/restore
ExecReload=/bin/kill -HUP $MAINPID
EnvironmentFile=/etc/rescade/rescade.env
# the daemon stops restic itself (SIGTERM, then SIGKILL after 30 s) and marks the runs interrupted
KillMode=mixed
TimeoutStopSec=60
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

The daemon runs as root, so that restic can read every file; it reads the token from `/etc/rescade/token` and keeps
its history in `/var/lib/rescade`. Without `--restore-dir` restoring is off.

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now rescaded
journalctl -u rescaded -f
```

`systemctl reload rescaded` rereads the config. The daemon's own log is JSON lines on stdout, kept by journald.

### The client

The CLI looks for the token in `~/.config/rescade/token` (or `$RESCADE_TOKEN_FILE`, `$RESCADE_TOKEN`):

```sh
mkdir -p ~/.config/rescade
sudo install -m 600 -o "$USER" /etc/rescade/token ~/.config/rescade/token
rescade status
```

The web interface is on <http://127.0.0.1:8765/>. To open it from other machines, put a reverse proxy with TLS in
front of it, or set `RESCADE_ADDR` and `RESCADE_ALLOWED_HOSTS` (see [Daemon settings](../reference/daemon)).

### Updating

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

The history database is upgraded in place on the first start.
